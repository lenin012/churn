// node tests.mjs <node> <bun> [package...]
// Runs each package's tests three ways, alternating them, and stops what each run leaves behind.
// Each run inherits this process's environment; T names the throwaway directory.
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, globSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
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
const tsv = join(here, "results/tests-small.tsv");
const logs = join(here, "results/tests-small");
mkdirSync(logs, { recursive: true });
if (!existsSync(tsv))
  appendFileSync(tsv, "started\tpackage\tway\tkind\trun\tms\tpass\tfail\tskip\terrors\texit\ttimedout\tstopped\tload1\n");

const ways = {
  node: () => [[node, "--import", "tsx", "--test", "test/**/*.test.ts"]],
  "bun-test": () => [[bun, "test"]],
  "bun-file": (dir) => globSync("test/**/*.test.ts", { cwd: dir }).sort().map((file) => [bun, file]),
};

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
  const named = listing.lines
    .filter((line) => line.includes(mark))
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
  const sets = Object.fromEntries(Object.keys(ways).map((way) => [way, { ms: [], counts: new Set(), inRow: 0, stopped: 0 }]));
  let limit = 600_000; // until Node's first run gives its time
  const before = load();
  for (let i = 0; i < warmups + runs; i++) {
    for (const way of Object.keys(ways)) {
      const set = sets[way];
      if (set.inRow >= 3) continue;
      const r = await once(way, dir, way === "node" ? 600_000 : limit);
      if (way === "node" && i === 0) limit = Math.max(60_000, 3 * r.ms);
      const stopped = await sweep();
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
      if (kind === "run" && !r.timedout) set.ms.push(r.ms);
    }
  }
  for (const [way, set] of Object.entries(sets)) {
    const ms = set.ms.sort((a, b) => a - b);
    const time =
      set.inRow >= 3
        ? `did not finish in ${(limit / 1000).toFixed(0)} s`
        : `median ${((ms[(ms.length - 1) >> 1] + ms[ms.length >> 1]) / 2).toFixed(0)} ms  min ${ms[0]?.toFixed(0)} ms  runs ${ms.length}`;
    console.log(`== ${name} ${way}  ${time}  ${[...set.counts].join(" | ")}  most processes stopped after a run ${set.stopped}`);
  }
  console.log(`limit ${(limit / 1000).toFixed(0)} s, load average ${before} -> ${load()}`);
}
