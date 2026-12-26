// Profiles the chosen files one run at a time: three times baseline then hooked, and summarises the chosen test.
//   node spikes/sf-tests/run-pairs.mjs <results-dir> [file-name ...]
// A pair is contaminated, and run once more, when a run fails or the mean 1-minute load of one run of the pair is
// more than 25 % above that of the other. Both pairs stay in the results.
import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chosen } from "./chosen.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");
const [results, ...names] = process.argv.slice(2);
if (!results) throw new Error("usage: run-pairs.mjs <results-dir> [state queue conflict]");
mkdirSync(results, { recursive: true });
const log = (text) => {
  console.log(text);
  appendFileSync(join(results, "runs.log"), `${text}\n`);
};

function once(name, mode) {
  const args = [join(here, "profile-file.mjs"), mode, `packages/sf/test/${name}.test.ts`];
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

const all = [];
for (const name of names.length ? names : Object.keys(chosen)) {
  let extra = 0;
  for (let pair = 1; pair <= 3 + extra; pair++) {
    const runs = ["baseline", "hooked"].map((mode) => ({ pair, ...once(name, mode) }));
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
