import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { setTimeout } from "node:timers/promises";
import { stubAdapter } from "../../src/index.ts";
import { sandbox } from "../helpers.ts";

async function setup(body: string, attemptId = "o/implement/1") {
  const dir = mkdtempSync(join(tmpdir(), "churn-agents-"));
  const churn = join(dir, "churn");
  writeFileSync(churn, `#!/bin/sh\nprintf '%s\\n' "$*" >> '${dir}/churn.args'\n[ "$1" != answer ]\n`);
  chmodSync(churn, 0o755);
  const brief = join(dir, "brief.md");
  writeFileSync(brief, `# Attempt ${attemptId}\n\n${body}\n\n## Report\n\nwrite task.txt no\n`);
  const { request } = sandbox({} as never);
  const { argv } = await stubAdapter.prepare({ ...request, runDir: dir, briefPath: brief });
  const env = { ...process.env, PATH: `${dir}${delimiter}${process.env.PATH}` };
  const read = (name: string) => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), "utf8") : undefined);
  return { dir, argv, env, read };
}

async function run(body: string, attemptId?: string) {
  const { dir, argv, env, read } = await setup(body, attemptId);
  const { status, stdout } = spawnSync(argv[0]!, argv.slice(1), { cwd: dir, env, encoding: "utf8" });
  const messages = () => read("transcript.jsonl")?.trim().split("\n").map((line) => JSON.parse(line).message.content[0].text);
  return { status, read, stdout, messages };
}

test("carries out the lines after stub:", async () => {
  const { status, read, stdout, messages } = await run(
    "Do it.\n\nstub:\nwrite a/b.txt hello there\nsleep 0\nstatus working\nsay All good.\\nOUTCOME: done\nexit 3",
  );
  assert.equal(status, 3);
  assert.equal(read("a/b.txt"), "hello there\n");
  assert.equal(stdout, "\x1b]7501;state=working\x1b\\");
  assert.deepEqual(messages(), ["All good.\nOUTCOME: done"]);
  assert.equal(read("task.txt"), undefined);
});

test("wait blocks until the path exists, then goes on", async () => {
  const { dir, argv, env, read } = await setup("stub:\nstatus working\nwait go\nwrite after.txt yes");
  const child = spawn(argv[0]!, argv.slice(1), { cwd: dir, env, stdio: ["ignore", "pipe", "inherit"], timeout: 10_000 });
  const reported = once(child.stdout, "data");
  const closed = once(child, "close");
  try {
    // A child that ends without a word fails the assertion, and does not hang the test.
    const [chunk] = await Promise.race([reported, closed]);
    assert.equal(String(chunk), "\x1b]7501;state=working\x1b\\");
    await setTimeout(200);
    assert.equal(child.exitCode, null);
    assert.equal(read("after.txt"), undefined);
    writeFileSync(join(dir, "go"), "");
    const [status] = await closed;
    assert.equal(status, 0);
    assert.equal(read("after.txt"), "yes\n");
  } finally {
    child.kill();
  }
});

test("more adds a line to the last message, with its usage", async () => {
  const { status, read } = await run("stub:\nusage 1 2 3 4\nsay A\nmore B");
  assert.equal(status, 0);
  const [first, second] = read("transcript.jsonl")!.trim().split("\n").map((line) => JSON.parse(line).message);
  assert.equal(second.id, first.id);
  assert.deepEqual([first.content[0].text, second.content[0].text], ["A", "B"]);
  const usage = { input_tokens: 1, cache_read_input_tokens: 2, cache_creation_input_tokens: 3, output_tokens: 4 };
  assert.deepEqual([first.usage, second.usage], [usage, usage]);
});

test("says nothing when the body has no script", async () => {
  const { status, messages } = await run("Just words.");
  assert.equal(status, 0);
  assert.equal(messages(), undefined);
});

const perStage = `stub:
say Fallback.
stub implement:
say Changed it.
stub implement/2:
say Fixed it.
stub review:
say Looks right.`;

test("picks the most specific script for the role and attempt", async () => {
  for (const [attemptId, text] of [
    ["o/implement/1", "Changed it."],
    ["o/implement/2", "Fixed it."],
    ["o/review/1", "Looks right."],
    ["o/plan/1", "Fallback."],
  ] as const) {
    const { status, messages } = await run(perStage, attemptId);
    assert.equal(status, 0);
    assert.deepEqual(messages(), [text]);
  }
});

test("runs churn with the arguments and goes on when it fails", async () => {
  const { status, read } = await run("stub:\nchurn answer churn-1 approve\nchurn ls\nwrite after.txt yes");
  assert.equal(status, 0);
  assert.equal(read("churn.args"), "answer churn-1 approve\nls\n");
  assert.equal(read("after.txt"), "yes\n");
});
