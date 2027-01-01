import { finished, git, json, makeRepo, PROJECT_STATE_DIR, repo, started, TEST_LIMIT_MS, worker } from "../env.ts";
import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { openDb } from "../../src/db.ts";

makeRepo({
  ".factory/factory.yaml": `schemaVersion: "0.2.0"
name: test
description: A factory for tests.
codeForges: [github]
repositories:
  - owner: example
    name: test
workerDefaults:
  harness:
    type: stub
    model: none
x-churn:
  id: t
  account: personal
  merge:
    target: main
  limits:
    attempts: 3
  checks:
    typecheck: { run: "true" }
blueprint:
  worker: foreman
  start:
    to: plan
  stages:
    plan:
      worker: planner
      prompt: Plan.
      to: work
    work:
      worker: implementer
      prompt: Do the work.
      x-churn: { checks: [typecheck] }
      to: review
    review:
      worker: reviewer
      prompt: Review.
      to:
        - stage: work
          when: Changes.
          x-churn: { outcomes: [changes_requested] }
        - stage: end
          when: Approved.
          x-churn: { outcomes: [approve] }
`,
  ".factory/workers/foreman/worker.md": worker("foreman"),
  ".factory/workers/planner/worker.md": worker("spec"),
  ".factory/workers/implementer/worker.md": worker("implement"),
  ".factory/workers/reviewer/worker.md": worker("review"),
});

const options = { timeout: TEST_LIMIT_MS };
const rows = (sql: string) => {
  const db = openDb(join(PROJECT_STATE_DIR, "churn.sqlite"));
  try {
    return db.prepare(sql).all().map((row) => ({ ...row }) as Record<string, string>);
  } finally {
    db.close();
  }
};

/** Runs one attempt to its end and returns its records. */
async function run(role: string, order: string, script: string) {
  const { terminal, runDir } = started(role, order, script);
  await finished(terminal);
  return {
    runDir,
    record: json(runDir, "attempt.json"),
    result: json(runDir, "attempt-result.json"),
    brief: readFileSync(join(runDir, "brief.md"), "utf8"),
  };
}

const step = (file: string, tokens: number | string = 1000) =>
  `write ${file} yes\nusage ${tokens}\nsay PLAN-OR-REPORT of ${file}.\\nCOMMIT: feat: write ${file}\\nOUTCOME: done`;
const plan = "usage 1000\nsay Step 1, then step 2.\\nOUTCOME: done";
const sessionOf = (id: string) => rows(`SELECT session_id FROM attempts WHERE attempt_id = '${id}'`)[0]!.session_id;

const usageOf = (id: string) =>
  rows(`SELECT input_tokens, cache_read_tokens, cache_creation_tokens, output_tokens, refused_calls, resumed
    FROM attempts WHERE attempt_id = '${id}'`)[0];
const used = (
  input: number | null,
  read: number | null,
  creation: number | null,
  output: number | null,
  refused: number,
  resumed: number,
) => ({
  input_tokens: input,
  cache_read_tokens: read,
  cache_creation_tokens: creation,
  output_tokens: output,
  refused_calls: refused,
  resumed,
});

test("a second step runs in the session of the first, as a new attempt", options, async () => {
  const planned = await run("planner", "warm", plan);
  const work = "deny git push\nusage 100 2000 300 40\nsay Working.\nmore Still working.";
  const first = await run("implementer", "warm", `write a yes\n${work}\n${step("a", "10 20 30 4").replace("write a yes\n", "")}`);
  assert.equal(first.record.resumes, undefined);
  assert.deepEqual(usageOf(first.record.id), used(110, 2020, 330, 44, 1, 0));
  assert.notEqual(sessionOf(first.record.id), sessionOf(planned.record.id));

  const second = await run("implementer", "warm", step("b", "5 6 7 8"));
  assert.deepEqual(usageOf(second.record.id), used(5, 6, 7, 8, 0, 1));
  assert.equal(second.record.resumes, first.record.id);
  assert.equal(sessionOf(second.record.id), sessionOf(first.record.id));
  for (const { record } of [first, second]) {
    assert.equal(record.harness, "stub");
    assert.deepEqual(rows(`SELECT harness FROM attempts WHERE attempt_id = '${record.id}'`), [{ harness: "stub" }]);
  }
  assert.equal(second.record.worktree, first.record.worktree);
  assert.equal(second.record.transcriptPath, first.record.transcriptPath);
  assert.ok(second.record.transcriptOffset > 0);
  assert.notEqual(second.runDir, first.runDir);
  assert.doesNotMatch(second.brief, /The work so far/);
  assert.equal(second.result.result, "reported");
  assert.match(second.result.summary, /of b\./);
  assert.match(git(second.record.worktree, "log", "--format=%s", "main..HEAD"), /.+\n.+/);
  const proofs = rows(`SELECT name, passed FROM proofs WHERE attempt_id = '${second.record.id}'`);
  assert.deepEqual(proofs, [{ name: "typecheck", passed: 1 }]);

  // The report of the step before stays in the transcript and is not this attempt's.
  const silent = await run("implementer", "warm", "status working\nsleep 1\nwrite c yes");
  assert.equal(silent.record.resumes, second.record.id);
  assert.equal(silent.result.result, "no_report");
  assert.deepEqual(usageOf(silent.record.id), used(null, null, null, null, 0, 1));

  const after = await run("implementer", "warm", step("d"));
  assert.equal(after.record.resumes, undefined);
  assert.notEqual(sessionOf(after.record.id), sessionOf(silent.record.id));
});

