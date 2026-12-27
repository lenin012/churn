// Spike: Turborepo's local cache across worktrees. Node 24. See REPORT.md.
//   node spikes/turbo-local-cache/run.mjs <verify-config | guard-test | replay [--write] | estimate [--write] | sound [--write] | totals>
//   node spikes/turbo-local-cache/run.mjs time --out <dir> [--preflight-only]   # a cold run takes a full-suite slot
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  appendFileSync, chmodSync, closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync,
  renameSync, rmdirSync, rmSync, writeFileSync,
} from "node:fs";
import { availableParallelism, loadavg, tmpdir } from "node:os";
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
    Object.entries(process.env).filter(([key]) => !/^(SF_|HC_|TURBO_|npm_|GIT_|XDG_|WORKTRUNK_|CLAUDE|ANTHROPIC_|NODE_OPTIONS$|NODE_TEST_CONTEXT$)/i.test(key)),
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
function guardedRun({ bin, cwd, env, configPath, task = "test", filters = [], extra = [], counter = guard(), stdio = "inherit", launch }) {
  // `launch` replaces the Turbo command line, so it must run the same task unfiltered.
  assert(!launch || !filters.length, "guard: a launch command takes no filter");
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
  const [command, args] = launch ?? [
    bin,
    ["--skip-infer", "run", task, "--summarize", "--continue=always", "--concurrency=1",
      ...(configPath ? [`--root-turbo-json=${configPath}`] : []), ...filters.map((f) => `--filter=${f}`), ...extra],
  ];
  const run = spawnSync(command, args, { cwd, env, stdio });
  const added = existsSync(runs) ? readdirSync(runs).filter((name) => !before.has(name)) : [];
  const tasks = added.length === 1 ? JSON.parse(readFileSync(join(runs, added[0]), "utf8")).tasks : [];
  const executed = tasks.filter((t) => t.cache?.status !== "HIT").length;
  const reliable =
    !run.signal && run.status === 0 && !run.error &&
    tasks.length === scope.length && tasks.every((t) => t.execution?.exitCode === 0 || t.cache?.status === "HIT");
  if (!bounded && reliable && executed < all.length) counter.release();
  return {
    status: run.status, signal: run.signal, bounded, reliable, executed, tasks: tasks.length, all: all.length,
    ...(launch && { file: added.length === 1 ? join(runs, added[0]) : undefined }),
  };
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

// ---- Timings: one cold prime and two replays, through the root npm scripts. ----

const PACKAGES = ["agents", "contracts", "definition", "hc", "journal", "sf", "wt"].map((n) => `@sf/${n}`);
const COMMENT = "// spike: one comment, never committed\n";
const PREFLIGHT = [
  ["definition", ["test/load.test.ts"]],
  ["agents", ["test/claude-code.test.ts"]],
  ["hc", ["test/**/*.test.ts"]],
  ["sf", ["test/root-test-runner.test.ts"]],
];

const seconds = (ms) => Math.round(ms) / 1000;
const load = () => loadavg().map((n) => n.toFixed(2)).join(" ");

// Runs a command with its output in a file, and measures it.
function measured(log, body) {
  const fd = openSync(log, "w");
  const loadBefore = load();
  const start = performance.now();
  try {
    const result = body(["ignore", fd, fd]);
    return { ...result, wall: seconds(performance.now() - start), loadBefore, loadAfter: load(), log };
  } finally {
    closeSync(fd);
  }
}

// The last `ℹ duration_ms` under each npm header of a log; for a cache hit these are replayed lines.
function durations(log) {
  const found = {};
  let name;
  for (const line of readFileSync(log, "utf8").split("\n")) {
    name = line.match(/^> (@sf\/[\w-]+)@\S+ test$/)?.[1] ?? name;
    const count = line.match(/^ℹ (tests|pass|fail|cancelled|skipped|duration_ms) (\d+(?:\.\d+)?)$/);
    if (name && count) (found[name] ??= {})[count[1]] = Number(count[2]);
  }
  return found;
}

function summaryTasks(file) {
  return JSON.parse(readFileSync(file, "utf8")).tasks.map((t) => ({
    package: t.package, hash: t.hash, cache: t.cache, exitCode: t.execution?.exitCode,
    elapsed: t.execution ? seconds(t.execution.endTime - t.execution.startTime) : undefined,
    cached: t.resolvedTaskDefinition?.cache,
  }));
}

// Processes with a command line, or an open file or socket, under one of these fresh directories are this run's own.
function stopStrays(dirs) {
  const own = new Set();
  const named = (text) => dirs.some((dir) => text.includes(`${dir}/`) || text.endsWith(dir));
  for (const line of sh("ps", ["-axww", "-o", "pid=,command="]).stdout.split("\n")) {
    if (named(line)) own.add(Number(line.trim().split(" ")[0]));
  }
  let pid;
  for (const line of sh("lsof", ["-nP", "-Fpn", "-u", String(process.getuid())], { ok: false }).stdout.split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    else if (line.startsWith("n") && named(line.slice(1))) own.add(pid);
  }
  own.delete(process.pid);
  const stopped = [];
  for (const id of own) {
    const command = sh("ps", ["-o", "command=", "-p", String(id)], { ok: false }).stdout.trim().slice(0, 120);
    if (!command) continue; // Already gone.
    try {
      process.kill(id, "SIGTERM");
      stopped.push({ pid: id, command });
    } catch {}
  }
  return stopped;
}

// Retries, because a server that was just stopped may still be writing.
const removeHome = (home) => rmSync(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });

