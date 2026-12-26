// Profiles @sf/sf test files, one run at a time. See REPORT.md, steps 2 and 3.
//   node spikes/sf-tests/profile-file.mjs baseline|hooked packages/sf/test/<name>.test.ts
//   node spikes/sf-tests/profile-file.mjs pairs <results-dir> [state queue conflict]
//   node spikes/sf-tests/profile-file.mjs windows <results-dir>
//   node spikes/sf-tests/profile-file.mjs costs [rounds]
// `baseline` only times the run. `hooked` also preloads profile-hooks.cjs and turns on Git Trace2. `pairs` and
// `windows` profile and break down the three chosen tests. `costs` times what many test files share.
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import {
  appendFileSync, createWriteStream, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import { basename, delimiter, dirname, join, resolve, sep } from "node:path";
import { performance } from "node:perf_hooks";
import { Writable } from "node:stream";
import { finished } from "node:stream/promises";
import { fileURLToPath } from "node:url";

const self = fileURLToPath(import.meta.url);
const here = dirname(self);
const root = resolve(here, "../..");
const pkg = realpathSync(join(root, "packages/sf"));
const LOCK = "/tmp/sf-profile-file.lock";

// The tests that REPORT.md, step 3, breaks down, by test file.
const chosen = {
  state: "a work order kept in a project directory runs to merged",
  queue: "a wake that finds a worker free starts the queued task once",
  conflict: "a rebase past its time limit leaves the attempt not started, and no rebase open",
};

const refuse = (why) => {
  console.error(`refused: ${why}\nusage: profile-file.mjs baseline|hooked <test file> | pairs <dir> [names] | windows <dir> | costs [rounds]`);
  process.exit(2);
};
const needNode24 = () => {
  if (!process.versions.node.startsWith("24.")) refuse(`Node ${process.versions.node}; run this with Node 24`);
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

/** A clean environment with its own state, config and HC_SESSION. Its directory is removed at exit. */
function isolated() {
  // Short, because hc's socket path has a length limit.
  const dir = realpathSync(mkdtempSync("/tmp/sfp-"));
  const remove = () => rmSync(dir, { recursive: true, force: true });
  process.on("exit", remove);
  const env = { ...process.env };
  for (const name of Object.keys(env)) {
    if (/^(HC_|SF_|XDG_|GIT_TRACE|PROF_)/.test(name) || name === "NODE_OPTIONS" || name === "NODE_TEST_CONTEXT") delete env[name];
  }
  mkdirSync(join(dir, "h"));
  Object.assign(env, {
    HOME: join(dir, "h"),
    SF_STATE_DIR: join(dir, "state"),
    SF_CONFIG_DIR: join(dir, "config"),
    HC_SESSION: `sfp${randomBytes(3).toString("hex")}`,
    // Never the installed sf.
    PATH: [dirname(process.execPath), ...env.PATH.split(delimiter).filter((p) => !p.includes("software-factories/bin"))].join(delimiter),
  });
  return { env, remove };
}

const clock = () => performance.timeOrigin + performance.now();

/** `node --import tsx --test <file>` in packages/sf. */
async function testRun(file, env, out) {
  const t0 = clock();
  const child = spawn(process.execPath, ["--import", "tsx", "--test", file], { cwd: pkg, env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout.pipe(out, { end: false });
  child.stderr.pipe(out, { end: false });
  // The child has its own process group, so a signal to this one is passed on to all of it.
  const forward = (signal) => {
    try {
      process.kill(-child.pid, signal);
    } catch {}
  };
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"];
  for (const signal of signals) process.on(signal, forward);
  const [status, signal] = await once(child, "close");
  const t1 = clock();
  for (const name of signals) process.off(name, forward);
  return { t0, t1, status, signal, childPid: child.pid };
}

async function profile(args) {
  const { mode, file } = testFile(args);
  needNode24();
  lock();

  const out = mkdtempSync(join(os.tmpdir(), `sf-profile-${basename(file, ".test.ts")}-${mode}-`));
  const { env } = isolated();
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
  const { t0, t1, status, signal, childPid } = await testRun(file, env, log);
  log.end();
  await finished(log);
  const loadAfter = load();

  const output = readFileSync(join(out, "test.log"), "utf8");
  const count = (name) => new RegExp(`^(?:ℹ|#) ${name} (\\d+)`, "m").exec(output)?.[1] ?? "?";
  console.log(`file ${file}  mode ${mode}  node ${process.versions.node}`);
  console.log(`elapsed ${seconds(t1 - t0)} s  exit ${status ?? signal}  load before ${loadBefore} after ${loadAfter} (${os.availableParallelism()} CPUs)`);
  console.log(`tests ${count("tests")} pass ${count("pass")} fail ${count("fail")} cancelled ${count("cancelled")} skipped ${count("skipped")}`);
  writeFileSync(join(out, "run.json"), JSON.stringify({
    mode, file, t0, t1, status, signal, loadBefore, loadAfter, childPid,
    tests: Object.fromEntries(["tests", "pass", "fail", "cancelled", "skipped"].map((n) => [n, count(n)])),
  }));
  if (mode === "hooked") printFile(analyse(out));
  console.log(`output kept in ${out}`);
  process.exitCode = status ?? 1;
}

function runOnce(name, mode, log) {
  const args = [self, mode, `packages/sf/test/${name}.test.ts`];
  log(`$ node spikes/sf-tests/profile-file.mjs ${mode} packages/sf/test/${name}.test.ts`);
  const { stdout, stderr, status } = spawnSync(process.execPath, args, { cwd: root, encoding: "utf8", maxBuffer: 1 << 26 });
  log(stdout + stderr);
  const out = /^output kept in (.*)$/m.exec(stdout)?.[1];
  if (!out) throw new Error(`no output directory for ${name} ${mode}`);
  const run = JSON.parse(readFileSync(join(out, "run.json"), "utf8"));
  const testLog = readFileSync(join(out, "test.log"), "utf8");
  const line = testLog.split("\n").find((l) => l.includes(chosen[name]) && /\(\d+(\.\d+)?ms\)/.test(l));
  const load = (Number(run.loadBefore.split("/")[0]) + Number(run.loadAfter.split("/")[0])) / 2;
  return {
    name, mode, out, status, load,
    file: (run.t1 - run.t0) / 1000,
    test: line ? Number(/\((\d+(?:\.\d+)?)ms\)/.exec(line)[1]) / 1000 : undefined,
    passed: line?.trimStart().startsWith("✔") ?? false,
  };
}

function pairs([results, ...names]) {
  if (!results) refuse("give a results directory");
  if (names.some((n) => !chosen[n])) refuse(`choose from ${Object.keys(chosen).join(", ")}`);
  needNode24();
  mkdirSync(results, { recursive: true });
  const log = (text) => {
    console.log(text);
    appendFileSync(join(results, "runs.log"), `${text}\n`);
  };

  const all = [];
  for (const name of names.length ? names : Object.keys(chosen)) {
    let extra = 0;
    for (let pair = 1; pair <= 3 + extra; pair++) {
      const runs = ["baseline", "hooked"].map((mode) => ({ pair, ...runOnce(name, mode, log) }));
      const [low, high] = runs.map((r) => r.load).sort((a, b) => a - b);
      const why = runs.some((r) => r.status !== 0) ? "a run failed" : high > low * 1.25 ? `load ${low.toFixed(1)} and ${high.toFixed(1)}` : "";
      if (why) log(`pair ${pair} of ${name} is contaminated: ${why}`);
      if (why && !extra) extra = 1;
      all.push(...runs.map((r) => ({ ...r, contaminated: why })));
      writeFileSync(join(results, "runs.json"), JSON.stringify(all, null, 1));
    }
  }

  log("\nfile      pair mode      file s   test s  passed  load   contaminated");
  for (const r of all) {
    log(`${r.name.padEnd(9)} ${String(r.pair).padStart(4)} ${r.mode.padEnd(8)} ${r.file.toFixed(3).padStart(7)} ${(r.test?.toFixed(3) ?? "?").padStart(8)}  ${String(r.passed).padEnd(6)} ${r.load.toFixed(1).padStart(5)}  ${r.contaminated}`);
  }
}

function windows([results]) {
  if (!results) refuse("give a results directory");
  for (const r of JSON.parse(readFileSync(join(results, "runs.json"), "utf8")).filter((r) => r.mode === "hooked")) {
    const data = analyse(r.out);
    const test = data.tests.find((t) => t.name === chosen[r.name] && t.b);
    console.log(`\n## ${r.name} pair ${r.pair}: ${chosen[r.name]}`);
    if (!test) {
      console.log("unresolved: the test has no window");
      continue;
    }
    console.log(`window ${seconds(test.b - test.a)} s of file ${r.file.toFixed(3)} s; node reports ${r.test?.toFixed(3)} s`);
    printWindow(data, test.a, test.b, 12);
  }
}

/** Runs this file as a test (see timeShared) several times, with and without an `sf start` before the cleanup. */
async function costs([rounds = "3"]) {
  needNode24();
  lock();
  for (let round = 1; round <= Number(rounds); round++) {
    for (const start of ["yes", "no"]) {
      const { env, remove } = isolated();
      env.PROF_COSTS_START = start;
      let output = "";
      const sink = new Writable({ write: (chunk, _, done) => void ((output += chunk), done()) });
      const load = os.loadavg()[0].toFixed(1);
      const { t0, t1, status } = await testRun(self, env, sink);
      remove();
      console.log(`round ${round} start=${start} exit ${status} elapsed ${Math.round(t1 - t0)} ms load before ${load} after ${os.loadavg()[0].toFixed(1)}`);
      console.log(/COSTS (\{.*\})/.exec(output)?.[1] ?? output);
    }
  }
}

/** Times what many @sf/sf test files share, inside one test process. */
async function timeShared() {
  const { after, test } = await import("node:test");
  const times = {};
  const timed = async (name, run) => {
    const t = performance.now();
    const value = await run();
    times[name] = Math.round(performance.now() - t);
    return value;
  };

  // `after` hooks run in the order they were registered, so these two enclose the one in env.ts.
  let cleanup = 0;
  after(() => void (cleanup = performance.now()));
  const env = await timed("import env.ts", () => import("../../packages/sf/test/env.ts"));
  after(() => {
    times["env.ts after cleanup"] = Math.round(performance.now() - cleanup);
    console.log(`COSTS ${JSON.stringify(times)}`);
  });

  const { foremanFactory } = await import("../../packages/sf/test/foreman-factory.ts");
  await timed("pi --version", () => {
    const { status } = spawnSync("pi", ["--version"]);
    if (status !== 0) throw new Error("pi --version failed");
  });
  await timed("makeRepo", () => env.makeRepo(foremanFactory()));
  const { fakeModel } = await timed("import fake.ts (runs pi --version)", () => import("../../packages/sf/test/fake.ts"));
  await timed("fakeModel", () => fakeModel(env.SF_STATE_DIR, env.HOME));

  test("shared costs", async () => {
    await timed("sf --help (one sf CLI start)", () => {
      const { status, stderr } = env.sf(["--help"]);
      if (status !== 0) throw new Error(stderr);
    });
    if (process.env.PROF_COSTS_START !== "yes") return;
    const { terminal } = await timed("sf start with a new worktree", () => env.started("implementer", "cost", "say Done.\\nOUTCOME: failed"));
    await timed("the stub attempt to finish", () => env.finished(terminal));
  });
}

// --- Turns the traces of one hooked run into category tables, for the file or for one window ---

const seconds = (ms) => (ms / 1000).toFixed(3);

// Highest first: an instant that two categories cover is counted for the earlier one. Polling is last, so that it
// counts only the instants that nothing else explains.
const categories = ["worktree setup", "git", "npm", "sqlite", "node startup", "fixed wait", "other", "polling"];

// Timers that wait for something in a loop. Every other fired timer of ours is a wait of a set length.
const POLL_SITE = /packages\/(sf\/test\/env|sf\/src\/wake|sf\/src\/test-line|hc\/src\/index)\.ts:/;

/** The intervals, cut to the window and merged. */
function merged(intervals, lo, hi) {
  const result = [];
  for (const [a, b] of intervals.map(([a, b]) => [Math.max(a, lo), Math.min(b, hi)]).filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0])) {
    const last = result.at(-1);
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else result.push([a, b]);
  }
  return result;
}
const length = (intervals, lo, hi) => merged(intervals, lo, hi).reduce((n, [a, b]) => n + b - a, 0);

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

function categoryOf(name) {
  if (/^(wt switch|git worktree add)/.test(name)) return "worktree setup";
  if (name.startsWith("git ")) return "git";
  if (name === "npm" || name === "npx") return "npm";
  if (name === "sleep") return "fixed wait";
  if (name.startsWith("sqlite ")) return "sqlite";
  // db.ts retries the switch to WAL.
  if (name === "atomics-wait") return "polling";
  return "other";
}

function analyse(out) {
  const run = JSON.parse(readFileSync(join(out, "run.json"), "utf8"));
  const traceDir = join(out, "trace");
  const gitDir = join(out, "git-trace2");
  const processes = readdirSync(traceDir).map((name) => {
    const events = lines(join(traceDir, name));
    const start = events.find((e) => e.ev === "start");
    const exit = events.find((e) => e.ev === "exit");
    return { ...start, events, end: exit?.t ?? Math.max(...events.map((e) => e.t + (e.ms ?? 0))), exited: !!exit };
  }).filter((p) => p.pid);

  const spans = []; // { category, name, a, b }
  const unresolved = []; // { category, name, t }
  const unreached = [];
  const timers = new Map();
  const add = (category, name, a, b) => spans.push({ category, name, a, b });
  const tests = [];
  const detached = new Map(); // child pid -> name of a spawn whose parent never saw it end
  for (const p of processes) {
    const open = new Map();
    for (const e of p.events) {
      if (e.ev === "spawn") open.set(e.id, e);
      else if (e.ev === "done") {
        const from = open.get(e.id);
        if (!from) continue;
        open.delete(e.id);
        // `hc connect` lives as long as its driver; its requests are counted instead.
        if (from.name !== "hc-cli connect") add(categoryOf(from.name), from.name, from.t, e.t);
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
        const category = !from.site ? "other" : POLL_SITE.test(from.site) ? "polling" : "fixed wait";
        add(category, `timer ${from.ms} ms at ${from.site ?? "outside packages/"}`, from.t, e.t);
      } else if (e.ev === "test-begin") tests.push({ name: e.name, a: e.t });
      else if (e.ev === "test-end") {
        const found = tests.findLast((t) => t.name === e.name && !t.b);
        if (found) found.b = e.t;
      }
    }
    for (const e of open.values()) {
      if (e.name === "hc-cli connect") continue;
      unresolved.push({ category: categoryOf(e.name), name: e.name, t: e.t });
      if (e.child) detached.set(e.child, e.name);
    }
  }
  // A detached process that has a trace of its own lived as long as that says.
  for (const p of processes) if (detached.has(p.pid)) add("other", `detached ${detached.get(p.pid)}`, p.t, p.end);

  // Node start-up: from the parent's spawn (else the process's own origin) to the preload, then module loading.
  const spawns = processes.flatMap((p) => p.events.filter((e) => e.ev === "spawn").map((e) => ({ ...e, parent: p.pid })));
  const matched = new Set();
  for (const p of processes) {
    const from = spawns.find((s) => !matched.has(s) && s.isNode && (s.sync
      ? s.parent === p.ppid && p.t >= s.t - 2 && p.t <= (s.end ?? Infinity)
      : s.child === p.pid));
    if (from) matched.add(from);
    add("node startup", "node boot", from?.t ?? (p.testFile || p.ppid !== run.childPid ? p.t : run.t0), p.ready);
    const done = p.events.find((e) => e.ev === "loaded");
    if (done) add("node startup", "module load", p.ready, done.t);
  }
  for (const s of spawns) if (s.isNode && !matched.has(s)) unreached.push(s.name);

  const git = readdirSync(gitDir).map((name) => {
    const events = lines(join(gitDir, name));
    const times = events.map((e) => Date.parse(e.time)).filter(Number.isFinite);
    const argv = events.find((e) => e.event === "start")?.argv ?? [];
    const a = Math.min(...times);
    if (!events.some((e) => e.event === "atexit" || e.event === "exit")) unresolved.push({ category: "git", name: `git ${argv[1]}`, t: a });
    return { a, b: Math.max(...times), name: argv.slice(1).join(" ") };
  });
  for (const g of git) add(/(^| )worktree add( |$)/.test(g.name) ? "worktree setup" : "git", "git (trace2)", g.a, g.b);

  return { run, processes, spans, spawns, unresolved, unreached, git, tests };
}

/** The category table of the window, then the largest span names in it. */
function printWindow({ spans, spawns, unresolved, unreached, processes }, lo, hi, names = 15) {
  const inside = spans.filter((s) => s.b > lo && s.a < hi);
  const of = (category) => inside.filter((s) => s.category === category).map((s) => [s.a, s.b]);
  console.log("category          spans  unresolved    sum s  union s  counted s  coverage");
  let claimed = [];
  for (const category of categories) {
    const own = of(category);
    const counted = length([...claimed, ...own], lo, hi) - length(claimed, lo, hi);
    claimed = [...claimed, ...own];
    const open = unresolved.filter((u) => u.category === category && u.t >= lo && u.t < hi).length;
    let coverage = own.length ? (open || unreached.length ? "partial" : "measured") : open ? "unresolved" : unreached.length ? "none seen, some unreached" : "zero";
    if (!processes.length) coverage = "unreached";
    const sum = own.reduce((n, i) => n + length([i], lo, hi), 0);
    console.log(`${category.padEnd(16)} ${String(own.length).padStart(6)} ${String(open).padStart(11)} ${seconds(sum).padStart(8)} ${seconds(length(own, lo, hi)).padStart(8)} ${seconds(counted).padStart(10)}  ${coverage}`);
  }
  const covered = length(claimed, lo, hi);
  const unions = categories.reduce((n, c) => n + length(of(c), lo, hi), 0);
  console.log(`covered by any span ${seconds(covered)} s; in two or more categories (sum of unions - covered) ${seconds(unions - covered)} s`);
  console.log(`reconciliation: counted ${seconds(covered)} + unattributed ${seconds(hi - lo - covered)} = elapsed ${seconds(hi - lo)} s`);

  const started = spawns.filter((s) => s.t >= lo && s.t < hi);
  const n = (test) => started.filter((s) => test(s.name)).length;
  console.log(`started here: sf CLI ${n((x) => x.startsWith("sf "))}, wt switch ${n((x) => x.startsWith("wt switch"))}, ` +
    `pi ${n((x) => x === "pi")}, git from Node ${n((x) => x.startsWith("git "))}, npm ${n((x) => x === "npm" || x === "npx")}, lsof ${n((x) => x === "lsof")}`);

  const byName = Map.groupBy(inside, (s) => s.name);
  console.log("largest span names (n, union s)");
  for (const [name, list] of [...byName].map(([n, l]) => [n, l, length(l.map((s) => [s.a, s.b]), lo, hi)]).sort((a, b) => b[2] - a[2]).slice(0, names).map(([n, l]) => [n, l])) {
    console.log(`  ${String(list.length).padStart(5)} ${seconds(length(list.map((s) => [s.a, s.b]), lo, hi)).padStart(8)}  ${name}`);
  }
}

function printFile(data) {
  const { run, processes, spawns, unresolved, unreached, git, tests } = data;
  console.log(`\ntraced Node processes ${processes.length}, of which ${processes.filter((p) => !p.exited).length} recorded no exit`);
  console.log(`Git processes in Trace2 ${git.length}; git spawns seen from Node ${spawns.filter((s) => s.name.startsWith("git ")).length}`);
  console.log(`Node children with no trace: ${unreached.length}${unreached.length ? ` (${unreached.join(", ")})` : ""}`);
  if (unresolved.length) console.log(`unresolved: ${[...Map.groupBy(unresolved, (u) => `${u.name} (${u.category})`)].map(([n, l]) => `${l.length} ${n}`).join(", ")}`);
  console.log("");
  printWindow(data, run.t0, run.t1);

  const teardown = processes.find((p) => p.testFile)?.events.find((e) => e.ev === "teardown")?.t;
  const done = tests.filter((t) => t.b);
  console.log(`\ntest boundaries: ${done.length} tests seen, ${tests.length - done.length} unresolved`);
  if (done.length) {
    console.log(`  before the first test ${seconds(done[0].a - run.t0)} s; tests (union) ${seconds(length(done.map((t) => [t.a, t.b]), run.t0, run.t1))} s; ` +
      `after the last test ${seconds(run.t1 - done.at(-1).b)} s${teardown ? `, of it teardown ${seconds(run.t1 - teardown)} s` : ""}`);
    for (const t of done) console.log(`  ${seconds(t.b - t.a).padStart(8)} s  ${t.name}`);
  }
}

const [command, ...rest] = process.argv.slice(2);
// Set only by `costs`, for the test process that it starts.
if (process.env.PROF_COSTS_START) await timeShared();
else if (command === "pairs") pairs(rest);
else if (command === "windows") windows(rest);
else if (command === "costs") await costs(rest);
else await profile(process.argv.slice(2));
