// Spike: Turborepo's local cache across worktrees. Node 24. See REPORT.md.
//   node spikes/turbo-local-cache/run.mjs <verify-config | guard-test | replay [--write]>
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const PIN = "36b8608b0f3ba3f2eed74c62f64695e40b232442";
const SINCE = Date.parse("2026-12-26T00:00:00Z") / 1000;
const TURBO = "2.11.17";
const CAP = 2;
const PACKAGE_MANAGER = "npm@11.19.0";

const here = dirname(fileURLToPath(import.meta.url));
const source = join(here, "../..");
const REPORT = join(here, "REPORT.md");
const config = {
  $schema: "https://turborepo.dev/schema.json",
  ui: "stream",
  noUpdateNotifier: true,
  envMode: "loose",
  remoteCache: { enabled: false },
  tasks: { typecheck: { cache: false }, test: { cache: true } },
};

function sh(cmd, args, { cwd, env, ok = true } = {}) {
  const run = spawnSync(cmd, args, { cwd, env, encoding: "utf8", maxBuffer: 1 << 28 });
  if (ok && run.status !== 0) throw new Error(`${cmd} ${args.join(" ")}: ${run.status ?? run.signal}\n${run.stderr}${run.stdout}`);
  return run;
}

function childEnv(root) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !/^(SF_|HC_|TURBO_|npm_|NODE_TEST_CONTEXT$)/i.test(key)),
  );
  return {
    ...env,
    PATH: `${dirname(process.execPath)}${delimiter}${env.PATH}`,
    HOME: join(root, "home"),
    npm_config_cache: join(process.env.HOME, ".npm"),
    npm_config_update_notifier: "false",
    SF_STATE_DIR: join(root, "state"),
    SF_CONFIG_DIR: join(root, "config"),
    HC_SESSION: "sf-spike-turbo-cache",
    TURBO_TELEMETRY_DISABLED: "1",
  };
}

// A fresh temporary root with a detached clone of the pin and its own install. Always removed.
function withClone(body) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sf-turbo-cache-")));
  const remove = () => rmSync(root, { recursive: true, force: true });
  process.once("exit", remove);
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => process.exit(1));
  try {
    const env = childEnv(root);
    mkdirSync(env.HOME);
    const common = sh("git", ["-C", source, "rev-parse", "--path-format=absolute", "--git-common-dir"]).stdout.trim();
    const clone = join(root, "clone");
    sh("git", ["clone", "-q", "--no-hardlinks", "--single-branch", "--branch", "main", "--no-checkout", common, clone], { env });
    const git = (...args) => sh("git", ["-C", clone, ...args], { env }).stdout;
    git("checkout", "-q", "-f", "-B", "main", PIN);
    git("remote", "remove", "origin");
    sh(join(dirname(process.execPath), "npm"), ["ci", "--prefer-offline", "--no-audit", "--no-fund"], { cwd: clone, env });
    const bin = join(clone, `node_modules/@turbo/${process.platform === "win32" ? "windows" : process.platform}-${process.arch === "x64" ? "64" : process.arch}/bin/turbo`);
    assert.equal(sh(bin, ["--skip-infer", "--version"], { cwd: clone, env }).stdout.trim(), TURBO);
    const configPath = join(root, "turbo.baseline.json");
    writeFileSync(configPath, JSON.stringify(config, null, 2));
    return body({ root, clone, env, git, bin, configPath });
  } finally {
    remove();
    console.error(`cleanup: ${root} exists=${existsSync(root)}`);
  }
}

function dry({ bin, cwd, env, configPath, task = "test", filters = [] }) {
  const flags = configPath ? [`--root-turbo-json=${configPath}`] : [];
  const run = sh(bin, ["--skip-infer", "run", task, "--dry=json", ...flags, ...filters.map((f) => `--filter=${f}`)], { cwd, env });
  return JSON.parse(run.stdout).tasks.filter((t) => t.command !== "<NONEXISTENT>");
}