test("a step stores what the session's totals gained, by model, or else a lower bound", options, async () => {
  const provenance = (id: string) => {
    const [row] = rows(`SELECT input_tokens, output_tokens, tokens_lower_bound, model_parts
      FROM attempts WHERE attempt_id = '${id}'`);
    return { ...row, model_parts: row!.model_parts === null ? null : JSON.parse(row!.model_parts!) };
  };
  const part = (model: string, input: number, output: number, fiveMinutes: number) => ({
    model,
    tokens: { input, cacheRead: 0, cacheCreation: 0, output },
    cacheLifetimes: { fiveMinutes, oneHour: 0 },
  });
  const costed = (file: string, main: number[], helper: number[]) =>
    `${step(file, "10 0 0 4")}\ncost ${JSON.stringify({ "claude-haiku-stub": main, "claude-helper": helper })}`;
  await run("planner", "costed", plan);

  const first = await run("implementer", "costed", costed("a", [100, 0, 0, 40, 0], [7, 0, 0, 3, 0]));
  assert.deepEqual(provenance(first.record.id), {
    input_tokens: 107, output_tokens: 43, tokens_lower_bound: 0,
    model_parts: [part("claude-haiku-stub", 100, 40, 0), part("claude-helper", 7, 3, 0)],
  });

  const second = await run("implementer", "costed", costed("b", [150, 0, 0, 60, 0], [9, 0, 0, 4, 0]));
  assert.equal(second.record.resumes, first.record.id);
  assert.deepEqual(provenance(second.record.id), {
    input_tokens: 52, output_tokens: 21, tokens_lower_bound: 0,
    model_parts: [part("claude-haiku-stub", 50, 20, 0), part("claude-helper", 2, 1, 0)],
  });

  const third = await run("implementer", "costed", step("c", "10 0 0 4"));
  assert.deepEqual(provenance(third.record.id), {
    input_tokens: 10, output_tokens: 4, tokens_lower_bound: 1, model_parts: null,
  });
});

test("a step after a failed, full, slow or lost session starts cold with the plan and the commits", options, async () => {
  await run("planner", "cold", plan);
  await run("implementer", "cold", step("a", 160_000));
  const full = await run("implementer", "cold", step("b"));
  assert.equal(full.record.resumes, undefined);
  assert.match(full.brief, /## The work so far[\s\S]+^- \w+ .+$/m);
  assert.match(full.brief, /Step 1, then step 2\./);

  const db = openDb(join(PROJECT_STATE_DIR, "churn.sqlite"));
  db.prepare("UPDATE attempts SET started_at = ? WHERE attempt_id = ?")
    .run(new Date(Date.now() - 50 * 60_000).toISOString(), full.record.id);
  db.close();
  const slow = await run("implementer", "cold", step("c"));
  assert.equal(slow.record.resumes, undefined);

  rmSync(slow.record.transcriptPath);
  const lost = await run("implementer", "cold", step("d"));
  assert.equal(lost.record.resumes, undefined);

  await run("implementer", "cold", "usage 1000\nsay No.\\nOUTCOME: failed");
  assert.equal((await run("implementer", "cold", step("e"))).record.resumes, undefined);
});

test("a changed definition starts cold, and a reviewer always does", options, async () => {
  await run("implementer", "changed", step("a"));
  writeFileSync(join(repo, ".factory/workers/implementer/worker.md"), `${worker("implement")}More.\n`);
  git(repo, "commit", "-qam", "change the role");
  const changed = await run("implementer", "changed", step("b"));
  assert.equal(changed.record.resumes, undefined);

  const review = await run("reviewer", "changed", "usage 1000\nsay OUTCOME: approve");
  assert.equal(review.record.resumes, undefined);
  assert.notEqual(review.record.transcriptPath, changed.record.transcriptPath);
});
