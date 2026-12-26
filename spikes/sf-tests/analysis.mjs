// Turns the traces of one hooked run (see profile-file.mjs) into category tables, for the file or for one window.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const seconds = (ms) => (ms / 1000).toFixed(3);

// Highest first: an instant that two categories cover is counted for the earlier one. Polling is last, so that it
// counts only the instants that nothing else explains.
export const categories = ["worktree setup", "git", "npm", "sqlite", "node startup", "fixed wait", "other", "polling"];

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
export const length = (intervals, lo, hi) => merged(intervals, lo, hi).reduce((n, [a, b]) => n + b - a, 0);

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

export function analyse(out) {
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
export function printWindow({ spans, spawns, unresolved, unreached, processes }, lo, hi, names = 15) {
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

export function printFile(data) {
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
