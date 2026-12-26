// Runs one @sf/sf test file and says where its time goes. See REPORT.md, step 2.
//   node spikes/sf-tests/profile-file.mjs baseline|hooked packages/sf/test/<name>.test.ts
// `baseline` only times the run. `hooked` also preloads profile-hooks.cjs and turns on Git Trace2.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import {
  createWriteStream, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import os from "node:os";
import { basename, delimiter, dirname, join, resolve, sep } from "node:path";
import { performance } from "node:perf_hooks";
import { finished } from "node:stream/promises";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const pkg = realpathSync(resolve(here, "../../packages/sf"));
const LOCK = "/tmp/sf-profile-file.lock";

const refuse = (why) => {
  console.error(`refused: ${why}\nusage: profile-file.mjs baseline|hooked packages/sf/test/<name>.test.ts`);
  process.exit(2);
};

function testFile(args) {
  if (args.length !== 2) refuse("give one mode and one test file");
  const [mode, path] = args;
  if (mode !== "baseline" && mode !== "hooked") refuse(`unknown mode ${mode}`);
  if (/[*?[\]{}]/.test(path)) refuse(`${path} is a glob`);
  let real;
  try {
    real = realpathSync(path);
  } catch {
    refuse(`${path} does not exist`);
  }
  if (!statSync(real).isFile()) refuse(`${path} is not a file`);
  if (!real.startsWith(join(pkg, "test") + sep) || !real.endsWith(".test.ts")) refuse(`${path} is not a test file of this worktree's packages/sf/test`);
  return { mode, file: real.slice(pkg.length + 1) };
}

function lock() {
  try {
    mkdirSync(LOCK);
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    let owner = "unknown";
    try {
      owner = readFileSync(join(LOCK, "pid"), "utf8");
    } catch {}
    refuse(`another profile holds ${LOCK} (pid ${owner}); if that process is gone, remove the directory`);
  }
  writeFileSync(join(LOCK, "pid"), String(process.pid));
  process.on("exit", () => rmSync(LOCK, { recursive: true, force: true }));
}

const { mode, file } = testFile(process.argv.slice(2));
if (!process.versions.node.startsWith("24.")) refuse(`Node ${process.versions.node}; run this with Node 24`);
lock();

const out = mkdtempSync(join(os.tmpdir(), `sf-profile-${basename(file, ".test.ts")}-${mode}-`));
// Short, because hc's socket path has a length limit. Only this run's: it is removed at the end.
const root = realpathSync(mkdtempSync("/tmp/sfp-"));
process.on("exit", () => rmSync(root, { recursive: true, force: true }));
const env = { ...process.env };
for (const name of Object.keys(env)) {
  if (/^(HC_|SF_|XDG_|GIT_TRACE|PROF_)/.test(name) || name === "NODE_OPTIONS" || name === "NODE_TEST_CONTEXT") delete env[name];
}
delete env.SF_WORKER;
mkdirSync(join(root, "h"));
Object.assign(env, {
  HOME: join(root, "h"),
  SF_STATE_DIR: join(root, "state"),
  SF_CONFIG_DIR: join(root, "config"),
  HC_SESSION: `sfp${randomBytes(3).toString("hex")}`,
  // Never the installed sf.
  PATH: [dirname(process.execPath), ...env.PATH.split(delimiter).filter((p) => !p.includes("software-factories/bin"))].join(delimiter),
});
const traceDir = join(out, "trace");
const gitDir = join(out, "git-trace2");
if (mode === "hooked") {
  mkdirSync(traceDir);
  mkdirSync(gitDir);
  // Not HC_, SF_ or XDG_: test/env.ts deletes those.
  Object.assign(env, { PROF_TRACE: traceDir, GIT_TRACE2_EVENT: gitDir, NODE_OPTIONS: `--require "${join(here, "profile-hooks.cjs")}"` });
}

