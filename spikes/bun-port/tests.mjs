// node tests.mjs <node> <bun> [package...]
// OUT names another results directory. SUITE names the .tsv and logs; "tests-sf" also continues from its .tsv
// and removes the /tmp/sfs-* roots that packages/sf/test/env.ts leaves.
// Runs each package's tests three ways, alternating them, and stops what each run leaves behind.
// Each run inherits this process's environment; T names the throwaway directory.
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, globSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { loadavg } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

const [node, bun, ...only] = process.argv.slice(2);
const packages = only.length ? only : ["agents", "contracts", "definition", "hc", "journal", "wt"];
const warmups = Number(process.env.WARMUP ?? 3);
const runs = Number(process.env.RUNS ?? 20);
const T = process.env.T;
const mark = basename(T);

const here = fileURLToPath(new URL(".", import.meta.url));
const repo = join(here, "../..");
const suite = process.env.SUITE ?? "tests-small";
const resume = suite === "tests-sf";
const causes = suite === "tests-sf-causes";
const out = process.env.OUT ?? join(here, "results");
const tsv = join(out, `${suite}.tsv`);
const logs = join(out, suite);
mkdirSync(logs, { recursive: true });
if (!existsSync(tsv))
  appendFileSync(tsv, "started\tpackage\tway\tkind\trun\tms\tpass\tfail\tskip\terrors\texit\ttimedout\tstopped\tload1\n");

const ways = {
  node: () => [[node, "--import", "tsx", "--test", "test/**/*.test.ts"]],
  "bun-test": () => [[bun, "test"]],
  "bun-file": (dir) => globSync("test/**/*.test.ts", { cwd: dir }).sort().map((file) => [bun, file]),
};

// One process per file, which takes the shared process out of the failures. FILES narrows the files.
const perFile = (command) => (dir) => globSync(process.env.FILES ?? "test/**/*.test.ts", { cwd: dir }).sort().map((file) => [...command, file]);
if (causes)
  for (const name of Object.keys(ways)) delete ways[name];
if (causes) Object.assign(ways, { "node-each": perFile([node, "--import", "tsx", "--test"]), "bun-each": perFile([bun, "test"]) });

const ps = (...args) => {
  const child = spawnSync("/bin/ps", args, { encoding: "utf8", maxBuffer: 2 ** 28 });
  return { pid: child.pid, lines: child.stdout.split("\n").filter(Boolean) };
};

function descendants(roots) {
  const parents = ps("-axo", "pid=,ppid=").lines.map((line) => line.trim().split(/\s+/).map(Number));
  const found = new Set(roots);
  for (let size = -1; size !== found.size; ) {
    size = found.size;
    for (const [pid, ppid] of parents) if (found.has(ppid)) found.add(pid);
  }
  return found;
}

/** Processes whose arguments or environment name the throwaway directory, and everything below them. */
function leftovers() {
  // -E adds the environment. Only process ids leave this function.
  const listing = ps("-axEww", "-o", "pid=,command=");
  const marked = listing.lines.filter((line) => line.includes(mark));
  for (const line of marked)
    for (const [, name] of line.matchAll(/\/tmp\/(sfs-\w{6})/g)) ours.add(`/private/tmp/${name}`);
  const named = marked
    .map((line) => Number(line.trim().split(/\s+/)[0]))
    .filter((pid) => pid !== process.pid && pid !== process.ppid && pid !== listing.pid);
  const found = descendants(named);
  found.delete(process.pid);
  return [...found].filter((pid) => alive(pid));
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function kill(pids, signal) {
  for (const pid of pids)
    try {
      process.kill(pid, signal);
    } catch {}
}

async function sweep() {
  const pids = leftovers();
  if (!pids.length) return 0;
  kill(pids, "SIGTERM");
  for (let i = 0; i < 20 && pids.some(alive); i++) await new Promise((done) => setTimeout(done, 50));
  kill(pids.filter(alive), "SIGKILL");
  return pids.length;
}

function exec([file, ...args], cwd, ms) {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { cwd, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    let timedout = false;
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", (data) => (output += data));
    const timer = setTimeout(() => {
      timedout = true;
      leftovers(); // notes the roots while their processes live
      kill(descendants([child.pid]), "SIGKILL");
    }, ms);
    let closing;
    child.on("error", reject);
    child.on("exit", () => {
      // A process left behind may hold the pipes open.
      closing = setTimeout(() => {
        child.stdout.destroy();
        child.stderr.destroy();
      }, 2000);
    });
    child.on("close", (status, signal) => {
      clearTimeout(timer);
      clearTimeout(closing);
      resolve({ output, timedout, exit: status ?? signal });
    });
  });
}

const roots = () => new Set(readdirSync("/private/tmp").filter((name) => name.startsWith("sfs-")).map((name) => `/private/tmp/${name}`));
// The roots that a process of this run names. Another worktree's tests make roots of the same shape.
const ours = new Set();

/** Removes the roots this run made: those its processes named, and new empty ones. Returns how many it removed. */
function removeRoots(before) {
  let removed = 0;
  for (const root of roots()) {
    let mine = ours.has(root);
    try {
      mine ||= !before.has(root) && !readdirSync(root).length;
    } catch {}
    if (!mine) continue;
    rmSync(root, { recursive: true, force: true });
    removed++;
  }
  return removed;
}