// hc's socket path is HOME plus 66 bytes plus the session name, at most 103 bytes, so this HOME is short.
function shortHome() {
  const home = realpathSync(mkdtempSync("/tmp/sfh-"));
  process.once("exit", () => removeHome(home));
  return home;
}

function time(out, preflightOnly) {
  mkdirSync(out, { recursive: true });
  const data = { pin: PIN, node: process.version, cpus: availableParallelism(), started: new Date().toISOString() };
  const save = () => writeFileSync(join(out, "data.json"), JSON.stringify(data, null, 2));
  withClone(({ root, env: cloned, git, bin, configPath, clone }) => {
    const base = { ...cloned, HOME: shortHome(), HC_SESSION: "sf-tc" };
    writeFileSync(join(base.HOME, ".gitconfig"), "[init]\n\tdefaultBranch = main\n[user]\n\tname = sf spike\n\temail = spike@example.invalid\n");
    const env = { ...base, TURBO_ROOT_TURBO_JSON: configPath };
    const npm = join(dirname(process.execPath), "npm");
    try {
      const [A, B] = ["A", "B"].map((name) => {
        const wt = join(root, name);
        git("worktree", "add", "-q", "--detach", wt, PIN);
        sh(npm, ["ci", "--prefer-offline", "--no-audit", "--no-fund"], { cwd: wt, env: base });
        return wt;
      });
      const caches = () => Object.fromEntries([["clone", clone], ["A", A], ["B", B]].map(([name, dir]) => {
        const cache = join(dir, ".turbo/cache");
        return [name, existsSync(cache) ? readdirSync(cache).sort() : null];
      }));
      data.cacheBefore = caches();
      assert(Object.values(data.cacheBefore).every((v) => v === null), "a cache exists before the prime");

      data.preflight = PREFLIGHT.map(([name, files]) => {
        const result = measured(join(out, `preflight-${name}.log`), (stdio) => {
          const run = spawnSync(process.execPath, ["--import", "tsx", "--test", ...files],
            { cwd: join(A, "packages", name), env: base, stdio, timeout: 180_000 });
          return { status: run.status };
        });
        const text = readFileSync(result.log, "utf8");
        const count = (key) => Number(text.match(new RegExp(`^ℹ ${key} (\\d+)$`, "m"))?.[1]);
        console.log(`preflight ${name}: status=${result.status} tests=${count("tests")} fail=${count("fail")} skipped=${count("skipped")} wall=${result.wall}s`);
        return { name, files, ...result, tests: count("tests"), fail: count("fail"), skipped: count("skipped") };
      });
      save();
      assert(data.preflight.every((p) => p.status === 0), `preflight failed; see ${out}. No full-suite slot was taken.`);
      assert.equal(sh("git", ["-C", A, "status", "--porcelain"], { env }).stdout, "");
      if (preflightOnly) return;

      // Uncached typecheck, which also shows what a summary reports for a task that ran.
      const runs = join(A, ".turbo/runs");
      data.typecheck = measured(join(out, "typecheck.log"), (stdio) => ({
        status: spawnSync(npm, ["run", "typecheck"], { cwd: A, env: { ...env, TURBO_RUN_SUMMARY: "true" }, stdio }).status,
      }));
      data.typecheck.tasks = summaryTasks(join(runs, readdirSync(runs)[0]));
      save();
      console.log(`typecheck: status=${data.typecheck.status} wall=${data.typecheck.wall}s`);
      assert.equal(data.typecheck.status, 0, "typecheck failed");
      assert.equal(data.typecheck.tasks.length, PACKAGES.length);
      assert(data.typecheck.tasks.every((t) => t.exitCode === 0 && t.cache.status === "MISS" && t.cached === false),
        `unexpected summary statuses: ${JSON.stringify(data.typecheck.tasks)}`);
      data.cacheAfterTypecheck = caches();

      const dryOf = (cwd) => {
        const raw = JSON.parse(sh(bin, ["--skip-infer", "run", "test", "--dry=json"], { cwd, env }).stdout);
        return { global: raw.globalCacheInputs, tasks: raw.tasks.filter((t) => t.command !== "<NONEXISTENT>") };
      };
      const brief = (dry) => dry.tasks.map((t) => ({ package: t.package, hash: t.hash, status: t.cache.status, cached: t.resolvedTaskDefinition.cache }));

      // Replay's hashes for the pin and for the last landing it replayed, without an install.
      const replayTree = join(root, "replay");
      git("worktree", "add", "-q", "--detach", replayTree, PIN);
      data.replayHashes = Object.fromEntries([PIN, git("log", "-1", "--format=%H", "8d3c590").trim()].map((sha) => {
        sh("git", ["-C", replayTree, "checkout", "-q", "--detach", sha], { env });
        const tasks = dry({ bin, cwd: replayTree, env: base, configPath });
        return [sha.slice(0, 7), Object.fromEntries(tasks.map((t) => [t.package, t.hash]))];
      }));
      git("worktree", "remove", "--force", replayTree);

      const suite = (label, cwd) => {
        const step = { dry: brief(dryOf(cwd)) };
        console.log(`${label} dry: ${step.dry.map((t) => `${t.package}=${t.status}`).join(" ")}`);
        data[label] = step;
        save();
        try {
          Object.assign(step, measured(join(out, `${label}.log`), (stdio) =>
            guardedRun({ bin, cwd, env: { ...env, TURBO_RUN_SUMMARY: "true" }, stdio, launch: [npm, ["test"]] })));
        } catch (error) {
          step.refused = error.message;
          console.log(`${label}: ${error.message}`);
          save();
          return step;
        }
        step.tasks = step.file ? summaryTasks(step.file) : [];
        step.durations = durations(step.log);
        step.used = guard().used();
        step.header = readFileSync(step.log, "utf8").split("\n").filter((l) => /^\s*(•|Tasks:|Cached:|Time:|Failed:)/.test(l));
        save();
        console.log(`${label}: status=${step.status} wall=${step.wall}s used=${step.used} ${step.tasks.map((t) => `${t.package}=${t.cache.status}/${t.elapsed}s`).join(" ")}`);
        return step;
      };

      const prime = suite("prime", A);
      data.cacheAfterPrime = caches();
      save();
      if (prime.status !== 0) return console.log(`prime failed; evidence in ${out}`);

      const same = suite("same", B);
      data.cacheAfterSame = caches();
      if (same.dry.some((t) => t.status !== "HIT") || same.tasks?.some((t) => t.cache.status !== "HIT")) {
        const [a, b] = [dryOf(A), dryOf(B)];
        data.hashDiff = {
          global: JSON.stringify(a.global) === JSON.stringify(b.global) ? "equal" : { A: a.global, B: b.global },
          tasks: a.tasks.filter((t) => b.tasks.find((u) => u.taskId === t.taskId).hash !== t.hash).map((t) => t.taskId),
        };
      }

      const source = join(B, "packages/contracts/src/index.ts");
      appendFileSync(source, COMMENT);
      data.changed = sh("git", ["-C", B, "diff", "--stat"], { env }).stdout.trim();
      suite("change", B);
      data.cacheAfterChange = caches();
      save();
    } finally {
      data.strays = stopStrays([root, base.HOME]);
      save();
      removeHome(base.HOME);
      console.log(`cleanup: ${base.HOME} exists=${existsSync(base.HOME)}`);
      data.finished = new Date().toISOString();
      save();
      console.log(`stray processes stopped: ${JSON.stringify(data.strays)}`);
    }
  });
}

