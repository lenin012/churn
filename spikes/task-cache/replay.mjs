// Replays the default-branch landings of a window against a per-package test cache that would skip a package whose
// inputs equal those of the immediately prior landing, where it passed. It writes only to stdout and, for the time of
// the run, a temporary copy of the database.
//
//   node spikes/task-cache/replay.mjs <state dir> --until <ISO time> [--repo <dir>]
//
// The window is 2026-12-26T00:00:00Z to --until, both included. --repo is the checkout whose orders are replayed; the
// default is the main checkout of the repository that holds this script.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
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
  options: { until: { type: "string" }, repo: { type: "string" } },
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

const data = snapshot(join(projectDir, "sf.sqlite"), (db) => {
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

const sha256 = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");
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