// ---- Cap guard: at most CAP executions of the whole suite, ever, failed and interrupted ones included. ----

function fixedTemp() {
  // TMPDIR differs between sessions; macOS's per-user temporary directory does not.
  const user = process.platform === "darwin" ? sh("getconf", ["DARWIN_USER_TEMP_DIR"]).stdout.trim() : "";
  return join(user || tmpdir(), "sf-spike-turbo-local-cache-ledger.json");
}

const USED_LINE = /^Full-suite executions used: (\d+) of 2$/m;

function guard({ ledger = fixedTemp(), report = REPORT } = {}) {
  const locked = (body) => {
    const lock = `${ledger}.lock`;
    mkdirSync(lock); // A lock left behind refuses every later run, which is the safe side.
    try {
      return body();
    } finally {
      rmdirSync(lock);
    }
  };
  const read = () => {
    const stored = existsSync(ledger) ? JSON.parse(readFileSync(ledger, "utf8")) : { used: 0 };
    const line = readFileSync(report, "utf8").match(USED_LINE);
    if (!line || !Number.isInteger(stored.used)) throw new Error("guard: unreadable count; refusing");
    return Math.max(stored.used, Number(line[1]));
  };
  const write = (used) => {
    writeFileSync(`${ledger}.tmp`, JSON.stringify({ used }));
    renameSync(`${ledger}.tmp`, ledger);
    writeFileSync(report, readFileSync(report, "utf8").replace(USED_LINE, `Full-suite executions used: ${used} of ${CAP}`));
  };
  return {
    used: read,
    reserve: () =>
      locked(() => {
        const used = read();
        if (used >= CAP) throw new Error(`guard: ${used} of ${CAP} full-suite executions used; refusing`);
        write(used + 1);
      }),
    release: () => locked(() => write(read() - 1)),
  };
}

// The only way this spike executes a task. The slot is taken before launch and returned only
// when the run's own summary shows that every task finished and not every one executed.
function guardedRun({ bin, cwd, env, configPath, task = "test", filters = [], extra = [], counter = guard(), stdio = "inherit" }) {
  const all = dry({ bin, cwd, env, configPath, task });
  const scope = filters.length ? dry({ bin, cwd, env, configPath, task, filters }) : all;
  assert(all.length > 0, "guard: preflight found no task");
  const ids = new Set(all.map((t) => t.taskId));
  assert(scope.every((t) => ids.has(t.taskId)), "guard: preflight scope holds an unknown task");
  // Hard bound: a filter that leaves a task out of scope. A predicted cache hit is not a bound.
  const bounded = scope.length < all.length;
  if (!bounded) counter.reserve();
  const runs = join(cwd, ".turbo/runs");
  const before = new Set(existsSync(runs) ? readdirSync(runs) : []);
  const run = spawnSync(
    bin,
    ["--skip-infer", "run", task, "--summarize", "--continue=always", "--concurrency=1",
      ...(configPath ? [`--root-turbo-json=${configPath}`] : []), ...filters.map((f) => `--filter=${f}`), ...extra],
    { cwd, env, stdio },
  );
  const added = existsSync(runs) ? readdirSync(runs).filter((name) => !before.has(name)) : [];
  const tasks = added.length === 1 ? JSON.parse(readFileSync(join(runs, added[0]), "utf8")).tasks : [];
  const executed = tasks.filter((t) => t.cache?.status !== "HIT").length;
  const reliable =
    !run.signal && run.status === 0 && !run.error &&
    tasks.length === scope.length && tasks.every((t) => t.execution?.exitCode === 0 || t.cache?.status === "HIT");
  if (!bounded && reliable && executed < all.length) counter.release();
  return { status: run.status, signal: run.signal, bounded, reliable, executed, tasks: tasks.length, all: all.length };
}