const load = () => os.loadavg().map((n) => n.toFixed(2)).join("/");
const loadBefore = load();
const log = createWriteStream(join(out, "test.log"));
const clock = () => performance.timeOrigin + performance.now();
const t0 = clock();
const child = spawn(process.execPath, ["--import", "tsx", "--test", file], { cwd: pkg, env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
child.stdout.pipe(log, { end: false });
child.stderr.pipe(log, { end: false });
// The child has its own process group, so a signal to this one is passed on to all of it.
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(signal, () => {
    try {
      process.kill(-child.pid, signal);
    } catch {}
  });
}
const [status, signal] = await once(child, "close");
const t1 = clock();
log.end();
await finished(log);
const loadAfter = load();

const output = readFileSync(join(out, "test.log"), "utf8");
const count = (name) => new RegExp(`^(?:ℹ|#) ${name} (\\d+)`, "m").exec(output)?.[1] ?? "?";
console.log(`file ${file}  mode ${mode}  node ${process.versions.node}`);
console.log(`elapsed ${seconds(t1 - t0)} s  exit ${status ?? signal}  load before ${loadBefore} after ${loadAfter} (${os.availableParallelism()} CPUs)`);
console.log(`tests ${count("tests")} pass ${count("pass")} fail ${count("fail")} cancelled ${count("cancelled")} skipped ${count("skipped")}`);
if (mode === "hooked") report();
console.log(`output kept in ${out}`);
process.exitCode = status ?? 1;

function seconds(ms) {
  return (ms / 1000).toFixed(3);
}

// ---------------------------------------------------------------------------------------------------------------------
// Analysis

function lines(path) {
  // A killed process may leave half a line.
  return readFileSync(path, "utf8").split("\n").flatMap((line) => {
    try {
      return [JSON.parse(line)];
    } catch {
      return [];
    }
  });
}

// Function declarations: `report` runs above this line.
/** The intervals, cut to the run and merged. */
function merged(intervals) {
  const result = [];
  for (const [a, b] of intervals.map(([a, b]) => [Math.max(a, t0), Math.min(b, t1)]).filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0])) {
    const last = result.at(-1);
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else result.push([a, b]);
  }
  return result;
}
function length(intervals) {
  return merged(intervals).reduce((n, [a, b]) => n + b - a, 0);
}
function total(intervals) {
  return intervals.reduce((n, i) => n + length([i]), 0);
}

