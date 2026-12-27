// Replays the default-branch landings of a window against a per-package test cache that would skip a package whose
// inputs equal those of the immediately prior landing, where it passed. It writes only to stdout and, for the time of
// the run, a temporary copy of the database.
//
//   node spikes/task-cache/replay.mjs <state dir> --until <ISO time> [--repo <dir>] [--inventory] [--split] [--stand-in <report>]
//
// --inventory appends a second result, whose keys also hold the tracked files that tests read outside their package.
// --split appends the step 4 result: the rerun rate of @sf/sf, seconds skipped per day, and an estimate for several
// test tasks inside @sf/sf.
// --stand-in takes the records from the two tables of REPORT.md and not from the database, which workers may not read.
//
// The window is 2026-12-26T00:00:00Z to --until, both included. --repo is the checkout whose orders are replayed; the
// default is the main checkout of the repository that holds this script.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, posix, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseArgs } from "node:util";

const SINCE = "2026-12-26T00:00:00.000Z";
const BRANCH = "main";
const PROJECT = "sf";
// Tests read these from the repository root, and they are not among the inputs that the replay compares.
const OUTSIDE = [".factory/", "skills/"];
const ROOT_INPUT = /^(package\.json|package-lock\.json|tsconfig[^/]*\.json|\.nvmrc)$/;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    until: { type: "string" },
    repo: { type: "string" },
    inventory: { type: "boolean" },
    split: { type: "boolean" },
    "stand-in": { type: "string" },
  },
});
const [stateArg] = positionals;
if (!stateArg || !values.until) throw new Error("give the state directory and --until <ISO time>");
if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/.test(values.until)) throw new Error("--until must be an ISO time ending in Z");
const until = new Date(values.until).toISOString();
if (until < SINCE) throw new Error(`--until is before ${SINCE}`);
// A later run of the same command would otherwise see more landings.
if (until > new Date().toISOString()) throw new Error("--until is in the future, so the replay could not be repeated");

const stateDir = resolve(stateArg);
const projectDir = join(stateDir, "projects", PROJECT);
const repo = realpathSync(
  values.repo ??
    dirname(
      execFileSync("git", ["-C", import.meta.dirname, "rev-parse", "--path-format=absolute", "--git-common-dir"], {
        encoding: "utf8",
      }).trim(),
    ),
);
const git = (...args) =>
  execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", maxBuffer: Infinity, stdio: ["ignore", "pipe", "ignore"] });
const tryGit = (...args) => {
  try {
    return git(...args);
  } catch {
    return undefined;
  }
};