// ---- Estimate: measured cold package times applied to the stored replay cells. ----

const TIMES = /^<!-- times (\{.*\}) -->$/m;

function estimate(write) {
  const report = readFileSync(REPORT, "utf8");
  const stored = report.match(TIMES);
  assert(stored, "no measured times line in REPORT.md");
  const { packages, overhead } = JSON.parse(stored[1]);
  assert.deepEqual(Object.keys(packages).sort(), PACKAGES);
  const pinTime = Number(sh("git", ["-C", source, "log", "-1", "--format=%ct", PIN]).stdout.trim());
  const windowDays = (pinTime - SINCE) / 86400;
  const replayed = report.split("<!-- replay:start -->")[1].split("<!-- replay:end -->")[0];
  const parts = replayed.split("## Main reflog tips");
  const n = (x) => x.toFixed(1);
  const out = [
    "Computed from measured cold package times and computed replay hits. Nothing here is a measured saving.",
    "",
    `- Gross for a sample = Σ over its entries and packages of (hit ? the package's cold elapsed time : 0).`,
    `- Full window: 2026-12-26T00:00:00Z to the pin's committer time ${new Date(pinTime * 1000).toISOString()} = ${windowDays.toFixed(3)} days.`,
    `- Span: the sample's earliest to latest committer time.`,
    `- Qualified net = gross − entries × ${overhead} s, the measured wall time of the all-hit replay run.`,
  ];
  for (const [title, text] of [["First-parent landings", parts[0]], ["Main reflog tips", parts[1]]]) {
    const rows = [...text.matchAll(/^\| [0-9a-f]{7} \| (\d\d-\d\dT[\d:]{8}) \| (?:\w+ \| )?`([Hm-]{7})` \|/gm)].map((m) => ({
      time: Date.parse(`2026-${m[1]}Z`) / 1000, cells: m[2],
    }));
    assert(rows.length > 0);
    const gross = (list) => list.reduce((sum, r) => sum + PACKAGES.reduce((s, name, i) => s + (r.cells[i] === "H" ? packages[name] : 0), 0), 0);
    const total = gross(rows);
    const times = rows.map((r) => r.time);
    const spanDays = (Math.max(...times) - Math.min(...times)) / 86400;
    const net = total - rows.length * overhead;
    out.push("", `### ${title}`, "", "| package | hits | cold s | gross s |", "|---|---|---|---|");
    PACKAGES.forEach((name, i) => {
      const hits = rows.filter((r) => r.cells[i] === "H").length;
      out.push(`| ${name} | ${hits} | ${packages[name]} | ${n(hits * packages[name])} |`);
    });
    out.push(
      "",
      `- Entries: ${rows.length}. Gross: ${n(total)} s = ${n(total / 3600)} h; ${n(total / rows.length)} s per entry.`,
      `- Full window: ${n(total / 3600 / windowDays)} h/day, ${n(rows.length / windowDays)} entries/day.`,
      `- Span (${spanDays.toFixed(3)} days): ${n(total / 3600 / spanDays)} h/day, ${n(rows.length / spanDays)} entries/day.`,
      `- Qualified net: ${n(net)} s = ${n(net / 3600)} h; ${n(net / rows.length)} s per entry; ${n(net / 3600 / windowDays)} h/day over the full window, ${n(net / 3600 / spanDays)} over the span.`,
      "",
      "| UTC day | entries | gross s | gross h | qualified net h |",
      "|---|---|---|---|---|",
    );
    const days = [...new Set(times.map((t) => new Date(t * 1000).toISOString().slice(0, 10)))].sort();
    for (const day of days) {
      const list = rows.filter((r) => new Date(r.time * 1000).toISOString().startsWith(day));
      const sum = gross(list);
      out.push(`| ${day} | ${list.length} | ${n(sum)} | ${n(sum / 3600)} | ${n((sum - list.length * overhead) / 3600)} |`);
    }
  }
  if (!write) return console.log(out.join("\n"));
  const marked = /(<!-- estimate:start -->\n)[\s\S]*?(<!-- estimate:end -->)/;
  assert(marked.test(report), "no estimate markers in REPORT.md");
  writeFileSync(REPORT, report.replace(marked, (_, start, end) => `${start}${out.join("\n")}\n${end}`));
}