// Node prints "ℹ pass 3", Bun prints " 3 pass".
function count(output, word) {
  const found = output.matchAll(new RegExp(`^(?:ℹ ${word} (\\d+)|\\s*(\\d+) ${word}s?)$`, "gm"));
  return [...found].reduce((sum, match) => sum + Number(match[1] ?? match[2]), 0);
}

const load = () => loadavg().map((n) => n.toFixed(2)).join(" ");

async function once(way, dir, limit) {
  const started = new Date().toISOString();
  const results = [];
  let ms = 0;
  for (const command of ways[way](dir)) {
    const t0 = process.hrtime.bigint();
    const result = await exec(command, dir, Math.max(1, limit - ms));
    ms += Number(process.hrtime.bigint() - t0) / 1e6;
    results.push({ command: [basename(command[0]), ...command.slice(1)].join(" "), ...result });
    if (result.timedout) break;
  }
  const output = results.map((r) => `$ ${r.command}\n${r.output}[exit ${r.exit}${r.timedout ? ", time limit" : ""}]\n`).join("");
  return {
    started,
    ms,
    output,
    timedout: results.some((r) => r.timedout),
    exit: results.map((r) => r.exit).join(","),
    pass: count(output, "pass"),
    fail: count(output, "fail"),
    skip: count(output, "skip") + count(output, "skipped"),
    errors: count(output, "error") + count(output, "cancelled"),
  };
}

const clean = (text) => text.replaceAll(`/private${T}`, "$T").replaceAll(T, "$T").replaceAll(join(repo, "."), "<repo>");
const counts = (r) => `pass ${r.pass} fail ${r.fail} skip ${r.skip} errors ${r.errors}`;

await sweep();
for (const name of packages) {
  const dir = join(repo, "packages", name);
  const sets = Object.fromEntries(Object.keys(ways).map((way) => [way, { ms: [], load: [], counts: new Set(), inRow: 0, stopped: 0, done: 0, tried: 0 }]));
  if (resume && existsSync(tsv))
    for (const line of readFileSync(tsv, "utf8").trim().split("\n").slice(1)) {
      const [, pkg, way, kind, , ms, pass, fail, skip, errors, , timedout, , load1] = line.split("\t");
      if (pkg !== name || kind !== "run") continue;
      const set = sets[way];
      set.tried++;
      set.inRow = timedout === "true" ? set.inRow + 1 : 0;
      set.counts.add(counts({ pass, fail, skip, errors }) + (timedout === "true" ? " (time limit)" : ""));
      set.load.push(Number(load1));
      if (timedout !== "true") set.ms.push(Number(ms));
    }
  let limit = 600_000; // until Node's first run gives its time
  const before = load();
  const wanted = () => Object.values(sets).some((set) => set.inRow < 3 && set.tried < runs);
  for (let i = 0; wanted(); i++) {
    for (const way of Object.keys(ways)) {
      const set = sets[way];
      if (set.inRow >= 3 || set.tried >= runs) continue;
      const before = resume || causes ? roots() : undefined;
      const r = await once(way, dir, way === "node" || causes ? 600_000 : limit);
      if (way === "node" && i === 0) limit = Math.max(60_000, 3 * r.ms);
      const stopped = await sweep();
      const removed = resume || causes ? removeRoots(before) : 0;
      if (removed) console.log(`${name} ${way} run ${i}: removed ${removed} /tmp/sfs-* left by the run`);
      const kind = i < warmups ? "warmup" : "run";
      appendFileSync(
        tsv,
        [r.started, name, way, kind, i, r.ms.toFixed(1), r.pass, r.fail, r.skip, r.errors, r.exit, r.timedout, stopped, loadavg()[0].toFixed(2)].join("\t") + "\n",
      );
      set.inRow = r.timedout ? set.inRow + 1 : 0;
      set.stopped = Math.max(set.stopped, stopped);
      const seen = counts(r) + (r.timedout ? " (time limit)" : "");
      // The first run of each distinct result is kept.
      if (!set.counts.has(seen)) {
        const file = join(logs, `${name}-${way}${set.counts.size ? `-${set.counts.size + 1}` : ""}.txt`);
        if (!set.counts.size) for (let n = 2; n < 10; n++) rmSync(join(logs, `${name}-${way}-${n}.txt`), { force: true });
        writeFileSync(file, clean(r.output));
        set.counts.add(seen);
      }
      if (kind === "run") {
        set.tried++;
        set.load.push(loadavg()[0]);
        if (!r.timedout) set.ms.push(r.ms);
      }
    }
  }
  for (const [way, set] of Object.entries(sets)) {
    const ms = set.ms.sort((a, b) => a - b);
    const time =
      set.inRow >= 3
        ? `did not finish in ${(limit / 1000).toFixed(0)} s`
        : `median ${((ms[(ms.length - 1) >> 1] + ms[ms.length >> 1]) / 2).toFixed(0)} ms  min ${ms[0]?.toFixed(0)} ms  runs ${ms.length}`;
    const loads = set.load.length ? `  1-min load ${Math.min(...set.load).toFixed(1)}-${Math.max(...set.load).toFixed(1)}` : "";
    console.log(`== ${name} ${way}  ${time}${loads}  ${[...set.counts].join(" | ")}  most processes stopped after a run ${set.stopped}`);
  }
  console.log(`limit ${(limit / 1000).toFixed(0)} s, load average ${before} -> ${load()}`);
}