function sha256(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

// --- The database ---

/**
 * Reads `tables` from a copy of the database and its WAL. The source is only read as two files, never opened by SQLite,
 * which could create a -wal or -shm beside it. A copy during which either file changed is thrown away.
 */
function snapshot(source, read) {
  const stamp = () =>
    [source, `${source}-wal`]
      .map((path) => {
        const s = statSync(path, { bigint: true, throwIfNoEntry: false });
        return s ? `${s.ino} ${s.size} ${s.mtimeNs} ${s.ctimeNs}` : "absent";
      })
      .join("|");
  if (!existsSync(source)) throw new Error(`no database at ${source}`);
  const dir = mkdtempSync(join(tmpdir(), "sf-replay-"));
  try {
    for (let tries = 0; tries < 10; tries++) {
      const copy = join(dir, `${tries}.sqlite`);
      const before = stamp();
      try {
        copyFileSync(source, copy);
        if (existsSync(`${source}-wal`)) copyFileSync(`${source}-wal`, `${copy}-wal`);
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
      if (stamp() !== before) {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
        continue;
      }
      const db = new DatabaseSync(copy);
      try {
        const check = db.prepare("PRAGMA quick_check").all();
        if (check.length !== 1 || check[0].quick_check !== "ok") throw new Error("the copy of the database fails quick_check");
        return read(db);
      } finally {
        db.close();
      }
    }
    throw new Error("the database changed during each of 10 copies; try again when nothing runs");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const SCHEMA = {
  orders: ["order_id", "repo", "slug", "state", "merged_commit", "updated_at"],
  outbox: ["seq", "name", "data", "at"],
  features: ["request_id", "landing_order_id"],
  feature_slices: ["order_id"],
  attempts: ["order_id", "base_commit", "head_commit"],
  proofs: ["order_id", "name", "commit_sha", "command", "passed", "log_path", "output_sha256"],
};

/**
 * The records as the report's "Landings" and slice tables give them. Times are cut to the second, there are no attempt
 * records, and each passing attempt log of a landed tree stands for its proof.
 */
function standIn(report) {
  const text = readFileSync(report, "utf8");
  const rows = [...text.matchAll(/^\| (\d\d-\d\dT[\d:]{8}) \| ([0-9a-f]{7}) \| ([^|]+?) \|(?: ([0-9a-f]{7}) \|)?/gm)].map(
    ([, time, commit, name, prior]) => ({
      slug: name.replace(" (feature)", ""),
      feature: name.endsWith(" (feature)"),
      slice: !prior,
      commit: git("rev-parse", `${commit}^{commit}`).trim(),
      prior,
      time: `2026-${time}.000Z`,
    }),
  );
  if (!rows.length) throw new Error(`no record table in ${report}`);
  const orders = join(projectDir, "orders");
  // The landing before the window is only named as a prior. Its order is the one whose merge log says it merged it.
  const first = git("rev-parse", `${rows.find((r) => !r.slice).prior}^{commit}`).trim();
  for (const slug of readdirSync(orders)) {
    const log = join(orders, slug, "merge.log");
    const line = existsSync(log) && readFileSync(log, "utf8").split("\n").find((l) => l.endsWith(`Z merged ${first}`));
    if (line) rows.push({ slug, commit: first, time: line.split(" ")[0] });
  }
  const proofs = rows.flatMap((r) => {
    const tree = git("rev-parse", `${r.commit}^{tree}`).trim();
    const attempts = join(orders, r.slug, "attempts");
    return (existsSync(attempts) ? readdirSync(attempts).sort() : []).flatMap((attempt) => {
      const checks = join(attempts, attempt, "checks");
      if (!existsSync(checks)) return [];
      return readdirSync(checks)
        // The oldest logs lie directly in checks/, and only the landing before the window needs one.
        .filter((name) => (name === "test.log" ? r.commit === first : tree.startsWith(name)))
        .map((name) => (name === "test.log" ? join(checks, name) : join(checks, name, "test.log")))
        .filter((path) => existsSync(path) && !/^ℹ (fail|cancelled) [1-9]/m.test(readFileSync(path, "utf8")))
        .map((path) => ({
          order_id: r.slug, commit_sha: r.commit, command: "npm test", passed: 1, log_path: path, output_sha256: sha256(path),
        }));
    });
  });
  return {
    version: "none (stand-in records)",
    orders: rows.map((r) => ({ order_id: r.slug, repo, slug: r.slug, state: "merged", merged_commit: r.commit, updated_at: r.time })),
    outbox: rows.map((r) => ({ data: JSON.stringify({ id: r.slug, repo }), at: r.time })),
    slices: new Set(rows.filter((r) => r.slice).map((r) => r.slug)),
    landingOrders: new Set(rows.filter((r) => r.feature).map((r) => r.slug)),
    attempts: [],
    proofs,
  };
}

const fromDatabase = () => snapshot(join(projectDir, "sf.sqlite"), (db) => {
  for (const [table, columns] of Object.entries(SCHEMA)) {
    const found = new Set(db.prepare("SELECT name FROM pragma_table_info(?)").all(table).map((r) => r.name));
    const missing = columns.filter((c) => !found.has(c));
    if (missing.length) throw new Error(`unexpected schema: ${table} lacks ${missing.join(", ")}`);
  }
  const all = (sql) => db.prepare(sql).all();
  return {
    version: db.prepare("SELECT version FROM schema_version").get().version,
    orders: all("SELECT order_id, repo, slug, state, merged_commit, updated_at FROM orders ORDER BY order_id"),
    outbox: all("SELECT seq, data, at FROM outbox WHERE name = 'order.merged' ORDER BY seq"),
    slices: new Set(all("SELECT order_id FROM feature_slices").map((r) => r.order_id)),
    landingOrders: new Set(all("SELECT landing_order_id AS id FROM features").map((r) => r.id)),
    attempts: all("SELECT order_id, base_commit, head_commit FROM attempts ORDER BY rowid"),
    proofs: all("SELECT order_id, commit_sha, command, passed, log_path, output_sha256 FROM proofs WHERE name = 'test'"),
  };
});
const data = values["stand-in"] ? standIn(values["stand-in"]) : fromDatabase();

// --- Landing records against first-parent history ---

const notes = [];
const note = (kind, text) => notes.push({ kind, text });

// Oldest first.
const history = git("rev-list", "--first-parent", "--reverse", `refs/heads/${BRANCH}`).trim().split("\n");
const position = new Map(history.map((c, i) => [c, i]));

const ours = data.orders.filter((o) => o.repo === repo);
if (!ours.length) throw new Error(`no order of ${repo} in the database`);
if (ours.length !== data.orders.length) note("other repository", `${data.orders.length - ours.length} orders of other repositories are left out`);

const outbox = new Map();
for (const row of data.outbox) {
  const { id, repo: of } = JSON.parse(row.data);
  if (of !== repo) continue;
  if (outbox.has(id)) note("duplicate", `${id} has more than one order.merged event; the first one counts`);
  else outbox.set(id, row.at);
}
for (const id of outbox.keys()) {
  if (!ours.some((o) => o.order_id === id && o.state === "merged"))
    note("unmatched event", `order.merged of ${id} has no merged order`);
}

const records = [];
let slices = 0;
for (const order of ours.filter((o) => o.state === "merged")) {
  const eventAt = outbox.get(order.order_id);
  const time = eventAt ?? order.updated_at;
  if (time > until) continue;
  if (data.slices.has(order.order_id)) {
    if (time >= SINCE) slices++;
    continue;
  }
  const commit = order.merged_commit
    ? tryGit("rev-parse", "--verify", "--quiet", `${order.merged_commit}^{commit}`)?.trim()
    : undefined;
  const status = !order.merged_commit ? "no commit" : !commit ? "missing commit" : position.has(commit) ? "placed" : "off-branch";
  records.push({ ...order, time, eventAt, commit, status, landing: data.landingOrders.has(order.order_id) });
}
const inWindow = (r) => r.time >= SINCE;

const placed = records.filter((r) => r.status === "placed").sort((a, b) => position.get(a.commit) - position.get(b.commit));
const unplaced = records.filter((r) => r.status !== "placed");
for (const r of unplaced.filter(inWindow)) note(r.status, `${r.slug} ${r.merged_commit ?? ""} landed ${r.time}`);

// The prior landing of each one in the window, or why it is not known.
placed.forEach((r, i) => {
  const prior = placed[i - 1];
  if (!prior) r.unknown = "no recorded landing before it";
  else if (prior.commit === r.commit) r.unknown = `shares its commit with ${prior.slug}`;
  else if (placed[i + 1]?.commit === r.commit) r.unknown = `shares its commit with ${placed[i + 1].slug}`;
  else if (prior.time > r.time) r.unknown = `its time is before that of the prior commit's landing ${prior.slug}`;
  else {
    const between = unplaced.filter((u) => u.time > prior.time && u.time <= r.time);
    if (between.length) r.unknown = `unplaced landing between: ${between.map((u) => u.slug).join(", ")}`;
    else r.prior = prior;
  }
});

/** Commits since the prior landing that no attempt of the order made. A rebase keeps author date and subject. */
function unattributed(r) {
  const key = (line) => line.slice(line.indexOf(" ") + 1);
  const made = new Set();
  let gone = 0;
  for (const a of data.attempts.filter((a) => a.order_id === r.order_id && a.base_commit && a.head_commit)) {
    const log = tryGit("log", "--format=%H %aI %s", `${a.base_commit}..${a.head_commit}`);
    if (log === undefined) gone++;
    else for (const line of log.split("\n")) if (line) made.add(key(line));
  }
  const landed = git("log", "--first-parent", "--reverse", "--format=%h %aI %s", `${r.prior.commit}..${r.commit}`)
    .split("\n")
    .filter(Boolean);
  return { gone, commits: landed.filter((line) => !made.has(key(line))) };
}

// --- Inputs ---

const trees = new Map();
/** Path to mode and blob of everything that a commit tracks. */
function tree(commit) {
  if (!trees.has(commit)) {
    const entries = git("ls-tree", "-r", "-z", "--full-tree", commit).split("\0").filter(Boolean);
    trees.set(commit, new Map(entries.map((e) => [e.slice(e.indexOf("\t") + 1), e.slice(0, e.indexOf("\t"))])));
  }
  return trees.get(commit);
}

const layouts = new Map();
/** The packages of a commit: for each directory name, its npm name, whether it has tests, and what it may import. */
function layout(commit) {
  if (layouts.has(commit)) return layouts.get(commit);
  const show = (path) => git("show", `${commit}:${path}`);
  const table = new Map();
  for (const line of (tree(commit).has("AGENTS.md") ? show("AGENTS.md") : "").split("\n")) {
    const row = line.match(/^\| `packages\/([\w-]+)` \|[^|]*\|([^|]*)\|/);
    if (row) table.set(row[1], [...row[2].matchAll(/`([\w-]+)`/g)].map((m) => m[1]));
  }
  const manifests = [...tree(commit).keys()]
    .map((path) => path.match(/^packages\/([^/]+)\/package\.json$/)?.[1])
    .filter(Boolean)
    .map((dir) => [dir, JSON.parse(show(`packages/${dir}/package.json`))]);
  const dirOf = new Map(manifests.map(([dir, m]) => [m.name, dir]));
  const found = new Map(
    manifests.map(([dir, m]) => {
      const declared = Object.keys({ ...m.dependencies, ...m.devDependencies }).flatMap((n) => dirOf.get(n) ?? []);
      const allowed = [...(table.get(dir) ?? []), ...(dir === "contracts" || !dirOf.has("@sf/contracts") ? [] : ["contracts"])];
      if (!table.has(dir)) note("import table", `${commit.slice(0, 7)}: AGENTS.md has no row for packages/${dir}`);
      for (const d of declared.filter((d) => !allowed.includes(d)))
        note("import table", `${commit.slice(0, 7)}: packages/${dir} depends on ${d}, which its row does not allow`);
      return [dir, { name: m.name, tested: Boolean(m.scripts?.test), imports: [...new Set([...declared, ...allowed])] }];
    }),
  );
  layouts.set(commit, found);
  return found;
}

function closure(dir, packages, seen = new Set()) {
  if (seen.has(dir)) return seen;
  seen.add(dir);
  for (const next of packages.get(dir)?.imports ?? []) closure(next, packages, seen);
  return seen;
}

function compare(prior, commit) {
  const [a, b] = [tree(prior), tree(commit)];
  const changed = [...new Set([...a.keys(), ...b.keys()])].filter((path) => a.get(path) !== b.get(path));
  const root = changed.filter((path) => ROOT_INPUT.test(path));
  const dirs = new Set(changed.flatMap((path) => path.match(/^packages\/([^/]+)\//)?.[1] ?? []));
  return {
    root,
    dirs: [...dirs].sort(),
    outside: OUTSIDE.filter((prefix) => changed.some((path) => path.startsWith(prefix))),
    differs: (dir) => {
      if (!layout(prior).has(dir) || root.length) return true;
      const all = new Set([...closure(dir, layout(prior)), ...closure(dir, layout(commit))]);
      return [...all].some((d) => dirs.has(d));
    },
  };
}

// --- Test logs ---

/** The summaries of a full `npm test --workspaces` log, for the packages that the commit declares tests for. */
function parse(text, commit) {
  const sections = new Map();
  let current;
  for (const line of text.split("\n")) {
    const header = line.match(/^> (@sf\/[\w-]+)@\S+ test$/);
    if (header) {
      current = {};
      sections.set(header[1], [...(sections.get(header[1]) ?? []), current]);
    }
    const count = current && line.match(/^ℹ (tests|fail|cancelled|duration_ms) (\d+(?:\.\d+)?)$/);
    if (count) (current[count[1]] ??= []).push(Number(count[2]));
  }
  const packages = new Map();
  const problems = [];
  for (const [dir, { name, tested }] of layout(commit)) {
    if (!tested) continue;
    const found = sections.get(name) ?? [];
    const s = found[0];
    const whole = found.length === 1 && ["tests", "fail", "cancelled", "duration_ms"].every((k) => s[k]?.length === 1);
    if (!whole) problems.push(`${name} ${found.length ? "incomplete or ambiguous" : "absent"}`);
    else if (s.fail[0] || s.cancelled[0]) problems.push(`${name} failed`);
    else packages.set(dir, s.duration_ms[0] / 1000);
  }
  return { packages, problems };
}

const orderDir = (r) => join(projectDir, "orders", r.slug);

/**
 * The successful full-suite run of the landed commit: the merge's log, or else the log of a passing `test` proof of an
 * attempt. The packages of an incomplete log that passed are kept.
 */
function evidence(r) {
  const short = r.commit.slice(0, 7);
  const proofs = data.proofs.filter((p) => p.order_id === r.order_id && p.commit_sha === r.commit);
  for (const p of proofs.filter((p) => !p.log_path.startsWith(orderDir(r) + sep)))
    note("path", `${r.slug}: a test proof of ${short} has its log outside ${orderDir(r)}`);
  // A log of named files is never the full suite.
  const usable = proofs.filter((p) => p.log_path.startsWith(orderDir(r) + sep) && basename(p.log_path) === "test.log");
  const mergeLog = join(orderDir(r), "merge", short, "test.log");
  const candidates = [];
  if (existsSync(mergeLog)) {
    const proof = usable.find((p) => resolve(p.log_path) === mergeLog);
    if (tryGit("rev-parse", "--verify", "--quiet", `${short}^{commit}`)?.trim() !== r.commit)
      note("path", `${r.slug}: ${short} does not name the landed commit alone`);
    else if (proof && !proof.passed) note("proof", `${r.slug}: the merge's test proof of ${short} failed`);
    else if (proof && sha256(mergeLog) !== proof.output_sha256) note("proof", `${r.slug}: merge/${short}/test.log differs from its proof`);
    else candidates.push({ path: mergeLog, label: proof ? "merge proof" : "merge log, no proof record" });
  }
  const mergeDir = join(orderDir(r), "merge") + sep;
  for (const p of usable.filter((p) => p.passed && !p.log_path.startsWith(mergeDir) && /\bnpm test\b/.test(p.command))) {
    if (!existsSync(p.log_path) || sha256(p.log_path) !== p.output_sha256)
      note("proof", `${r.slug}: the log of an attempt's test proof of ${short} is absent or changed`);
    else candidates.push({ path: p.log_path, label: "attempt proof" });
  }
  const read = candidates.map((c) => ({ ...c, ...parse(readFileSync(c.path, "utf8"), r.commit) }));
  const best = read.find((c) => !c.problems.length) ?? read[0];
  if (!best) return { label: "none", packages: new Map(), complete: false };
  if (best.problems.length) note("parse", `${r.slug} ${short} (${best.label}): ${best.problems.join(", ")}`);
  return { ...best, complete: !best.problems.length };
}

/** Seconds from the merge's "running test on" line to its "merged" line, and its other runs of the test check. */
function mergeLogOf(r) {
  const path = join(orderDir(r), "merge.log");
  if (!existsSync(path)) return {};
  const lines = readFileSync(path, "utf8").split("\n");
  const mergedAt = lines.findIndex((line) => line.endsWith(`Z merged ${r.commit}`));
  const short = r.commit.slice(0, 7);
  const starts = lines.flatMap((line, i) => (line.endsWith(`Z running test on ${short}`) ? [i] : []));
  if (mergedAt < 0) return { runs: starts.length };
  const at = (i) => Date.parse(lines[i].split(" ")[0]);
  const last = starts.filter((i) => i < mergedAt).at(-1);
  return {
    merged: at(mergedAt),
    runs: starts.length,
    interval: last === undefined ? undefined : (at(mergedAt) - at(last)) / 1000,
  };
}

/** The other test logs of the order: merges of other commits, and full runs of attempts. */
function otherRuns(r, used) {
  const logs = (dir) => (existsSync(dir) ? readdirSync(dir).sort().map((name) => join(dir, name)) : []);
  const merge = logs(join(orderDir(r), "merge"));
  const attempts = logs(join(orderDir(r), "attempts")).flatMap((a) => logs(join(a, "checks")));
  const found = (dirs) => dirs.map((d) => join(d, "test.log")).filter((p) => p !== used && existsSync(p));
  return { merge: found(merge).map((p) => basename(dirname(p))), attempts: found(attempts).length };
}

// --- The replay ---

const window = records.filter(inWindow).sort((a, b) => (a.status === "placed" && b.status === "placed"
  ? position.get(a.commit) - position.get(b.commit)
  : a.time.localeCompare(b.time)));
const runs = new Map();
const runOf = (r) => runs.get(r) ?? runs.set(r, evidence(r)).get(r);

const rows = [];
for (const r of window) {
  const run = r.status === "placed" ? runOf(r) : { label: "none", packages: new Map(), complete: false };
  const log = r.status === "placed" ? mergeLogOf(r) : {};
  if (!r.eventAt) note("time fallback", `${r.slug}: no order.merged event, so orders.updated_at ${r.time}`);
  else if (Math.abs(Date.parse(r.eventAt) - Date.parse(r.updated_at)) > 5000)
    note("time", `${r.slug}: order.merged ${r.eventAt}, updated_at ${r.updated_at}`);
  if (log.merged !== undefined && Math.abs(log.merged - Date.parse(r.time)) > 5000)
    note("time", `${r.slug}: recorded ${r.time}, merge.log "merged" ${new Date(log.merged).toISOString()}`);
  if (r.status === "placed" && log.merged === undefined) note("merge.log", `${r.slug}: no "merged ${r.commit.slice(0, 7)}" line`);
  if (log.runs > 1) note("retry", `${r.slug}: ${log.runs} test runs on ${r.commit.slice(0, 7)}; only the last log remains`);

  const row = { r, run, log, classes: new Map(), skipped: 0, unknownSeconds: 0 };
  if (r.status === "placed") {
    const other = otherRuns(r, run.path);
    if (other.merge.length || other.attempts)
      note("other runs", `${r.slug}: merge logs of ${other.merge.join(", ") || "no other commit"}, ${other.attempts} attempt test logs not used`);
  }
  const packages = r.status === "placed" ? [...layout(r.commit)].filter(([, p]) => p.tested).map(([dir]) => dir) : [];
  if (r.prior) {
    const inputs = compare(r.prior.commit, r.commit);
    const prior = runOf(r.prior);
    row.inputs = inputs;
    row.priorRun = prior;
    const found = unattributed(r);
    if (found.commits.length)
      note("unattributed commits", `${r.slug}: ${found.commits.map((c) => c.split(" ")[0]).join(", ")} match no attempt's commit (direct, or rewritten)`);
    if (found.gone) note("unattributed commits", `${r.slug}: ${found.gone} attempt ranges are no longer in the repository`);
    for (const dir of packages) {
      const cls = inputs.differs(dir) ? "miss" : prior.packages.has(dir) ? "hit" : "equal, unproven";
      row.classes.set(dir, cls);
      if (cls !== "hit") continue;
      const seconds = run.packages.get(dir);
      if (seconds === undefined) row.unknownSeconds++;
      else row.skipped += seconds;
    }
  } else for (const dir of packages) row.classes.set(dir, "unknown predecessor");
  row.suite = run.complete ? [...run.packages.values()].reduce((a, b) => a + b, 0) : undefined;
  rows.push(row);
}

// --- Output ---

const s = (n) => (n === undefined ? "unknown" : n.toFixed(3));
const table = (head, body) =>
  console.log([head, head.map(() => "---"), ...body].map((r) => `| ${r.join(" | ")} |`).join("\n") + "\n");
const hitsOf = (row) => [...row.classes.values()].filter((c) => c === "hit").length;

console.log(`# Replay of landings on ${BRANCH}, ${SINCE} to ${until}\n`);
console.log(`Schema version ${data.version}. Recorded: times, commits, package and suite seconds, merge.log interval. Computed: inputs changed, classes, skipped and modeled seconds.\n`);
console.log(`## Landings (${rows.length})\n`);
table(
  ["landed (UTC)", "order", "commit", "prior", "inputs changed", "outside inputs changed", "classes", "runs skipped", "s skipped", "recorded suite s", "modeled suite s", "merge.log s", "evidence / prior's"],
  rows.map((row) => {
    const { r, run, log, inputs, classes } = row;
    const by = new Map();
    for (const [dir, cls] of classes) by.set(cls, [...(by.get(cls) ?? []), dir]);
    const skipped = !r.prior ? "unknown" : row.unknownSeconds ? `${s(row.skipped)} + unknown` : s(row.skipped);
    return [
      r.time,
      `${r.slug}${r.landing ? " (feature)" : ""}${r.eventAt ? "" : " *"}`,
      r.commit?.slice(0, 7) ?? "none",
      r.prior?.commit.slice(0, 7) ?? `unknown: ${r.unknown ?? r.status}`,
      inputs ? [...inputs.dirs, ...inputs.root].join(", ") || "none" : "unknown",
      inputs ? inputs.outside.join(", ") || "none" : "unknown",
      [...by].map(([cls, dirs]) => `${cls}: ${dirs.join(" ")}`).join("; ") || "unknown",
      r.prior ? hitsOf(row) : "unknown",
      skipped,
      s(row.suite),
      row.suite === undefined || !r.prior ? "unknown" : s(row.suite - row.skipped),
      s(log.interval),
      `${run.label} / ${row.priorRun?.label ?? "none"}`,
    ];
  }),
);
console.log(`\\* time from orders.updated_at. "merge.log s" is from the last "running test on <commit>" line to "merged <commit>": the test check, the fast-forward and the record of the merge. It is not the whole merge.\n`);

const samples = [
  ["all recorded landings", rows],
  ["evaluable (prior known)", rows.filter((row) => row.r.prior)],
  ["complete (prior known, both runs whole and passed)", rows.filter((row) => row.r.prior && row.run.complete && row.priorRun.complete)],
];
console.log("## Aggregates\n");
table(
  ["sample", "landings", "@sf/sf hits / landings", "hits with seconds", "@sf/sf s skipped / recorded", "package hits / package runs", "all s skipped / suite s recorded", "hits, seconds unknown"],
  samples.map(([label, sample]) => {
    const sf = sample.filter((row) => row.classes.get("sf") === "hit");
    const timed = sf.filter((row) => row.run.packages.has("sf"));
    const sum = (xs, f) => xs.reduce((a, x) => a + f(x), 0);
    const complete = sample.filter((row) => row.suite !== undefined);
    return [
      label,
      sample.length,
      `${sf.length} / ${sample.length}`,
      `${timed.length} / ${sf.length}`,
      `${s(sum(timed, (row) => row.run.packages.get("sf")))} / ${s(sum(sample, (row) => row.run.packages.get("sf") ?? 0))}`,
      `${sum(sample, hitsOf)} / ${sum(sample, (row) => row.classes.size)}`,
      `${s(sum(complete, (row) => row.skipped))} / ${s(sum(complete, (row) => row.suite))} (${complete.length} landings with a whole run)`,
      sum(sample, (row) => row.unknownSeconds),
    ];
  }),
);
console.log("Seconds are sums of package durations, not end-to-end time. A hit without a timing of the current run counts as a hit and adds no seconds.\n");

const slots = rows.flatMap((row) => [...row.classes.values()]);
const count = (cls) => slots.filter((c) => c === cls).length;
console.log("## Accounting\n");
console.log(`- merged records in the window: ${rows.length + slices} = ${rows.length} landings + ${slices} feature slices left out`);
console.log(`- landings: ${rows.length} = ${rows.filter((r) => r.r.prior).length} prior known + ${rows.filter((r) => r.r.status === "placed" && !r.r.prior).length} prior unknown + ${rows.filter((r) => r.r.status !== "placed").length} not on ${BRANCH} or without a commit`);
console.log(`- landings with a whole successful run: ${rows.filter((r) => r.run.complete).length}, without: ${rows.filter((r) => !r.run.complete).length}`);
console.log(`- package slots: ${slots.length} = ${count("hit")} hit + ${count("miss")} miss + ${count("equal, unproven")} equal but unproven + ${count("unknown predecessor")} unknown predecessor`);
if (window.length) {
  const last = rows.filter((row) => row.r.status === "placed").at(-1);
  if (last) console.log(`- last landing replayed: ${last.r.commit}`);
}

console.log(`\n## Discrepancies and other runs (${notes.length})\n`);
// A commit's layout is read once, so its notes are not repeated.
for (const n of [...new Set(notes.map((n) => `- ${n.kind}: ${n.text}`))].sort()) console.log(n);

// --- Sensitivity to the inventory of outside test inputs ---

/**
 * The tracked files that the audit in REPORT.md found tests of a package reading outside the package and its allowed
 * imports. A path ending in "/" stands for everything under it. `reader` and `marker` are the test file and the text in
 * it that do the read, so that a commit without them is reported. The entry counts there too.
 */
function inventory() {
  const agents = ["packages/agents/test/claude-code.test.ts", 'new URL("../../../"'];
  const agentRuns = ["packages/agents/test/claude-code.test.ts", "packages/journal/test/brief.test.ts"];
  const definition = ["packages/definition/test/load.test.ts", 'new URL("../../.."'];
  const review = ["packages/sf/test/review.test.ts", 'new URL("../../.."'];
  const driver = ["packages/sf/test/driver-skill.test.ts", 'new URL("../../../skills/sf-driver"'];
  // What loadDefinition reads of a repository. CLAUDE.md and .config/wt.toml are absent now, and looked for.
  const loaded = [".factory/", "AGENTS.md", "docs/adr/README.md", "CLAUDE.md", ".config/wt.toml"];
  const entries = (dir, paths, [reader, marker]) => paths.map((path) => ({ dir, path, reader, marker }));
  return [
    ...entries("agents", loaded, agents),
    ...entries(
      "agents",
      ["package.json", "tsconfig.json", "src/", "test/brief.test.ts", "test/state.ts"].map((p) => `packages/journal/${p}`),
      agentRuns,
    ),
    ...entries("definition", loaded, definition),
    ...entries("sf", loaded, review),
    ...entries("sf", ["skills/sf-driver/"], driver),
  ];
}

const under = (path, entry) => (entry.endsWith("/") ? path.startsWith(entry) : path === entry);
function changedUnder(prior, commit, entry) {
  const [a, b] = [tree(prior), tree(commit)];
  return [...new Set([...a.keys(), ...b.keys()])].filter((p) => under(p, entry) && a.get(p) !== b.get(p)).sort();
}

/** The rows with each package also missing on a change to one of its entries. `removed` takes the hits that go. */
function withInventory(removed = []) {
  const INVENTORY = inventory();
  return rows.map((row) => {
    if (!row.r.prior) return row;
    const classes = new Map(row.classes);
    let skipped = row.skipped;
    for (const [dir, cls] of row.classes) {
      const changed = INVENTORY.filter((e) => e.dir === dir).flatMap((e) => changedUnder(row.r.prior.commit, row.r.commit, e.path));
      if (!changed.length || cls === "miss") continue;
      classes.set(dir, "miss");
      if (cls !== "hit") continue;
      const seconds = row.run.packages.get(dir);
      skipped -= seconds ?? 0;
      removed.push([row.r.commit.slice(0, 7), dir, s(seconds), changed.join(", ")]);
    }
    return { ...row, classes, skipped };
  });
}

function sensitivity() {
  const INVENTORY = inventory();
  const show = (commit, path) => (tree(commit).has(path) ? git("show", `${commit}:${path}`) : "");
  const evaluated = rows.filter((row) => row.r.prior);
  const commits = [...new Set(evaluated.flatMap((row) => [row.r.prior.commit, row.r.commit]))];
  const unresolved = new Map();
  const flag = (text, commit) => unresolved.set(text, [...(unresolved.get(text) ?? []), commit.slice(0, 7)]);
  for (const commit of commits) {
    for (const e of INVENTORY) {
      if (!show(commit, e.reader).includes(e.marker)) flag(`${e.dir}: ${e.reader} does not have ${e.marker}; ${e.path} still counts`, commit);
    }
    // A factory can name more files that the loader reads. One that the inventory lacks would be a missed input.
    for (const file of [...tree(commit).keys()].filter((p) => p.startsWith(".factory/") && /\.(md|yaml)$/.test(p))) {
      for (const line of show(commit, file).split("\n")) {
        const named = line.match(/^\s*guidance:(.*)$/)?.[1].trim();
        if (named === undefined) continue;
        if (!/^\[[^\]]*\]$/.test(named)) flag(`guidance in ${file} is not a one-line list, so it was not read`, commit);
        else {
          for (const path of named.slice(1, -1).split(",").map((p) => p.trim()).filter(Boolean)) {
            if (!INVENTORY.some((e) => under(path, e.path))) flag(`${file} names guidance ${path}, which the inventory lacks`, commit);
          }
        }
      }
    }
    // Only this one spelling of an outside read is searched for.
    for (const path of [...tree(commit).keys()].filter((p) => /^packages\/[^/]+\/test\/.*\.(ts|mjs)$/.test(p))) {
      if (/new URL\("\.\.\/\.\.\//.test(show(commit, path)) && !INVENTORY.some((e) => e.reader === path))
        flag(`${path} builds a path above its package, and the inventory has no entry for it`, commit);
    }
  }

  const removed = [];
  const adjusted = withInventory(removed);

  console.log(`\n## Inventory sensitivity\n`);
  console.log(`${INVENTORY.length} entries. A package also misses when one of its entries differs from the prior landing, absent or present. This is a sensitivity analysis of the listed files, not proof that a hit is safe.\n`);
  const totals = (sample) => {
    const hits = sample.filter((row) => row.classes.get("sf") === "hit");
    const slots = sample.flatMap((row) => [...row.classes.values()]);
    const sum = (xs, f) => xs.reduce((a, x) => a + f(x), 0);
    return [
      `${hits.length} / ${sample.length}`,
      s(sum(hits, (row) => row.run.packages.get("sf") ?? 0)),
      `${slots.filter((c) => c === "hit").length} / ${slots.length}`,
      s(sum(sample.filter((row) => row.suite !== undefined), (row) => row.skipped)),
    ];
  };
  table(["keys", "@sf/sf hits / landings", "@sf/sf s skipped", "package hits / package runs", "all s skipped"], [
    ["baseline", ...totals(rows)],
    ["with inventory", ...totals(adjusted)],
  ]);
  console.log(`### Removed hits (${removed.length})\n`);
  table(["commit", "package", "s no longer skipped", "changed paths"], removed);
  console.log(`### Entries, and the landings with a known prior that changed each (of ${evaluated.length})\n`);
  table(
    ["package", "entry", "landings that changed it", "tracked at the last commit"],
    INVENTORY.map((e) => [
      e.dir,
      e.path,
      evaluated.filter((row) => changedUnder(row.r.prior.commit, row.r.commit, e.path).length).length,
      [...tree(evaluated.at(-1).r.commit).keys()].some((p) => under(p, e.path)) ? "yes" : "no",
    ]),
  );
  console.log(`### Unresolved or historically different (${unresolved.size})\n`);
  for (const [text, at] of [...unresolved].sort()) console.log(`- ${text} (${at.length} of ${commits.length} commits, first ${at[0]})`);
  console.log("- Not in any key: Git and wt state of this repository, environment, installed tools and node_modules, machine, load and clock.");
}

// --- Several test tasks inside @sf/sf ---

const SF_TEST = /^packages\/sf\/test\/.*\.test\.ts$/;

const sources = new Map();
/** A tracked file's text, read once for each blob. */
function source(commit, path) {
  const entry = tree(commit).get(path);
  if (!sources.has(entry)) sources.set(entry, git("cat-file", "blob", entry.split(" ")[2]));
  return sources.get(entry);
}

/**
 * The tracked paths that can change the result of one sf test file, from its imports and those of its helpers. A file
 * that reaches src/main.ts can run any command, so it gets all of src and the whole of every package that sf may use.
 */
function fileInputs(commit, test) {
  const all = tree(commit);
  const packages = layout(commit);
  const inputs = new Set([...all.keys()].filter((p) => /^packages\/sf\/(?!src\/|test\/)/.test(p)));
  const under = (prefix) => [...all.keys()].filter((p) => p.startsWith(prefix));
  const whole = (dir) => closure(dir, packages).forEach((d) => d !== "sf" && under(`packages/${d}/`).forEach((p) => inputs.add(p)));
  const queue = [test];
  let cli = false;
  const visit = () => {
    while (queue.length) {
      const path = queue.pop();
      if (inputs.has(path) || !all.has(path)) continue;
      inputs.add(path);
      if (!/\.(ts|mjs)$/.test(path)) continue;
      for (const [, , spec] of source(commit, path).matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|new URL\(\s*)(["'`])([^"'`\n]+)\1/g)) {
        const dir = spec.match(/^@sf\/([\w-]+)/)?.[1];
        if (dir) whole(dir);
        else if (!spec.startsWith(".")) continue;
        // A computed module name: any source file.
        else if (spec.includes("${")) queue.push(...under("packages/sf/src/"));
        else queue.push(posix.join(posix.dirname(path), spec));
      }
    }
  };
  visit();
  if (inputs.has("packages/sf/src/main.ts")) {
    cli = true;
    whole("sf");
    queue.push(...under("packages/sf/src/"));
    visit();
  }
  return { inputs, cli };
}

/**
 * The seconds of each top-level test of the sf section of a log, given to a test file by the test's name in the source.
 * A name that fits no file or more than one stays unmapped.
 */
function fileSeconds(log, commit, files) {
  const exact = new Map();
  const patterns = [];
  const add = (map, key, file) => map.set(key, (map.get(key) ?? new Set()).add(file));
  for (const file of files) {
    for (const [, quote, name] of source(commit, file).matchAll(/\btest\(\s*(["'`])((?:\\.|(?!\1)[^\\])*)\1/g)) {
      const text = name.replace(/\\(["'`\\])/g, "$1");
      if (quote === "`" && text.includes("${")) {
        const literal = text.split(/\$\{[^}]*\}/).map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
        patterns.push([new RegExp(`^${literal.join(".*")}$`), file]);
      } else add(exact, text, file);
    }
  }
  const seconds = new Map(files.map((f) => [f, 0]));
  let inSf = false;
  let unmapped = 0;
  let ambiguous = 0;
  let total = 0;
  for (const line of log.split("\n")) {
    if (line.startsWith("> @sf/")) inSf = line.startsWith("> @sf/sf@");
    // The reporter ends with the counts, after which it repeats failures and skips.
    else if (inSf && line.startsWith("ℹ tests ")) inSf = false;
    const found = inSf && line.match(/^[✔﹣] (.*) \((\d+(?:\.\d+)?)ms\)(?: # .*)?$/);
    if (!found) continue;
    const [, name, ms] = found;
    const fit = exact.get(name) ?? new Set(patterns.filter(([p]) => p.test(name)).map(([, f]) => f));
    total += ms / 1000;
    if (fit.size === 1) seconds.set([...fit][0], seconds.get([...fit][0]) + ms / 1000);
    else if (fit.size) ambiguous += ms / 1000;
    else unmapped += ms / 1000;
  }
  return { seconds, unmapped, ambiguous, total };
}

/** Elapsed time of `jobs` started in order on `workers`, as `node --test` starts files. */
function makespan(jobs, workers) {
  const free = Array(workers).fill(0);
  for (const job of jobs) free[free.indexOf(Math.min(...free))] += job;
  return Math.max(...free);
}

function split() {
  // node --test runs os.availableParallelism() - 1 files at once, and the machine of the recorded runs has 12.
  const WORKERS = 11;
  const evaluated = rows.filter((row) => row.r.prior);
  const sum = (xs, f = (x) => x) => xs.reduce((a, x) => a + f(x), 0);
  const pct = (n, d) => `${n} / ${d} (${((100 * n) / d).toFixed(1)}%)`;
  const external = inventory().filter((e) => e.dir === "sf");
  const readers = (file) => external.filter((e) => e.reader === file).map((e) => e.path);
  const changed = (prior, commit, paths) => {
    const [a, b] = [tree(prior), tree(commit)];
    return [...paths].some((p) =>
      p.endsWith("/")
        ? [...new Set([...a.keys(), ...b.keys()])].some((q) => q.startsWith(p) && a.get(q) !== b.get(q))
        : a.get(p) !== b.get(p),
    );
  };
  const sfMiss = (row, keys) =>
    row.classes.get("sf") !== "hit" || (keys === "inventory" && changed(row.r.prior.commit, row.r.commit, external.map((e) => e.path)));

  console.log(`\n## @sf/sf reruns and test tasks\n`);
  const excluded = rows.length - evaluated.length;
  console.log(`Coverage: ${evaluated.length} of ${rows.length} landings have a known prior (${excluded} unknown); ${slices} feature slices are left out; their changes are in their feature's landing.\n`);
  // Unknowns and slices counted wholly for or against, so that no exclusion decides the trigger.
  table(
    ["keys", "confirmed reruns / known", "unproven or unknown", "if every unknown and slice were a hit", "if every one were a rerun"],
    ["baseline", "inventory"].map((keys) => {
      const missed = evaluated.filter((row) => sfMiss(row, keys));
      const unproven = missed.filter((row) => row.classes.get("sf") === "equal, unproven").length;
      const reruns = missed.length - unproven;
      const all = rows.length + slices;
      return [keys, pct(reruns, evaluated.length), unproven + excluded, pct(reruns, all), pct(reruns + unproven + excluded + slices, all)];
    }),
  );

  // Would a cache that matches any earlier landing, and not only the prior one, hit more?
  const sfKey = (commit) => {
    const dirs = closure("sf", layout(commit));
    return [...tree(commit)]
      .filter(([p]) => ROOT_INPUT.test(p) || dirs.has(p.match(/^packages\/([^/]+)\//)?.[1]))
      .map((e) => e.join(" "))
      .sort()
      .join("\n");
  };
  const earlier = evaluated.filter((row, i) => {
    if (row.classes.get("sf") === "hit") return false;
    const key = sfKey(row.r.commit);
    return evaluated.slice(0, i).some((e) => sfKey(e.r.commit) === key);
  });
  console.log(`Misses whose baseline sf inputs equal those of an earlier replayed landing: ${earlier.length}.\n`);

  const times = rows.filter((row) => row.r.status === "placed").map((row) => Date.parse(row.r.time));
  const span = (Math.max(...times) - Math.min(...times)) / 3_600_000;
  const window = (Date.parse(until) - Date.parse(SINCE)) / 3_600_000;
  console.log(`Span: ${span.toFixed(3)} h from the first to the last landing (window ${window.toFixed(3)} h). Rate: ${rows.length} landings, ${((24 * rows.length) / span).toFixed(1)} a day over the span, ${((24 * rows.length) / window).toFixed(1)} over the window.\n`);

  // Each sf test file of each landing.
  const cache = new Map();
  const inputsOf = (commit, file) => {
    const key = `${commit} ${file}`;
    return cache.get(key) ?? cache.set(key, fileInputs(commit, file)).get(key);
  };
  const landings = evaluated.map((row) => {
    const { commit } = row.r;
    const prior = row.r.prior.commit;
    const files = [...tree(commit).keys()].filter((p) => SF_TEST.test(p)).sort();
    const hit = { baseline: new Set(), inventory: new Set() };
    for (const file of files) {
      // A file with no pass in the prior landing's run must run.
      if (!tree(prior).has(file) || !row.priorRun.packages.has("sf") || row.inputs.root.length) continue;
      const paths = new Set([...inputsOf(prior, file).inputs, ...inputsOf(commit, file).inputs]);
      if (changed(prior, commit, paths)) continue;
      hit.baseline.add(file);
      if (!changed(prior, commit, readers(file))) hit.inventory.add(file);
    }
    if (row.classes.get("sf") === "hit" && hit.baseline.size !== files.length) throw new Error(`${commit}: a package hit has a file miss`);
    const log = row.run.path ? readFileSync(row.run.path, "utf8") : "";
    return { row, files, hit, time: fileSeconds(log, commit, files), recorded: row.run.packages.get("sf") };
  });

  const last = landings.at(-1);
  const cli = last.files.filter((f) => inputsOf(last.row.r.commit, f).cli);
  console.log(`Test files at the last landing: ${last.files.length}, of which ${cli.length} reach src/main.ts. The others: ${last.files.filter((f) => !cli.includes(f)).map((f) => basename(f)).join(", ")}.\n`);

  const timed = landings.filter((l) => l.recorded !== undefined);
  const testSeconds = sum(timed, (l) => l.time.total);
  console.log(`Test durations: ${timed.length} of ${landings.length} landings have an sf run. Of ${s(testSeconds)} summed test seconds, ${s(sum(timed, (l) => l.time.unmapped))} fit no file and ${s(sum(timed, (l) => l.time.ambiguous))} fit more than one. A sum of test durations is work, not elapsed time: it is ${(testSeconds / sum(timed, (l) => l.recorded)).toFixed(2)} times the recorded package seconds.`);
  const ratios = timed.map((l) => makespan(l.files.map((f) => l.time.seconds.get(f)), WORKERS) / l.recorded).sort((a, b) => a - b);
  console.log(`Simulated elapsed over recorded, all files on ${WORKERS} workers: min ${ratios[0].toFixed(2)}, median ${ratios[ratios.length >> 1].toFixed(2)}, max ${ratios.at(-1).toFixed(2)}.\n`);

  // Tasks: a set of files that runs or is skipped as one.
  const groupings = {
    "one task per file": (file) => file,
    "four tasks: CLI, review, driver-skill, other": (file, l) =>
      /\/(review|driver-skill)\.test\.ts$/.test(file) ? basename(file) : inputsOf(l.row.r.commit, file).cli ? "cli" : "other",
  };
  const body = [];
  for (const keys of ["baseline", "inventory"]) {
    for (const [label, group] of Object.entries(groupings)) {
      let files = 0;
      let skippedFiles = 0;
      let helped = 0;
      let work = 0;
      // Two models of elapsed time: the simulated schedule, and a share equal to the share of test work skipped.
      const elapsed = [0, 0];
      for (const l of landings) {
        if (!sfMiss(l.row, keys)) continue;
        const missed = new Set(l.files.filter((f) => !l.hit[keys].has(f)).map((f) => group(f, l)));
        const skip = l.files.filter((f) => !missed.has(group(f, l)));
        files += l.files.length;
        skippedFiles += skip.length;
        if (skip.length) helped++;
        if (l.recorded === undefined) continue;
        work += sum(skip, (f) => l.time.seconds.get(f));
        const jobs = (set) => set.map((f) => l.time.seconds.get(f));
        const rest = l.files.filter((f) => !skip.includes(f));
        // The little time that fits no file runs again, as one job, unless nothing else does.
        const unplaced = rest.length ? l.time.unmapped + l.time.ambiguous : 0;
        if (!skip.length) continue;
        elapsed[0] += l.recorded * Math.max(0, 1 - makespan([...jobs(rest), unplaced], WORKERS) / makespan(jobs(l.files), WORKERS));
        elapsed[1] += (l.recorded * sum(jobs(skip))) / l.time.total;
      }
      const missed = landings.filter((l) => sfMiss(l.row, keys)).length;
      body.push([keys, label, missed, helped, `${skippedFiles} / ${files}`, s(work), s(elapsed[0]), s(elapsed[1]), `${((24 * Math.min(...elapsed)) / window).toFixed(0)} to ${((24 * Math.max(...elapsed)) / span).toFixed(0)}`]);
    }
  }
  console.log("Beyond the package cache: only landings where the package misses. Files that run again are assumed to run in one `node --test` call.\n");
  table(["keys", "tasks", "package misses", "misses with a skipped file", "files skipped", "test work skipped, summed s", "elapsed s skipped, schedule model", "elapsed s skipped, work-share model", "s/day, lowest to highest"], body);

  console.log("### Package cache, seconds per day\n");
  table(
    ["keys", "scope", "s skipped", `s/day over the window (×24/${window.toFixed(3)})`, `s/day over the span (×24/${span.toFixed(3)})`],
    ["baseline", "inventory"].flatMap((keys) => {
      const used = keys === "baseline" ? rows : withInventory();
      return [
        ["@sf/sf", sum(used.filter((row) => row.classes.get("sf") === "hit"), (row) => row.run.packages.get("sf") ?? 0)],
        ["all packages", sum(used.filter((row) => row.suite !== undefined), (row) => row.skipped)],
      ].map(([scope, total]) => [keys, scope, s(total), ((24 * total) / window).toFixed(0), ((24 * total) / span).toFixed(0)]);
    }),
  );
}

if (values.inventory) sensitivity();
if (values.split) split();
