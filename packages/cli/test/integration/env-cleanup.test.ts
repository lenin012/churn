// What the teardown of `env.ts` leaves behind, seen from outside: each fixture is a test file of its own.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

const dir = mkdtempSync("/tmp/sfc-");
after(() => rmSync(dir, { recursive: true, force: true }));

const url = (name: string) => JSON.stringify(new URL(name, import.meta.url).href);

interface Report {
  root: string;
  pids?: number[];
  /** Where the recording `hc` writes. */
  log?: string;
}

/** Runs a test file that loads `env.ts` and then `body`, and returns what the body reported. */
function fixture(name: string, body: string): Report {
  const file = join(dir, `${name}.test.mts`);
  const report = join(dir, `${name}.json`);
  writeFileSync(file, `
    import { agentRunning, makeRepo, processes, root, started, until } from ${url("../env.ts")};
    import { foremanFactory } from ${url("../foreman-factory.ts")};
    import { spawn, spawnSync } from "node:child_process";
    import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
    import { delimiter, join } from "node:path";
    import { test } from "node:test";
    const report = (found) => writeFileSync(${JSON.stringify(report)}, JSON.stringify({ root, ...found }));
    ${body}
  `);
  // With it, the child would report to this run instead of running its tests by itself.
  const { NODE_TEST_CONTEXT: _, ...env } = process.env;
  const result = spawnSync(process.execPath, ["--test", file], { env, encoding: "utf8", timeout: 240_000 });
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  return JSON.parse(readFileSync(report, "utf8"));
}

const alive = (pid: number) => spawnSync("kill", ["-0", String(pid)]).status === 0;

async function ended(pids: number[]) {
  for (const deadline = Date.now() + 10_000; pids.some(alive) && Date.now() < deadline;) await sleep(50);
  assert.deepEqual(pids.filter(alive), []);
}

test("a file that uses no terminal calls no hc", { timeout: 300_000 }, () => {
  const { root, log } = fixture("none", `
    const bin = join(root, "bin");
    mkdirSync(bin);
    const log = join(${JSON.stringify(dir)}, "hc.log");
    writeFileSync(join(bin, "hc"), '#!/bin/sh\\necho "$@" >> ' + log + '\\n');
    chmodSync(join(bin, "hc"), 0o755);
    process.env.PATH = bin + delimiter + process.env.PATH;
    test("nothing", () => report({ log }));
  `);
  assert.equal(existsSync(log!), false, existsSync(log!) ? readFileSync(log!, "utf8") : "");
  assert.equal(existsSync(root), false);
});

test("a terminal started only through the CLI ends with its server", { timeout: 300_000 }, async () => {
  const { root, pids } = fixture("cli", `
    makeRepo(foremanFactory());
    const ps = (field, pid) => spawnSync("ps", ["-o", field + "=", "-p", String(pid)], { encoding: "utf8" }).stdout.trim();
    test("a worker", async () => {
      const { runDir } = started("implementer", "kept", "sleep 600");
      await until(agentRunning(runDir), "the agent");
      const worker = processes(runDir).map(Number);
      // What runs the terminal: the parents of the worker's processes, up to the server, which has no parent of its own.
      const above = new Set();
      for (const pid of worker) {
        for (let up = Number(ps("ppid", pid)); up > 1; up = Number(ps("ppid", up))) {
          if (!worker.includes(up)) above.add(up);
        }
      }
      const commands = [...above].map((pid) => ps("command", pid));
      if (!commands.some((command) => /\\bhc\\b/.test(command))) throw new Error("no hc above the worker: " + commands);
      report({ pids: [...worker, ...above] });
    });
  `);
  await ended(pids!);
  assert.equal(existsSync(root), false);
});

test("a detached process that works inside the root is stopped", { timeout: 300_000 }, async () => {
  const { root, pids } = fixture("detached", `
    test("a straggler", () => {
      const work = join(root, "work");
      mkdirSync(work);
      const child = spawn("sleep", ["600"], { cwd: work, detached: true, stdio: "ignore" });
      child.unref();
      report({ pids: [child.pid] });
    });
  `);
  await ended(pids!);
  assert.equal(existsSync(root), false);
});