function guardTest() {
  withClone(({ root, env, bin }) => {
    const report = join(root, "report.md");
    const ledger = join(root, "ledger.json");
    const reset = (reported, stored) => {
      writeFileSync(report, `x\nFull-suite executions used: ${reported} of 2\n`);
      rmSync(ledger, { force: true });
      if (stored !== undefined) writeFileSync(ledger, JSON.stringify({ used: stored }));
      return guard({ ledger, report });
    };
    assert.equal(reset(0, 2).used(), 2);
    assert.equal(reset(2, 0).used(), 2);
    assert.throws(() => reset(1, 2).reserve(), /refusing/);
    assert.throws(() => reset("?", 0).reserve(), /unreadable/);
    let g = reset(0);
    g.reserve();
    g.reserve();
    assert.throws(() => g.reserve(), /refusing/);
    rmSync(ledger); // The report alone keeps the count.
    assert.equal(g.used(), 2);
    console.log("counter: higher of both sources; refuses at 2, on unreadable count, after ledger loss");

    // A synthetic repository whose only task is `probe`; nothing here is a test of this repository.
    const repo = join(root, "fixture");
    const put = (path, value) => {
      mkdirSync(dirname(join(repo, path)), { recursive: true });
      writeFileSync(join(repo, path), typeof value === "string" ? value : JSON.stringify(value));
    };
    const names = ["a", "b"];
    put("package.json", { name: "fx", private: true, packageManager: PACKAGE_MANAGER, workspaces: ["packages/*"] });
    put("turbo.json", { envMode: "loose", tasks: { probe: { cache: true } } });
    put(".gitignore", ".turbo/\n");
    const lock = { name: "fx", lockfileVersion: 3, requires: true, packages: { "": { name: "fx", workspaces: ["packages/*"] } } };
    for (const name of names) {
      put(`packages/${name}/package.json`, { name, version: "0.0.0", scripts: { probe: "node probe.js" } });
      put(`packages/${name}/probe.js`, "process.exit(Number(process.env.PROBE_EXIT ?? 0));\n");
      lock.packages[`packages/${name}`] = { name, version: "0.0.0" };
      lock.packages[`node_modules/${name}`] = { resolved: `packages/${name}`, link: true };
    }
    put("package-lock.json", lock);
    sh("git", ["init", "-q", repo], { env });
    sh("git", ["-C", repo, "add", "-A"], { env });

    const probe = (counter, options = {}) => guardedRun({ bin, cwd: repo, env, task: "probe", counter, stdio: "ignore", ...options });
    const show = (label, result, used) => console.log(`${label}: ${JSON.stringify(result)} used=${used}`);

    g = reset(0);
    let r = probe(g, { env: { ...env, PROBE_EXIT: "1" } });
    show("failed run", r, g.used());
    assert.equal(g.used(), 1);
    r = probe(g);
    show("cold run, all executed", r, g.used());
    assert.deepEqual([r.reliable, r.executed, g.used()], [true, 2, 2]);
    assert.throws(() => probe(g), /refusing/);
    console.log("no slot, unfiltered run predicted all-hit: refused");
    r = probe(g, { filters: ["a"] });
    show("no slot, bounded by filter", r, g.used());
    assert.deepEqual([r.bounded, r.tasks, g.used()], [true, 1, 2]);
    g = reset(0);
    r = probe(g);
    show("all hits", r, g.used());
    assert.deepEqual([r.executed, g.used()], [0, 0]);
    put("packages/a/probe.js", "process.exit(0); // changed\n");
    r = probe(g);
    show("partial run", r, g.used());
    assert.deepEqual([r.executed, g.used()], [1, 0]);

    // Interrupted: a binary that answers the preflight and is killed on the real run.
    const fake = join(root, "fake-turbo");
    writeFileSync(fake, `#!/bin/sh\ncase "$*" in *--dry=json*) echo '{"tasks":[{"taskId":"a#probe","command":"x"}]}';; *) kill -9 $$;; esac\n`);
    chmodSync(fake, 0o755);
    r = probe(g, { bin: fake });
    show("killed run", r, g.used());
    assert.deepEqual([r.signal, g.used()], ["SIGKILL", 1]);
    console.log("guard-test passed");
  });
}

