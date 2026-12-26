// node time.mjs <section> <set> <node command...> :: <bun command...>
// Times two commands, alternating them. Each inherits this process's environment and directory.
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync } from "node:fs";
import { loadavg } from "node:os";
import { fileURLToPath } from "node:url";

const [section, set, ...rest] = process.argv.slice(2);
const split = rest.indexOf("::");
const commands = { node: rest.slice(0, split), bun: rest.slice(split + 1) };
const warmups = Number(process.env.WARMUP ?? 3);
const runs = Number(process.env.RUNS ?? 20);

const results = fileURLToPath(new URL("./results/", import.meta.url));
const tsv = `${results}${section}.tsv`;
mkdirSync(results, { recursive: true });
if (!existsSync(tsv)) appendFileSync(tsv, "started\tset\truntime\tkind\trun\tms\texit\tload1\n");

const load = () => loadavg().map((n) => n.toFixed(2)).join(" ");
const seen = Object.fromEntries(Object.keys(commands).map((r) => [r, { ms: [], exits: new Set(), outputs: new Set() }]));
const before = load();
for (let i = 0; i < warmups + runs; i++) {
  for (const [runtime, [file, ...args]] of Object.entries(commands)) {
    const started = new Date().toISOString();
    const t0 = process.hrtime.bigint();
    const child = spawnSync(file, args, { encoding: "utf8", maxBuffer: 2 ** 28 });
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    if (child.error) throw child.error;
    const exit = child.status ?? child.signal;
    const kind = i < warmups ? "warmup" : "run";
    appendFileSync(tsv, [started, set, runtime, kind, i, ms.toFixed(2), exit, loadavg()[0].toFixed(2)].join("\t") + "\n");
    seen[runtime].outputs.add(JSON.stringify([exit, child.stdout, child.stderr]));
    if (kind === "run") {
      seen[runtime].ms.push(ms);
      seen[runtime].exits.add(exit);
    }
  }
}

console.log(`== ${set}`);
for (const [runtime, { ms, exits }] of Object.entries(seen)) {
  ms.sort((a, b) => a - b);
  const median = (ms[(ms.length - 1) >> 1] + ms[ms.length >> 1]) / 2;
  console.log(
    `${runtime.padEnd(4)}  median ${median.toFixed(1)} ms  min ${ms[0].toFixed(1)} ms  runs ${ms.length}  exit ${[...exits].join(",")}`,
  );
}
// Exit code, stdout and stderr of every run, warm-ups included.
const outputs = new Set(Object.values(seen).flatMap((s) => [...s.outputs]));
const [exit, stdout, stderr] = JSON.parse([...outputs][0]);
console.log(
  `output ${outputs.size === 1 ? "same" : `DIFFERS (${outputs.size} distinct)`} on every run: ` +
    `exit ${exit}, stdout ${Buffer.byteLength(stdout)} B, stderr ${Buffer.byteLength(stderr)} B`,
);
console.log(`load average ${before} -> ${load()}`);
