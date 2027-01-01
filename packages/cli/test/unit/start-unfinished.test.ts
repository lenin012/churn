import assert from "node:assert/strict";
import { test } from "node:test";
import { renderBrief } from "@churn/journal";
import { openDb } from "../../src/db/connection.ts";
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
  const body = (dirty = true) => unfinishedRetrySection(db, "retry", dirty);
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
