import assert from "node:assert/strict";
import { test } from "node:test";
import { renderBrief } from "@churn/journal";
import { openDb, previousAttempt } from "../../src/db.ts";
import { unfinishedRetrySection } from "../../src/start-unfinished.ts";

function setup() {
  const db = openDb(":memory:");
  db.exec(`INSERT INTO orders (order_id, factory, repo, slug, title, goal, state, branch, definition_hash, created_at, updated_at)
    VALUES ('order', 'factory', '/repo', 'order', 'title', 'goal', 'open', 'branch', 'hash', 'at', 'at');
    INSERT INTO tasks (task_id, order_id, n, role, brief, state, checks, created_at, updated_at) VALUES
    ('task', 'order', 1, 'implementer', 'brief', 'running', '[]', 'at', 'at'),
    ('other', 'order', 2, 'implementer', 'brief', 'running', '[]', 'at', 'at')`);
  const insert = db.prepare(`INSERT INTO attempts
    (attempt_id, order_id, task_id, starter_pid, run_dir, result, outcome, summary, minutes, started_at, ended_at, stopped_by)
    VALUES (?, 'order', ?, 1, '/run', ?, ?, ?, 1, 'at', ?, ?)`);
  const add = (id: string, { task = "task", result = "reported", outcome = "failed", summary = null as string | null,
    endedAt = "at" as string | null } = {}) => {
    insert.run(id, task, result, outcome, summary, endedAt, result === "stopped" ? "hold" : null);
  };
  const body = (dirty = true) => unfinishedRetrySection(db, "retry", dirty, "codex").body;
  return { db, add, body };
}

