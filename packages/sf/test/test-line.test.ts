import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { type Check, runCheck } from "../src/checks.ts";
import { root, TEST_LIMIT_MS, until } from "./env.ts";

const check = (run: string): Check => ({ name: "line", run, required: true, timeoutMinutes: 1 });

function place(name: string) {
  const dir = join(root, name);
  mkdirSync(dir);
  return { dir, log: join(dir, "line.log"), marker: join(dir, "ran") };
}

/** Holds this thread, so that a command that did not wait would have the time to run. */
const block = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);

test("the command begins only after onStart, in the group that onStart was given", { timeout: TEST_LIMIT_MS }, async () => {
  const { dir, log, marker } = place("gate");
  let pid = 0;
  const result = await runCheck(check("echo $$ > ran"), dir, log, process.env, {
    quiet: true,
    onStart: (started) => {
      block();
      assert.equal(existsSync(marker), false);
      // Throws if there is no such process group.
      process.kill(-started, 0);
      pid = started;
    },
  });
  assert.equal(result.passed, true);
  assert.equal(result.command, "echo $$ > ran");
  assert.equal(Number(readFileSync(marker, "utf8")), pid);
});

test("a gated command keeps its arguments, output, and exit status", { timeout: TEST_LIMIT_MS }, async () => {
  const { dir, log } = place("args");
  const run = "f() { printf '<%s>\\n' \"$@\"; echo oops >&2; return 3; }; f\n";
  const result = await runCheck({ ...check("false"), runFiles: { files: "*", run } }, dir, log, process.env, {
    files: ["a b", "c  $d"],
    header: "head\n",
    quiet: true,
    onStart: () => {},
  });
  assert.equal(result.exitCode, 3);
  assert.equal(result.passed, false);
  assert.equal(result.command, run);
  // The two streams are two pipes, so their order in the log is not fixed.
  assert.deepEqual(readFileSync(log, "utf8").split("\n").sort(), ["", "<a b>", "<c  $d>", "head", "oops"]);
});

test("a command whose onStart throws never runs", { timeout: TEST_LIMIT_MS }, async () => {
  const { dir, log, marker } = place("throws");
  const onStart = () => {
    throw new Error("no record");
  };
  await assert.rejects(runCheck(check("touch ran"), dir, log, process.env, { onStart }), /no record/);
  assert.equal(existsSync(marker), false);
});

test("a command never runs if its runner is killed before it is released", { timeout: TEST_LIMIT_MS }, async () => {
  const { dir, log, marker } = place("killed");
  const script = `
    import { writeFileSync } from "node:fs";
    import { runCheck } from ${JSON.stringify(new URL("../src/checks.ts", import.meta.url).href)};
    await runCheck(${JSON.stringify(check("touch ran"))}, ${JSON.stringify(dir)}, ${JSON.stringify(log)}, process.env, {
      onStart: (pid) => {
        writeFileSync(${JSON.stringify(join(dir, "pid"))}, String(pid));
        process.kill(process.pid, "SIGKILL");
      },
    });
  `;
  const runner = spawnSync(process.execPath, ["--input-type=module", "-e", script], { cwd: root, encoding: "utf8" });
  assert.equal(runner.signal, "SIGKILL", runner.stderr);
  const pid = Number(readFileSync(join(dir, "pid"), "utf8"));
  await until(() => {
    try {
      process.kill(pid, 0);
      return false;
    } catch {
      return true;
    }
  }, "the gated shell to end");
  assert.equal(existsSync(marker), false);
});