function report() {
  const processes = readdirSync(traceDir).map((name) => {
    const events = lines(join(traceDir, name));
    const start = events.find((e) => e.ev === "start");
    const exit = events.find((e) => e.ev === "exit");
    return { ...start, events, end: exit?.t ?? Math.max(...events.map((e) => e.t + (e.ms ?? 0))), exited: !!exit };
  }).filter((p) => p.pid);

  const spans = []; // { category, name, a, b }
  const unresolved = [];
  const unreached = [];
  const timers = new Map();
  const add = (category, name, a, b) => spans.push({ category, name, a, b });
  const categoryOf = (name) => {
    if (/^(wt switch|git worktree add)/.test(name)) return "worktree setup";
    if (name.startsWith("git ")) return "git";
    if (name === "npm" || name === "npx") return "npm";
    if (name === "sleep") return "sleep/polling";
    if (name.startsWith("sqlite ")) return "sqlite";
    if (name === "atomics-wait") return "sleep/polling";
    return "other";
  };

  const tests = [];
  for (const p of processes) {
    const open = new Map();
    for (const e of p.events) {
      if (e.ev === "spawn") open.set(e.id, e);
      else if (e.ev === "done") {
        const from = open.get(e.id);
        if (!from) continue;
        open.delete(e.id);
        add(categoryOf(from.name), from.name, from.t, e.t);
        from.end = e.t;
      } else if (e.ev === "hc-send") open.set(e.key, e);
      else if (e.ev === "hc-reply") {
        const from = open.get(e.key);
        if (from) add("other", from.name, from.t, e.t);
        open.delete(e.key);
      } else if (e.ev === "span") add(categoryOf(e.name), e.name, e.t, e.t + e.ms);
      else if (e.ev === "timer") timers.set(`${p.pid}:${e.id}`, e);
      else if (e.ev === "fired") {
        const from = timers.get(`${p.pid}:${e.id}`);
        if (!from) continue;
        // A timer of a library or of Node itself is no wait of ours.
        add(from.site ? "sleep/polling" : "other", `timer ${from.ms} ms at ${from.site ?? "outside packages/"}`, from.t, e.t);
      } else if (e.ev === "test-begin") tests.push({ name: e.name, a: e.t });
      else if (e.ev === "test-end") {
        const found = tests.findLast((t) => t.name === e.name && !t.b);
        if (found) found.b = e.t;
      }
    }
    // A `hc connect` outlives its requests; it is not a gap in them.
    for (const e of open.values()) if (e.name !== "hc-cli connect") unresolved.push({ category: categoryOf(e.name), name: e.name });
  }

  // Node start-up: from the parent's spawn (else the process's own origin) to the preload, then module loading.
  const spawns = processes.flatMap((p) => p.events.filter((e) => e.ev === "spawn").map((e) => ({ ...e, parent: p.pid })));
  const matched = new Set();
  for (const p of processes) {
    const from = spawns.find((s) => !matched.has(s) && s.isNode && (s.sync
      ? s.parent === p.ppid && p.t >= s.t - 2 && p.t <= (s.end ?? Infinity)
      : s.child === p.pid));
    if (from) matched.add(from);
    add("node startup", "node boot", from?.t ?? (p.testFile || p.ppid !== child.pid ? p.t : t0), p.ready);
    const done = p.events.find((e) => e.ev === "loaded");
    if (done) add("node startup", "module load", p.ready, done.t);
  }
  for (const s of spawns) if (s.isNode && !matched.has(s)) unreached.push(s.name);

  const git = readdirSync(gitDir).map((name) => {
    const events = lines(join(gitDir, name));
    const times = events.map((e) => Date.parse(e.time)).filter(Number.isFinite);
    const argv = events.find((e) => e.event === "start")?.argv ?? [];
    const exited = events.some((e) => e.event === "atexit" || e.event === "exit");
    if (!exited) unresolved.push({ category: "git", name: `git ${argv[1]}` });
    return { a: Math.min(...times), b: Math.max(...times), name: argv.slice(1).join(" ") };
  });
  for (const g of git) add(/(^| )worktree add( |$)/.test(g.name) ? "worktree setup" : "git", "git (trace2)", g.a, g.b);

  // Highest first: an instant that two categories cover is counted for the earlier one.
  const categories = ["worktree setup", "git", "npm", "sqlite", "node startup", "sleep/polling", "other"];
  const of = (category) => spans.filter((s) => s.category === category).map((s) => [s.a, s.b]);

  console.log(`\ntraced Node processes ${processes.length}, of which ${processes.filter((p) => !p.exited).length} recorded no exit`);
  console.log(`Git processes in Trace2 ${git.length}; git spawns seen from Node ${spawns.filter((s) => s.name.startsWith("git ")).length}`);
  console.log(`Node children with no trace: ${unreached.length}${unreached.length ? ` (${unreached.join(", ")})` : ""}`);

  if (unresolved.length) console.log(`unresolved: ${unresolved.map((u) => `${u.name} (${u.category})`).join(", ")}`);
  console.log("\ncategory          spans  unresolved    sum s  union s  counted s  coverage");
  let claimed = [];
  for (const category of categories) {
    const own = of(category);
    const counted = length([...claimed, ...own]) - length(claimed);
    claimed = [...claimed, ...own];
    const open = unresolved.filter((u) => u.category === category).length;
    let coverage = own.length ? (open || unreached.length ? "partial" : "measured") : open ? "unresolved" : unreached.length ? "none seen, some unreached" : "zero";
    if (!processes.length) coverage = "unreached";
    if (category === "git" && !git.length && spawns.some((s) => s.name.startsWith("git "))) coverage += ", Trace2 unreached";
    console.log(`${category.padEnd(16)} ${String(own.length).padStart(6)} ${String(open).padStart(11)} ${seconds(total(own)).padStart(8)} ${seconds(length(own)).padStart(8)} ${seconds(counted).padStart(10)}  ${coverage}`);
  }
  const covered = length(claimed);
  const unions = categories.reduce((n, c) => n + length(of(c)), 0);
  console.log(`covered by any span ${seconds(covered)} s; in two or more categories (sum of unions - covered) ${seconds(unions - covered)} s`);
  console.log(`unattributed ${seconds(t1 - t0 - covered)} s`);
  console.log(`reconciliation: counted ${seconds(covered)} + unattributed ${seconds(t1 - t0 - covered)} = elapsed ${seconds(t1 - t0)} s`);

  const byName = Map.groupBy(spans.filter((s) => s.name !== "hc-cli connect"), (s) => s.name);
  console.log("\nlargest span names (n, union s)");
  for (const [name, list] of [...byName].map(([n, l]) => [n, l, length(l.map((s) => [s.a, s.b]))]).sort((a, b) => b[2] - a[2]).slice(0, 15).map(([n, l]) => [n, l])) {
    console.log(`  ${String(list.length).padStart(5)} ${seconds(length(list.map((s) => [s.a, s.b]))).padStart(8)}  ${name}`);
  }

  const main = processes.find((p) => p.testFile);
  if (!main) return console.log("\ntest boundaries: unreached (no traced test process)");
  const teardown = main.events.find((e) => e.ev === "teardown")?.t;
  const done = tests.filter((t) => t.b);
  console.log(`\ntest boundaries: ${done.length} tests seen, ${tests.length - done.length} unresolved`);
  if (done.length) {
    console.log(`  before the first test ${seconds(done[0].a - t0)} s; tests (union) ${seconds(length(done.map((t) => [t.a, t.b])))} s; ` +
      `after the last test ${seconds(t1 - done.at(-1).b)} s${teardown ? `, of it teardown ${seconds(t1 - teardown)} s` : ""}`);
    for (const t of [...done].sort((x, y) => y.b - y.a - (x.b - x.a)).slice(0, 8)) console.log(`  ${seconds(t.b - t.a).padStart(8)} s  ${t.name}`);
  }
}