// ---- Totals: the recommendation's figures, recomputed from what REPORT.md stores. Runs no task. ----

function totals() {
  const report = readFileSync(REPORT, "utf8");
  const { packages, overhead } = JSON.parse(report.match(TIMES)[1]);
  const typecheck = Number(report.match(/`npm run typecheck`: exit 0, \*\*([\d.]+) s\*\*/)[1]);
  const pinTime = Number(sh("git", ["-C", source, "log", "-1", "--format=%ct", PIN]).stdout.trim());
  const days = (pinTime - SINCE) / 86400;
  const [landings, tips] = report.split("<!-- replay:start -->")[1].split("<!-- replay:end -->")[0].split("## Main reflog tips");
  const rows = (text) => [...text.matchAll(/^\| [0-9a-f]{7} \| \d\d-\d\dT[\d:]{8} \| (?:(\w+) \| )?`([Hm-]{7})` \|/gm)]
    .map((m) => ({ kind: m[1], cells: m[2] }));
  const sfAt = PACKAGES.indexOf("@sf/sf");
  for (const [title, list] of [
    ["first-parent landings", rows(landings)],
    ["all reflog tips", rows(tips)],
    ["factory reflog tips", rows(tips).filter((r) => r.kind === "factory")],
  ]) {
    const gross = list.reduce((sum, r) => sum + PACKAGES.reduce((s, name, i) => s + (r.cells[i] === "H" ? packages[name] : 0), 0), 0);
    const hits = list.filter((r) => r.cells[sfAt] === "H").length;
    console.log(`${title}: entries=${list.length} sf hits=${hits} sf reruns=${list.length - hits} (${(100 * (1 - hits / list.length)).toFixed(1)}%) ` +
      `gross=${gross.toFixed(1)} s gross/day=${(gross / days).toFixed(0)} s net/day=${((gross - list.length * overhead) / days).toFixed(0)} s`);
  }
  console.log(`window days=${days.toFixed(3)}`);
  console.log(`measured root typecheck=${typecheck} s: with R runs/day the saving is at most ${typecheck} x R s/day`);
  console.log("chosen recommendation (caching off): saving = 0 s/day");
}