function verifyConfig() {
  withClone(({ clone, env, bin, configPath, git }) => {
    const tracked = readFileSync(join(clone, "turbo.json"), "utf8");
    for (const [label, tasks] of [
      ["tracked turbo.json", dry({ bin, cwd: clone, env })],
      ["--root-turbo-json", dry({ bin, cwd: clone, env, configPath })],
      ["TURBO_ROOT_TURBO_JSON", dry({ bin, cwd: clone, env: { ...env, TURBO_ROOT_TURBO_JSON: configPath } })],
    ]) {
      console.log(`${label}: ${tasks.map((t) => `${t.package}=${t.hash} cache=${t.resolvedTaskDefinition.cache} deps=${t.dependencies.length}`).join(", ")}`);
    }
    const typecheck = dry({ bin, cwd: clone, env, configPath, task: "typecheck" });
    console.log(`typecheck cache values: ${[...new Set(typecheck.map((t) => t.resolvedTaskDefinition.cache))]}`);
    assert.equal(readFileSync(join(clone, "turbo.json"), "utf8"), tracked);
    assert.equal(git("status", "--porcelain"), "");
    console.log("tracked turbo.json unchanged, clone status clean");
  });
}

// ---- Historical hash replay: dry runs only. ----

function replayList(context, wt, entries) {
  const { env, bin, configPath } = context;
  const git = (...args) => sh("git", ["-C", wt, ...args], { env }).stdout;
  const seen = new Set();
  return entries.map((entry) => {
    git("checkout", "-q", "-f", "--detach", entry.sha);
    const manifest = join(wt, "package.json");
    const original = readFileSync(manifest, "utf8");
    const parsed = JSON.parse(original);
    if (!parsed.packageManager) writeFileSync(manifest, JSON.stringify({ ...parsed, packageManager: PACKAGE_MANAGER }, null, 2) + "\n");
    let tasks;
    let failure;
    try {
      tasks = dry({ bin, cwd: wt, env, configPath });
    } catch (error) {
      failure = error.message.split("\n").slice(1).join(" ").slice(0, 200);
    } finally {
      writeFileSync(manifest, original);
    }
    assert.equal(git("status", "--porcelain"), "");
    const results = {};
    for (const t of tasks ?? []) {
      const key = `${t.package} ${t.hash}`;
      results[t.package] = { hit: seen.has(key), hash: t.hash, edges: t.dependencies };
    }
    for (const [name, r] of Object.entries(results)) seen.add(`${name} ${r.hash}`);
    return { ...entry, results, failure };
  });
}

function changes(git, from, to) {
  return git("diff", "--no-renames", "--name-only", from, to).split("\n").filter(Boolean);
}
const relevant = (paths) => paths.some((p) => !p.startsWith("docs/roadmap/"));
const touches = (paths) => paths.some((p) => p.startsWith("packages/"));
const rate = (hit, all) => (all ? `${hit}/${all} (${((100 * hit) / all).toFixed(1)}%)` : "0/0");

