import assert from "node:assert/strict";
import { test } from "node:test";
import { project } from "./project.ts";
import { holdOrder, releaseOrder, reportRecords, setBaseCommit, settleRejected } from "../../src/db.ts";
import { reportOf } from "../../src/report.ts";

test("production claim, commit and owner hold records produce both waste flags", (t) => {
  const start = Date.parse("2026-01-01T00:00:00Z");
  const hour = 3600000;
  t.mock.timers.enable({ apis: ["Date"], now: start });
  const { db, repo, order, direct } = project(t);
  const orderId = order("waste").orderId;
  const at = (hours: number) => t.mock.timers.setTime(start + hours * hour);
  const reject = (id: string) => {
    assert.ok(settleRejected(db, id, { result: "no_report", endedAt: new Date().toISOString(),
      rejection: { window: "session", resetsAt: new Date().toISOString() } }));
  };

  at(0.5);
  const first = direct("waste");
  setBaseCommit(db, first, "same-commit");
  at(1);
  reject(first);
  at(2);
  const second = direct("waste");
  setBaseCommit(db, second, "same-commit");
  at(3);
  reject(second);
  at(4);
  holdOrder(db, orderId, "owner");
  at(5);
  releaseOrder(db, orderId);
  at(9);
  const successor = direct("waste", "reviewer");
  setBaseCommit(db, successor, "same-commit");
  at(10);
  reject(successor);

  const records = reportRecords(db, repo);
  assert.deepEqual(records.attempts.map((row) => row.startedAt), [0.5, 2, 9].map((n) => new Date(start + n * hour).toISOString()));
  assert.deepEqual(records.attempts.map((row) => row.headCommit), [null, null, null]);
  assert.deepEqual(records.startedAttempts, [first, second, successor]);
  assert.equal(records.holdIntervals[0]!.startedAt, new Date(start + 4 * hour).toISOString());
  assert.equal(records.holdIntervals[0]!.endedAt, new Date(start + 5 * hour).toISOString());

  const report = reportOf(repo, start, start + 10 * hour, { path: "test", models: {} });
  const streak = report.wasteFlags?.find((flag) => flag.kind === "no_new_commit");
  assert.equal(streak?.taskId, `${orderId}#1`);
  assert.equal(streak?.streakLength, 2);
  const gap = report.wasteFlags?.find((flag) => flag.kind === "inter_task_gap");
  assert.equal(gap?.taskId, `${orderId}#2`);
  assert.equal(gap?.durationSeconds, 5 * 3600);
  assert.equal(gap?.orderShare, 0.5);
});