// ---- Soundness: what the hashes miss. Dry runs, plus single test files run directly. ----

const ALL_OUTSIDE = ["tsconfig.base.json", ".factory/**", "AGENTS.md", "docs/adr/README.md", ".config/wt.toml", "CLAUDE.md"];
const JOURNAL = ["package.json", "tsconfig.json", "src/**", "test/brief.test.ts", "test/state.ts"].map((p) => `packages/journal/${p}`);
const INPUTS = {
  "@sf/definition": ALL_OUTSIDE,
  "@sf/agents": [...ALL_OUTSIDE, ...JOURNAL],
  "@sf/sf": [...ALL_OUTSIDE, "skills/sf-driver/**", "docs/ONBOARDING.md", "docs/roadmap/roadmap.json",
    "package.json", "package-lock.json", "turbo.json", ".gitignore", ".nvmrc"],
};

// Preload for the trace: records each path under $TRACE_ROOT that a process opens, lists, stats or imports.
const TRACE = `import fs from "node:fs";
import { registerHooks, syncBuiltinESMExports } from "node:module";
import { fileURLToPath } from "node:url";
const root = process.env.TRACE_ROOT;
const log = fs.appendFileSync;
const seen = new Set();
const record = (value) => {
  const path = value instanceof URL || String(value).startsWith("file:") ? fileURLToPath(value) : String(value);
  if (path.startsWith(root) && !seen.has(path)) seen.add(path), log(process.env.TRACE_OUT, path.slice(root.length) + "\\n");
};
const wrap = (object, name) => {
  const real = object[name];
  object[name] = function (path, ...rest) {
    if (typeof path === "string" || path instanceof URL) record(path);
    return real.call(this, path, ...rest);
  };
  Object.assign(object[name], real); // realpathSync.native, among others.
};
for (const n of ["readFileSync", "readdirSync", "statSync", "lstatSync", "existsSync", "openSync", "realpathSync", "cpSync", "copyFileSync"]) wrap(fs, n);
for (const n of ["readFile", "readdir", "stat", "lstat", "open", "cp"]) wrap(fs.promises, n);
syncBuiltinESMExports();
registerHooks({ load: (url, context, next) => (url.startsWith("file:") && record(url), next(url, context)) });
`;

const TRACED = [
  "dashboard-cli", "dashboard-data", "dashboard-http", "dashboard-read", "dashboard-terminals-view",
  "merge-candidate-checks", "onboard", "onboard-preflight", "onboard-starter", "timing",
];

