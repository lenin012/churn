// Runs shared-costs.ts several times, one at a time, with and without an `sf start` before the cleanup.
//   node spikes/sf-tests/shared-costs.mjs [rounds]
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import os from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const pkg = resolve(here, "../../packages/sf");
const rounds = Number(process.argv[2] ?? 3);

for (let round = 1; round <= rounds; round++) {
  for (const start of ["yes", "no"]) {
    const root = realpathSync(mkdtempSync("/tmp/sfp-"));
    const env = { ...process.env };
    for (const name of Object.keys(env)) if (/^(HC_|SF_|XDG_|GIT_TRACE|PROF_)/.test(name) || name === "NODE_OPTIONS" || name === "NODE_TEST_CONTEXT") delete env[name];
    mkdirSync(join(root, "h"));
    Object.assign(env, {
      HOME: join(root, "h"),
      SF_STATE_DIR: join(root, "state"),
      SF_CONFIG_DIR: join(root, "config"),
      HC_SESSION: `sfp${randomBytes(3).toString("hex")}`,
      PATH: [dirname(process.execPath), ...env.PATH.split(delimiter).filter((p) => !p.includes("software-factories/bin"))].join(delimiter),
      COSTS_START: start,
    });
    const load = os.loadavg()[0].toFixed(1);
    const t = performance.now();
    const { stdout, stderr, status } = spawnSync(process.execPath, ["--import", "tsx", "--test", join(here, "shared-costs.ts")], { cwd: pkg, env, encoding: "utf8" });
    const elapsed = Math.round(performance.now() - t);
    rmSync(root, { recursive: true, force: true });
    const costs = /COSTS (\{.*\})/.exec(stdout)?.[1];
    console.log(`round ${round} start=${start} exit ${status} elapsed ${elapsed} ms load before ${load} after ${os.loadavg()[0].toFixed(1)}`);
    console.log(costs ?? stdout + stderr);
  }
}