function summarize(rows, names) {
  const out = ["| package | hits / dry results | missing |", "|---|---|---|"];
  let hits = 0;
  let known = 0;
  let misses = 0;
  let missing = 0;
  for (const name of names) {
    const have = rows.filter((r) => r.results[name]);
    const hit = have.filter((r) => r.results[name].hit).length;
    out.push(`| ${name} | ${rate(hit, have.length)} | ${rows.length - have.length} |`);
    hits += hit;
    known += have.length;
    misses += have.length - hit;
    missing += rows.length - have.length;
  }
  assert.equal(hits + misses + missing, rows.length * names.length);
  const sf = rows.filter((r) => r.results["@sf/sf"]?.hit).length;
  const side = (list) => {
    const all = list.flatMap((r) => Object.values(r.results));
    const sfs = list.flatMap((r) => r.results["@sf/sf"] ?? []);
    return `${list.length} entries; all packages ${rate(all.filter((v) => v.hit).length, all.length)}; @sf/sf ${rate(sfs.filter((v) => v.hit).length, sfs.length)}`;
  };
  out.push(
    "",
    `- All packages (computed): ${rate(hits, known)}; ${hits} hits + ${misses} misses + ${missing} missing = ${rows.length} × ${names.length}.`,
    `- @sf/sf share of all hits (computed): ${rate(sf, hits)}.`,
    `- Package-touching (computed): ${side(rows.filter((r) => touches(r.paths)))}.`,
    `- Other (computed): ${side(rows.filter((r) => !touches(r.paths)))}.`,
    `- Dry failures: ${rows.filter((r) => r.failure).map((r) => `${r.sha.slice(0, 7)} ${r.failure}`).join("; ") || "none"}.`,
  );
  return out;
}

// Paths grouped by directory, to keep a row short.
function compact(paths) {
  const groups = new Map();
  for (const path of paths) {
    const dir = dirname(path);
    groups.set(dir, [...(groups.get(dir) ?? []), path.slice(dir === "." ? 0 : dir.length + 1)]);
  }
  return [...groups].map(([dir, files]) => `${dir === "." ? "" : `${dir}/`}${files.length > 1 ? `{${files.join(",")}}` : files[0]}`).join(" ");
}

function evidence(rows, names, extra) {
  const cell = (r) => names.map((n) => (r.results[n] ? (r.results[n].hit ? "H" : "m") : "-")).join("");
  return [
    `| commit | committed (UTC) | ${extra ? "class | " : ""}${names.map((n) => n.slice(4)).join(" ")} | changed paths |`,
    `|---|---|${extra ? "---|" : ""}---|---|`,
    ...rows.map((r) =>
      `| ${r.sha.slice(0, 7)} | ${new Date(r.time * 1000).toISOString().slice(5, 19)} | ${extra ? `${r.kind} | ` : ""}\`${cell(r)}\` | ${
        Object.values(r.results).some((v) => v.hit) ? compact(r.paths) : `${r.paths.length} paths${touches(r.paths) ? ", packages" : ""}`} |`),
  ];
}

