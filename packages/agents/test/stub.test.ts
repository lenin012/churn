import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { stubAdapter } from "../src/index.ts";
import { sandbox } from "./helpers.ts";

async function run(body: string, attemptId = "o/implement/1") {
  const dir = mkdtempSync(join(tmpdir(), "sf-agents-"));
  const sf = join(dir, "sf");
  writeFileSync(sf, `#!/bin/sh\nprintf '%s\\n' "$*" >> '${dir}/sf.args'\n[ "$1" != answer ]\n`);
  chmodSync(sf, 0o755);
  const brief = join(dir, "brief.md");
  writeFileSync(brief, `# Attempt ${attemptId}\n\n${body}\n\n## Report\n\nwrite task.txt no\n`);
  const { request } = sandbox({} as never);
  const { argv } = await stubAdapter.prepare({ ...request, briefPath: brief, sfPath: sf });
  const { status } = spawnSync(argv[0]!, argv.slice(1), { cwd: dir });
  const read = (name: string) => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), "utf8") : undefined);
  return { status, read };
}

test("carries out the lines after stub:", async () => {
  const { status, read } = await run("Do it.\n\nstub:\nwrite a/b.txt hello there\nsleep 0\nreport done All good.\nexit 3");
  assert.equal(status, 3);
  assert.equal(read("a/b.txt"), "hello there\n");
  assert.equal(read("sf.args"), "report o/implement/1 done --summary All good.\n");
  assert.equal(read("task.txt"), undefined);
});

test("ends without a report when the body has no script", async () => {
  const { status, read } = await run("Just words.");
  assert.equal(status, 0);
  assert.equal(read("sf.args"), undefined);
});

const perStage = `stub:
report failed Fallback.
stub implement:
report done Changed it.
stub implement/2:
report done Fixed it.
stub review:
report approve Looks right.`;

test("picks the most specific script for the role and attempt", async () => {
  for (const [attemptId, outcome, text] of [
    ["o/implement/1", "done", "Changed it."],
    ["o/implement/2", "done", "Fixed it."],
    ["o/review/1", "approve", "Looks right."],
    ["o/plan/1", "failed", "Fallback."],
  ] as const) {
    const { status, read } = await run(perStage, attemptId);
    assert.equal(status, 0);
    assert.equal(read("sf.args"), `report ${attemptId} ${outcome} --summary ${text}\n`);
  }
});

test("runs sf with the arguments and goes on when it fails", async () => {
  const { status, read } = await run("stub:\nsf answer sf-1 approve\nsf ls\nwrite after.txt yes");
  assert.equal(status, 0);
  assert.equal(read("sf.args"), "answer sf-1 approve\nls\n");
  assert.equal(read("after.txt"), "yes\n");
});
