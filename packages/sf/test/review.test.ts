import { finished, git, json, makeRepo, repo, root, start, started, TEST_LIMIT_MS, worker } from "./env.ts";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { statePaths } from "@sf/journal";
import { latestReview, openDb } from "../src/db.ts";
import { changeId } from "../src/review.ts";
import { foremanWorker } from "./foreman-factory.ts";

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
x-sf:
  id: t
  account: personal
  merge:
    target: dev
  checks:
    fixed: { run: "test -e fixed" }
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
      x-sf: { checks: [fixed] }
      to: review
    review:
      worker: reviewer
      prompt: Review.
      to:
        - stage: work
          when: Changes.
          x-sf: { outcomes: [changes_requested] }
        - stage: end
          when: Approved.
          x-sf: { outcomes: [approve] }
`,
  ".factory/workers/foreman/worker.md": foremanWorker,
  ".factory/workers/planner/worker.md": worker("spec"),
  ".factory/workers/implementer/worker.md": worker("implement"),
  ".factory/workers/reviewer/worker.md": worker("review"),
});
// The target differs from main, so that a diff against main would show this file.
git(repo, "switch", "-q", "-c", "dev");
writeFileSync(join(repo, "only-on-dev"), "dev\n");
git(repo, "add", ".");
git(repo, "commit", "-q", "-m", "dev");
git(repo, "switch", "-q", "main");
// v0.1 takes only the default branch as the target.
git(repo, "config", "worktrunk.default-branch", "dev");

const database = () => openDb(statePaths(process.env, "t").db);
const rows = (sql: string) => {
  const db = database();
  try {
    return db.prepare(sql).all().map((row) => ({ ...row }));
  } finally {
    db.close();
  }
};
const review = () => {
  const db = database();
  try {
    return latestReview(db, "t/change");
  } finally {
    db.close();
  }
};
const ledger = () => [
  rows("SELECT * FROM proofs ORDER BY rowid"),
  rows("SELECT * FROM check_passes ORDER BY rowid"),
];

async function run(role: string, script: string) {
  const { terminal, runDir } = started(role, "change", `stub ${role}:\n${script}`);
  await finished(terminal);
  return runDir;
}
const taskOf = (runDir: string) => {
  const { id } = json(runDir, "attempt.json");
  return rows(`SELECT tasks.state, head_commit, outcome, result FROM attempts JOIN tasks USING (task_id) WHERE attempt_id = '${id}'`)[0]!;
};

test("a review reads the goal, the plan, and the whole diff, and records its verdict", { timeout: TEST_LIMIT_MS }, async () => {
  await run("planner", "say 1. Add two files.\\nOUTCOME: done");
  await run("implementer", "write fixed yes\nwrite one.txt ``` first hunk\nsay OUTCOME: done");
  const last = await run("implementer", "write two.txt second hunk\nsay OUTCOME: done");
  const worktree: string = json(last, "attempt.json").worktree;
  const head = git(worktree, "rev-parse", "HEAD");
  assert.equal(git(worktree, "rev-list", "--count", "dev..HEAD"), "2");
  const before = ledger();

  const approved = await run("reviewer", "say Fine.\\nOUTCOME: approve");
  const brief = readFileSync(join(approved, "brief.md"), "utf8");
  assert.match(brief, /\n## Goal\n\n# Work on change\n/);
  assert.match(brief, /\n## Plan\n\n1\. Add two files\.\n/);
  assert.match(brief, /\n````diff\ndiff --git /);
  for (const added of ["+yes", "+``` first hunk", "+second hunk"]) assert.ok(brief.includes(`\n${added}\n`), added);
  assert.doesNotMatch(brief, /only-on-dev|COMMIT/);
  assert.match(brief, /`OUTCOME: approve`, `OUTCOME: changes_requested`, `OUTCOME: needs_input`, `OUTCOME: failed`\./);

  const record = json(approved, "attempt.json");
  assert.deepEqual(record.checks, []);
  assert.deepEqual(Object.keys(record.review.outcomes), ["approve", "changes_requested", "needs_input", "failed"]);
  assert.equal(record.review.change, changeId(worktree, "dev"));
  assert.deepEqual(taskOf(approved), { state: "passed", head_commit: null, outcome: "approve", result: "reported" });
  assert.deepEqual(review(), { attemptId: record.id, outcome: "approve", change: record.review.change });

  const changes = await run("reviewer", "say two.txt:1 is wrong.\\nOUTCOME: changes_requested");
  assert.equal(taskOf(changes).state, "passed");
  assert.equal(review()!.outcome, "changes_requested");

  // Neither of these completes a review, so the verdict before them stays.
  const done = await run("reviewer", "say OUTCOME: done");
  assert.deepEqual(taskOf(done), { state: "failed", head_commit: null, outcome: null, result: "no_report" });
  assert.equal(review()!.attemptId, json(changes, "attempt.json").id);

  assert.equal(git(worktree, "rev-parse", "HEAD"), head);
  assert.deepEqual(ledger(), before);

  const wrote = await run("reviewer", "write sneaky x\nsay OUTCOME: approve");
  assert.equal(taskOf(wrote).state, "failed");
  assert.equal(review()!.attemptId, json(changes, "attempt.json").id);
  assert.equal(git(worktree, "rev-parse", "HEAD"), head);
  assert.deepEqual(ledger(), before);

  const refused = start("reviewer", "change", "stub reviewer:\nsay OUTCOME: approve");
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /its worktree has uncommitted changes/);
});

test("a change keeps its identity through a clean rebase only", () => {
  const dir = mkdtempSync(join(root, "id-"));
  const commit = (message: string) => {
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", message);
  };
  const write = (name: string, text: string | Buffer) => writeFileSync(join(dir, name), text);
  const lines = Array.from({ length: 20 }, (_, i) => `line ${i}`);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "test");
  git(dir, "config", "user.email", "test@example.invalid");
  git(dir, "config", "commit.gpgsign", "false");
  write("text", `${lines.join("\n")}\n`);
  write("binary", Buffer.from([0, 1, 2]));
  commit("base");
  git(dir, "switch", "-q", "-c", "work");
  assert.equal(changeId(dir, "main"), "");

  write("text", `${lines.with(15, "changed").join("\n")}\n`);
  commit("change");
  const first = changeId(dir, "main");
  assert.match(first, /^[0-9a-f]{40}$/);

  // The target adds lines far above the change, which moves its line numbers.
  git(dir, "switch", "-q", "main");
  write("text", `new\nnew\n${lines.join("\n")}\n`);
  commit("target moves");
  git(dir, "switch", "-q", "work");
  git(dir, "rebase", "-q", "main");
  assert.equal(changeId(dir, "main"), first);

  const seen = new Set([first]);
  const differs = (what: string) => {
    commit(what);
    const id = changeId(dir, "main");
    assert.ok(!seen.has(id), what);
    seen.add(id);
  };
  write("text", readFileSync(join(dir, "text"), "utf8").replace("changed", "changed "));
  differs("whitespace");
  chmodSync(join(dir, "text"), 0o755);
  differs("file mode");
  write("binary", Buffer.from([0, 1, 3]));
  differs("binary");
  write("binary", Buffer.from([0, 1, 4]));
  differs("binary again");
});