function replay(write) {
  const section = withClone((context) => {
    const { root, clone, env, git } = context;
    const wt = join(root, "replay");
    git("worktree", "add", "-q", "--detach", wt, PIN);

    const walked = git("log", "--first-parent", "--format=%H %ct", PIN).trim().split("\n").map((line) => line.split(" "));
    const recent = walked.map(([sha, time]) => ({ sha, time: Number(time) })).filter((c) => c.time >= SINCE).reverse();
    const landings = recent.map((c) => ({ ...c, paths: changes(git, `${c.sha}^1`, c.sha) })).filter((c) => relevant(c.paths));

    // The reflog is the source repository's, read only.
    const log = sh("git", ["-C", source, "reflog", "show", "--date=unix", "--format=%H%x09%gd%x09%gs", "main"]).stdout;
    const reflog = log.trim().split("\n").map((line) => line.split("\t")).reverse();
    const ancestor = (sha) => sh("git", ["-C", clone, "merge-base", "--is-ancestor", sha, PIN], { env, ok: false }).status === 0;
    const tips = [];
    let read = 0;
    let previous;
    for (const [sha, selector, subject] of reflog) {
      // Stop at the pin, so that later movement of main changes nothing.
      if (!ancestor(sha)) {
        continue;
      }
      read++;
      const time = Number(git("log", "-1", "--format=%ct", sha));
      // An old first entry may be a root commit, so only eligible times are diffed.
      const paths = time >= SINCE ? changes(git, previous ?? `${sha}^1`, sha) : [];
      previous = sha;
      const kind = subject.startsWith("wt step push") ? "factory" : subject.startsWith("commit") ? "direct" : "other";
      if (relevant(paths)) tips.push({ sha, time, paths, kind, seenAt: Number(selector.match(/\{(\d+)\}/)[1]) });
      if (sha === PIN) break;
    }

    const rows = replayList(context, wt, landings);
    const tipRows = replayList(context, wt, tips);
    const names = [...new Set([...rows, ...tipRows].flatMap((r) => Object.keys(r.results)))].sort();
    const edges = [...new Set([...rows, ...tipRows].flatMap((r) => Object.values(r.results).flatMap((v) => v.edges)))];
    const manifests = readdirSync(join(clone, "packages")).sort().map((dir) => {
      const m = JSON.parse(readFileSync(join(clone, "packages", dir, "package.json"), "utf8"));
      return `${m.name} → ${Object.keys(m.dependencies ?? {}).filter((d) => d.startsWith("@sf/")).join(", ") || "none"}`;
    });
    git("worktree", "remove", "--force", wt);
    assert.equal(git("worktree", "list").trim().split("\n").length, 1);

    const kinds = ["factory", "direct", "other"];
    return [
      "## First-parent landings",
      "",
      `Pin \`${PIN}\`. ${walked.length} first-parent commits walked, ${recent.length} with UTC committer time >= 2026-12-26T00:00:00Z, ${recent.length - landings.length} dropped (no path outside docs/roadmap/), ${landings.length} replayed, oldest first. First ${landings[0].sha.slice(0, 7)}, last ${landings.at(-1).sha.slice(0, 7)}.`,
      "",
      ...summarize(rows, names),
      "",
      `- Task edges in all dry results (measured): ${edges.length ? edges.join(", ") : "none"}.`,
      `- Manifest dependencies at the pin, which are not task edges here: ${manifests.join("; ")}.`,
      "",
      "Cells, in column order: `H` computed hit, `m` computed miss, `-` missing. Paths are listed for entries with a hit.",
      "",
      ...evidence(rows, names),
      "",
      "## Main reflog tips",
      "",
      `${read} local reflog entries read up to the pin (entries not reachable from it, or after it, left out), ${tips.length} eligible, seeded only from each other. The reflog is local and may be incomplete or pruned. Changed paths are against the previous reflog tip. \`factory\` is a \`wt step push\` entry, \`direct\` a \`commit\` entry, \`other\` anything else.`,
      "",
      ...summarize(tipRows, names),
      "",
      "| class | entries | all packages | @sf/sf |",
      "|---|---|---|---|",
      ...kinds.map((kind) => {
        const list = tipRows.filter((r) => r.kind === kind);
        const all = list.flatMap((r) => Object.values(r.results));
        const sf = list.flatMap((r) => r.results["@sf/sf"] ?? []);
        return `| ${kind} | ${list.length} | ${rate(all.filter((v) => v.hit).length, all.length)} | ${rate(sf.filter((v) => v.hit).length, sf.length)} |`;
      }),
      "",
      ...evidence(tipRows, names, true),
    ].join("\n");
  });
  if (!write) return console.log(section);
  const report = readFileSync(REPORT, "utf8");
  const marked = /(<!-- replay:start -->\n)[\s\S]*?(<!-- replay:end -->)/;
  assert(marked.test(report), "no replay markers in REPORT.md");
  writeFileSync(REPORT, report.replace(marked, (_, start, end) => `${start}${section}\n${end}`));
}

assert.equal(process.versions.node.split(".")[0], "24", "run with Node 24 (24.20.0 preferred)");
console.error(`node ${process.version}`);
const [phase, ...rest] = process.argv.slice(2);
if (phase === "verify-config") verifyConfig();
else if (phase === "guard-test") guardTest();
else if (phase === "replay") replay(rest.includes("--write"));
else throw new Error("usage: run.mjs <verify-config | guard-test | replay [--write]>");