function sound(write) {
  const out = [];
  const say = (...lines) => {
    out.push(...lines);
    console.log(lines.join("\n"));
  };
  const temps = () => ["/tmp", tmpdir()].flatMap((dir) => readdirSync(dir).filter((n) => /^sf/.test(n)).map((n) => join(dir, n)));
  const before = new Set(temps());
  const sourceStatus = () => sh("git", ["-C", source, "status", "--porcelain", "--", ".", ":!spikes/turbo-local-cache"]).stdout;
  assert.equal(sourceStatus(), "", "the worktree has changes outside the spike");

  withClone(({ root, clone, env: cloned, git, bin, configPath }) => {
    // Tests leave sandboxes in TMPDIR; this one is removed with them. Short, like HOME, for socket paths.
    const temp = shortHome();
    const base = { ...cloned, HOME: shortHome(), HC_SESSION: "sf-tc", TMPDIR: temp };
    writeFileSync(join(base.HOME, ".gitconfig"), "[init]\n\tdefaultBranch = main\n[user]\n\tname = sf spike\n\temail = spike@example.invalid\n");
    try {
      const variant = (name, value) => {
        const path = join(root, `turbo.${name}.json`);
        writeFileSync(path, JSON.stringify(value, null, 2));
        return path;
      };
      const configs = {
        baseline: configPath,
        inputs: variant("inputs", {
          ...config,
          tasks: {
            ...config.tasks,
            test: { cache: true, inputs: ["$TURBO_DEFAULT$", "$TURBO_ROOT$/tsconfig.base.json"] },
            ...Object.fromEntries(Object.entries(INPUTS).map(([name, paths]) =>
              [`${name}#test`, { cache: true, inputs: ["$TURBO_DEFAULT$", ...paths.map((p) => `$TURBO_ROOT$/${p}`)] }])),
          },
        }),
        global: variant("global", { ...config, globalDependencies: [...new Set(Object.values(INPUTS).flat())] }),
        env: variant("env", { ...config, tasks: { ...config.tasks, test: { cache: true, env: ["HC_SESSION"] } } }),
        typecheck: variant("typecheck", { ...config, tasks: { ...config.tasks, typecheck: { cache: true } } }),
      };
      const hashes = (name, { task = "test", env = base } = {}) =>
        Object.fromEntries(dry({ bin, cwd: clone, env, configPath: configs[name], task }).map((t) => [t.package, t.hash]));
      const names = Object.keys(hashes("baseline")).sort();
      assert.deepEqual(names, PACKAGES);
      const changed = (a, b) => names.filter((n) => a[n] !== b[n]).map((n) => n.slice(4)).join(" ") || "none";
      const clean = () => assert.equal(git("status", "--porcelain"), "");

      const run = (pkg, file, extra = {}) => {
        const result = spawnSync(process.execPath, ["--import", "tsx", "--test", `test/${file}`],
          { cwd: join(clone, "packages", pkg), env: { ...base, ...extra }, encoding: "utf8", timeout: 600_000, maxBuffer: 1 << 28 });
        const count = (key) => Number(result.stdout.match(new RegExp(`^ℹ ${key} (\\d+)$`, "m"))?.[1]);
        const failed = [...new Set([...result.stdout.matchAll(/^\s*✖ (.+?) \(\d/gm)].map((m) => m[1]))];
        const error = result.stdout.split("\n").find((l) => /^\s*(\w*Error\b|error:)/.test(l))?.trim().slice(0, 160);
        return { status: result.status, tests: count("tests"), fail: count("fail"), skipped: count("skipped"), failed, error };
      };
      const ran = (r) => `exit ${r.status}, tests ${r.tests}, fail ${r.fail}, skipped ${r.skipped}${r.failed.length ? `; failing: ${r.failed.join("; ")}` : ""}`;

      const replace = (path, from, to) => () => {
        const file = join(clone, path);
        const text = readFileSync(file, "utf8");
        assert(text.includes(from), `${path} lacks ${from}`);
        writeFileSync(file, text.replace(from, to));
      };
      const trials = [
        { title: "`.factory/workers/implementer/worker.md`: `without running any test` → `without running tests`",
          mutate: replace(".factory/workers/implementer/worker.md", "without running any test", "without running tests"),
          reader: ["agents", "claude-code.test.ts"] },
        { title: "`skills/sf-driver/SKILL.md`: heartbeat default `1800` → `1801`",
          mutate: replace("skills/sf-driver/SKILL.md", "| SF_DRIVER_HEARTBEAT_SECONDS | 1800 |", "| SF_DRIVER_HEARTBEAT_SECONDS | 1801 |"),
          reader: ["sf", "driver-skill.test.ts"] },
        { title: "`docs/adr/README.md`: one comment line appended",
          mutate: () => appendFileSync(join(clone, "docs/adr/README.md"), "<!-- spike -->\n"),
          reader: ["definition", "load.test.ts"] },
        { title: "`docs/adr/README.md`: file removed",
          mutate: () => rmSync(join(clone, "docs/adr/README.md")),
          reader: ["definition", "load.test.ts"] },
      ];

      const start = Object.fromEntries(["baseline", "inputs", "global"].map((c) => [c, hashes(c)]));
      say("## Step 3: soundness", "",
        `Pin \`${PIN}\`, one temporary clone, Node ${process.version}, Turborepo ${TURBO}. Hashes are **measured** dry-run hashes; test results are **measured** direct runs of one file (\`node --import tsx --test\`). No \`turbo run\` executed a task.`, "",
        "### Configurations", "",
        "- `baseline`: the external file of step 1.",
        `- \`inputs\`: baseline plus \`tsconfig.base.json\` as an input of every \`test\` task, and package tasks whose \`inputs\` are \`$TURBO_DEFAULT$\` and \`$TURBO_ROOT$/<path>\`: ${Object.entries(INPUTS).map(([n, p]) => `\`${n}#test\`: ${p.map((x) => `\`${x}\``).join(", ")}`).join("; ")}.`,
        "- `global`: baseline plus `globalDependencies` with the union of those paths.", "",
        "### Three outside files");
      for (const trial of trials) {
        const [pkg, file] = trial.reader;
        const green = run(pkg, file);
        clean();
        trial.mutate();
        const after = Object.fromEntries(Object.keys(start).map((c) => [c, hashes(c)]));
        const red = run(pkg, file);
        git("checkout", "-q", "--", ".");
        clean();
        const restored = Object.fromEntries(Object.keys(start).map((c) => [c, hashes(c)]));
        assert.deepEqual(restored, start, "restoration did not return the hashes");
        say("", `#### ${trial.title}`, "",
          "| package | baseline before | baseline after | inputs before | inputs after |", "|---|---|---|---|---|",
          ...names.map((n) => `| ${n} | ${start.baseline[n]} | ${after.baseline[n]} | ${start.inputs[n]} | ${after.inputs[n]} |`), "",
          `- Changed hashes: baseline: ${changed(start.baseline, after.baseline)}; inputs: ${changed(start.inputs, after.inputs)}; global: ${changed(start.global, after.global)}.`,
          "- After restoring the file, all hashes of all three configurations equal the ones before.",
          `- \`packages/${pkg}/test/${file}\` before: ${ran(green)}.`,
          `- The same file after: ${ran(red)}.`);
      }

      say("", "### State that is no file: the default branch", "");
      const loadBefore = run("definition", "load.test.ts");
      git("branch", "other");
      git("config", "worktrunk.default-branch", "other");
      const moved = hashes("inputs");
      const movedBase = hashes("baseline");
      const loadAfter = run("definition", "load.test.ts");
      git("config", "--unset", "worktrunk.default-branch");
      git("branch", "-q", "-D", "other");
      clean();
      say("In the clone, `git branch other` and `git config worktrunk.default-branch other`.", "",
        `- Changed hashes: baseline: ${changed(start.baseline, movedBase)}; inputs: ${changed(start.inputs, moved)}.`,
        `- \`packages/definition/test/load.test.ts\` before: ${ran(loadBefore)}.`,
        `- After: ${ran(loadAfter)}.`);

      // HC_SESSION: two synthetic values, loose mode.
      const values = ["sf-spike-a", "sf-spike-b"];
      const under = (name) => values.map((HC_SESSION) => hashes(name, { env: { ...base, HC_SESSION } }));
      const [loose, declared] = [under("baseline"), under("env")];
      const probe = join(root, "probe.ts");
      writeFileSync(probe, `import { createHcDriver } from ${JSON.stringify(join(clone, "packages/hc/src/index.ts"))};
const hc = createHcDriver({ command: [process.execPath, ${JSON.stringify(join(clone, "packages/hc/test/fake-hc.mjs"))}, process.argv[2]] });
await hc.list({});
await hc.close();
`);
      const seen = values.map((HC_SESSION, i) => {
        const dir = join(root, `hc-${i}`);
        mkdirSync(dir);
        sh(process.execPath, [probe, dir], { env: { ...base, HC_SESSION } });
        return JSON.parse(readFileSync(join(dir, "starts.jsonl"), "utf8").trim()).HC_SESSION;
      });
      assert.deepEqual(seen, values);
      say("", "### HC_SESSION in loose mode", "",
        `Reader: \`createHcDriver\` of \`packages/hc/src/index.ts\` with no \`env\` option, its command replaced by the repository's \`fake-hc.mjs\`. The child recorded ${seen.map((v) => `\`${v}\``).join(" then ")} (measured). The real \`hc\` was not run.`, "",
        "| package | undeclared, a | undeclared, b | `env: [\"HC_SESSION\"]`, a | declared, b |", "|---|---|---|---|---|",
        ...names.map((n) => `| ${n} | ${loose[0][n]} | ${loose[1][n]} | ${declared[0][n]} | ${declared[1][n]} |`), "",
        `- Changed between a and b: undeclared: ${changed(...loose)}; declared: ${changed(...declared)}.`);

      // Typecheck hashes across a change of contracts.
      const index = "packages/contracts/src/index.ts";
      const types = () => hashes("typecheck", { task: "typecheck" });
      const tsc = (...args) => spawnSync(join(clone, "node_modules/.bin/tsc"), args, { cwd: join(clone, "packages/sf"), env: base, encoding: "utf8", maxBuffer: 1 << 28 });
      const typed = types();
      appendFileSync(join(clone, index), COMMENT);
      const commented = types();
      git("checkout", "-q", "--", ".");
      const listing = tsc("--listFilesOnly");
      assert.equal(listing.status, 0, listing.stdout + listing.stderr);
      const read = listing.stdout.split("\n").filter((l) => l.includes("packages/contracts/")).map((l) => l.slice(l.indexOf("packages/")));
      const okBefore = tsc();
      replace(index, 'export * from "./wt.ts";\n', "")();
      const broken = types();
      const okAfter = tsc();
      git("checkout", "-q", "--", ".");
      clean();
      assert.deepEqual(types(), typed);
      say("", "### Typecheck hashes across `contracts`", "",
        "Configuration `typecheck`: baseline with `typecheck` cached, no task edges.", "",
        `| package | before | comment added to \`${index}\` | \`export * from "./wt.ts"\` removed |`, "|---|---|---|---|",
        ...names.map((n) => `| ${n} | ${typed[n]} | ${commented[n]} | ${broken[n]} |`), "",
        `- Changed by the comment: ${changed(typed, commented)}. Unchanged consumers: ${names.filter((n) => n !== "@sf/contracts" && typed[n] === commented[n]).join(", ")}.`,
        `- \`tsc --listFilesOnly\` in \`packages/sf\` (measured) lists: ${read.map((p) => `\`${p}\``).join(", ")}.`,
        `- \`tsc\` in \`packages/sf\`: exit ${okBefore.status} before, exit ${okAfter.status} with the export removed, ${(okAfter.stdout.match(/error TS\d+/g) ?? []).length} errors, first: \`${okAfter.stdout.split("\n")[0]}\`. The \`@sf/sf\` hash is ${typed["@sf/sf"] === broken["@sf/sf"] ? "the same in both" : "different"}.`,
        "- After restoring, the typecheck hashes equal the ones before.");

      // Root and docs files that the newer tests read.
      say("", "### Newer outside reads", "", "One change at a time, restored after each; which test hashes changed (measured):", "",
        "| file | change | baseline | inputs |", "|---|---|---|---|");
      const json = (path, edit) => () => {
        const value = JSON.parse(readFileSync(join(clone, path), "utf8"));
        edit(value);
        writeFileSync(join(clone, path), JSON.stringify(value, null, 2) + "\n");
      };
      const line = (path) => () => appendFileSync(join(clone, path), "\n");
      for (const [path, what, mutate] of [
        ["tsconfig.base.json", "newline appended", line("tsconfig.base.json")],
        ["package.json", "`description` added", json("package.json", (v) => (v.description = "spike"))],
        ["package-lock.json", "`license` of `node_modules/tsx` changed", json("package-lock.json", (v) => (v.packages["node_modules/tsx"].license = "spike"))],
        ["turbo.json", "newline appended", line("turbo.json")],
        [".gitignore", "newline appended", line(".gitignore")],
        [".nvmrc", "newline appended", line(".nvmrc")],
        ["docs/ONBOARDING.md", "newline appended", line("docs/ONBOARDING.md")],
        ["docs/roadmap/roadmap.json", "newline appended", line("docs/roadmap/roadmap.json")],
      ]) {
        mutate();
        const [b, i] = [hashes("baseline"), hashes("inputs")];
        git("checkout", "-q", "--", ".");
        clean();
        say(`| \`${path}\` | ${what} | ${changed(start.baseline, b)} | ${changed(start.inputs, i)} |`);
      }

      const trace = join(root, "trace.mjs");
      writeFileSync(trace, TRACE);
      say("", "Runtime trace of the newer `sf` test files, each run alone with a preload. Paths read in the clone outside `packages/` and `node_modules/`:", "",
        "| test file | without preload | with preload | outside paths |", "|---|---|---|---|");
      const short = (r) => `exit ${r.status}, ${r.tests} tests, ${r.fail} fail, ${r.skipped} skipped`;
      for (const name of TRACED) {
        const log = join(root, `trace-${name}.txt`);
        writeFileSync(log, "");
        const plain = run("sf", `${name}.test.ts`);
        if (plain.status !== 0) console.error(`${name}: ${plain.error}`);
        const result = run("sf", `${name}.test.ts`, { NODE_OPTIONS: `--import=${trace}`, TRACE_ROOT: `${clone}/`, TRACE_OUT: log });
        const paths = [...new Set(readFileSync(log, "utf8").split("\n"))]
          .filter((p) => p && !p.startsWith("packages") && !p.split("/").includes("node_modules")).sort();
        assert(readFileSync(log, "utf8").includes(`packages/sf/test/${name}.test.ts\n`), `${name}: the trace missed the test file`);
        say(`| ${name} | ${short(plain)} | ${short(result)} | ${paths.map((p) => `\`${p}\``).join(" ") || "none"} |`);
        clean();
      }
      assert.deepEqual(hashes("baseline"), start.baseline);
    } finally {
      const strays = stopStrays([root, base.HOME, temp]);
      removeHome(base.HOME);
      removeHome(temp);
      say("", "### Cleanup", "", `- Processes of this run stopped at the end: ${strays.length}.`);
    }
  });
  const left = temps().filter((path) => !before.has(path));
  assert.equal(sourceStatus(), "");
  say(`- New \`sf*\` entries left in \`/tmp\` and the temporary directory: ${left.join(", ") || "none"}.`,
    "- `git status` of this worktree shows nothing outside `spikes/turbo-local-cache/`.");

  if (!write) return;
  const report = readFileSync(REPORT, "utf8");
  const marked = /(<!-- sound:start -->\n)[\s\S]*?(<!-- sound:end -->)/;
  assert(marked.test(report), "no sound markers in REPORT.md");
  writeFileSync(REPORT, report.replace(marked, (_, begin, end) => `${begin}${out.join("\n")}\n${end}`));
}

assert.equal(process.versions.node.split(".")[0], "24", "run with Node 24 (24.20.0 preferred)");
console.error(`node ${process.version}`);
const [phase, ...rest] = process.argv.slice(2);
if (phase === "verify-config") verifyConfig();
else if (phase === "guard-test") guardTest();
else if (phase === "replay") replay(rest.includes("--write"));
else if (phase === "time" && rest[0] === "--out" && rest[1]) time(rest[1], rest.includes("--preflight-only"));
else if (phase === "sound") sound(rest.includes("--write"));
else if (phase === "estimate") estimate(rest.includes("--write"));
else if (phase === "totals") totals();
else throw new Error("usage: run.mjs <verify-config | guard-test | replay [--write] | estimate [--write] | sound [--write] | totals | time --out <dir> [--preflight-only]>");