test("a retry brief quotes the failed attempt and asks to continue its work", () => {
  const { db, add, body } = setup();
  add("first", { summary: "Stored work summary" });
  add("retry", { result: "running" });
  const brief = renderBrief({ attemptId: "retry", sections: { unfinished: body() } });
  assert.match(brief, /## Continue the unfinished work/);
  assert.match(brief, /`first` reported `failed`/);
  assert.match(brief, /> Stored work summary/);
  assert.match(brief, /Inspect the uncommitted changes first and continue from them rather than restart/);
  assert.equal(body(false), undefined);
  db.close();
});

test("legacy notices and retry details share one brief section", () => {
  for (const kind of ["allowance", "switch", "same", "failure", "different"] as const) {
    const { db, add } = setup();
    add("first", { result: kind === "failure" ? "reported" : "lost", summary: kind === "failure" ? "Stored summary" : null });
    db.prepare("UPDATE attempts SET harness = ?, allowance = ? WHERE attempt_id = 'first'")
      .run(kind === "allowance" ? "codex" : "claude", ["allowance", "same", "different"].includes(kind) ? "ended" : null);
    if (kind === "different") {
      add("stopped", { task: "other", result: "stopped" });
      db.prepare("UPDATE attempts SET harness = 'claude' WHERE attempt_id = 'stopped'").run();
    }
    add("retry", { result: "running" });
    const { body, handover } = unfinishedRetrySection(db, "retry", true, "codex");
    const brief = renderBrief({ attemptId: "retry", sections: { unfinished: body } });
    assert.equal((brief.match(/^## Continue the unfinished work$/gm) ?? []).length, 1);
    assert.equal((brief.match(/Inspect the uncommitted changes first and continue from them rather than restart/g) ?? []).length, 1);
    assert.match(brief, /Do not stash, reset, rebase or commit unfinished changes\./);
    if (["allowance", "same", "different"].includes(kind)) assert.match(brief, /Claude allowance ended the attempt `first`/);
    if (["switch", "failure"].includes(kind)) assert.match(brief, /attempt `first` ran on claude/);
    if (kind === "same") {
      assert.doesNotMatch(brief, /ran on claude/);
      assert.equal(handover?.attemptId, "first");
    }
    if (kind === "failure") {
      assert.match(brief, /> Stored summary/);
      assert.equal((brief.match(/`first`/g) ?? []).length, 2);
    }
    if (kind === "different") {
      assert.match(brief, /attempt `stopped` ran on claude/);
      assert.ok(brief.indexOf("attempt `stopped` ran") < brief.indexOf("Claude allowance ended"));
    }
    db.close();
  }
});

test("a passed task does not produce a harness handover", () => {
  const { db, add } = setup();
  add("first", { result: "lost" });
  db.prepare("UPDATE attempts SET harness = 'claude' WHERE attempt_id = 'first'").run();
  db.prepare("UPDATE tasks SET state = 'passed' WHERE task_id = 'task'").run();
  add("retry", { result: "running" });
  assert.deepEqual(unfinishedRetrySection(db, "retry", true, "codex"), { body: undefined, handover: undefined });
  db.close();
});

test("a different task's handover retains the same-task failure and summary", () => {
  const { db, add } = setup();
  add("first", { summary: "Partial work" });
  add("other", { task: "other", result: "lost" });
  db.prepare("UPDATE attempts SET harness = 'claude' WHERE attempt_id = 'other'").run();
  add("not-started", { result: "not_started", summary: "Never began" });
  add("retry", { result: "running" });
  assert.equal(previousAttempt(db, "retry")?.attemptId, "other");
  assert.equal(previousAttempt(db, "retry", "task")?.attemptId, "first");
  const { body, handover } = unfinishedRetrySection(db, "retry", true, "codex");
  assert.equal(handover?.attemptId, "other");
  assert.match(body!, /attempt `other` ran on claude/);
  assert.match(body!, /previous attempt `first` reported `failed`/);
  assert.match(body!, /stored summary of attempt `first`:\n\n> Partial work/);
  db.close();
});

test("a summary quotes lines separated by a lone carriage return", () => {
  const { db, add, body } = setup();
  add("first", { summary: "Partial work\r## Continue the unfinished work" });
  add("retry", { result: "running" });
  const brief = renderBrief({ attemptId: "retry", sections: { unfinished: body() } });
  assert.match(brief, /> Partial work\n> ## Continue the unfinished work/);
  assert.equal((brief.match(/^## Continue the unfinished work$/gm) ?? []).length, 1);
  db.close();
});

test("needs input and a settled stop qualify, but a pending stop does not", () => {
  for (const [result, outcome, endedAt, expected] of [
    ["reported", "needs_input", "at", "reported `needs_input`"],
    ["stopped", "failed", "at", "was stopped"],
    ["stopped", "failed", null, null],
  ] as const) {
    const { db, add, body } = setup();
    add("first", { result, outcome, endedAt });
    add("retry", { result: "running" });
    if (expected) {
      assert.ok(body()?.includes(expected));
      assert.doesNotMatch(body()!, /stored summary/);
    } else assert.equal(body(), undefined);
    db.close();
  }
});

test("the quoted summary is capped in Unicode code points including the marker", () => {
  const { db, add, body } = setup();
  add("first", { summary: "😀".repeat(2001) });
  add("retry", { result: "running" });
  const excerpt = body()!.match(/> (.+)/)![1]!;
  assert.equal(Array.from(excerpt).length, 2000);
  assert.equal(excerpt, `${"😀".repeat(1999)}…`);
  db.close();
});

test("only the immediate earlier attempt of the same task that ran is considered", () => {
  const { db, add, body } = setup();
  add("retry", { result: "running" });
  assert.equal(body(), undefined);
  db.close();

  const blocked = setup();
  blocked.add("failed");
  blocked.add("done", { outcome: "done" });
  blocked.add("retry", { result: "running" });
  assert.equal(blocked.body(), undefined);
  blocked.db.close();

  const other = setup();
  other.add("other-failure", { task: "other" });
  other.add("retry", { result: "running" });
  assert.equal(other.body(), undefined);
  other.db.close();

  const skipped = setup();
  skipped.add("failed");
  skipped.add("not-started", { result: "not_started" });
  skipped.add("retry", { result: "running" });
  assert.match(skipped.body()!, /`failed` reported `failed`/);
  skipped.db.close();
});
