// What `churn report` reads of one repository.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import {
  addInput, blockOrder, claimAttempt, createRequest, handIn, openDb, recordMergeFailure, reportRecords, setMerged,
} from "../../src/db.ts";

const root = mkdtempSync(join(tmpdir(), "churn-report-records-"));
after(() => rmSync(root, { recursive: true, force: true }));

test("the report reads only its repository, and only structured records", () => {
  const db = openDb(join(root, "report.sqlite"));
  const claim = (repo: string, slug: string) =>
    claimAttempt(db, {
      factory: "t", repo, slug, title: slug, goal: "g", definitionHash: "h", role: "implementer", checks: [],
      lane: "docs", minutes: 1, lastRunDir: 0, runDir: (id) => join(root, id),
    });
  claim("/repo", "mine");
  claim("/other", "theirs");
  for (const id of ["t/mine", "t/theirs"]) {
    blockOrder(db, id, "stuck");
    addInput(db, id, "more");
    recordMergeFailure(db, id, { cause: "conflict", files: [] }, 3);
    setMerged(db, id, "commit");
  }
  const requestId = createRequest(db, { repo: "/repo", text: "x" });
  db.prepare("UPDATE requests SET state = 'drafted' WHERE request_id = ?").run(requestId);
  const draft = { id: "a", title: "a", slug: "handed", goal: "g", after: [], kind: "feat", need: "n", files: [] };
  handIn(db, requestId, { id: "t", hash: "h" }, () => [draft]);
  db.exec(`INSERT INTO full_check_runs (run_id, repo, source, state, pid, asked_at) VALUES
    ('p', '/repo', 'periodic', 'passed', 1, 'at'), ('m', '/repo', 'manual', 'passed', 1, 'at'),
    ('o', '/other', 'periodic', 'passed', 1, 'at')`);

  const records = reportRecords(db, "/repo");
  assert.deepEqual(records.orders.map((o) => [o.orderId, o.lane, o.requestId, o.homePatch]), [
    ["t/mine", "docs", null, 0],
    ["t/handed", null, requestId, 0],
  ]);
  assert.equal(records.orders[0]!.handedInAt, null);
  const { updated_at } = db.prepare("SELECT updated_at FROM requests WHERE request_id = ?").get(requestId)!;
  assert.equal(records.orders[1]!.handedInAt, updated_at);
  assert.deepEqual(records.attempts.map((a) => [a.attemptId, a.taskId, a.outcome, a.stoppedBy]), [
    ["mine/implementer/1", "t/mine#1", null, null],
  ]);
  assert.deepEqual(records.startedAttempts, ["mine/implementer/1"]);
  assert.deepEqual(records.changes.map((c) => [c.name, c.orderId]), [
    ["order.blocked", "t/mine"], ["order.reopened", "t/mine"], ["order.merged", "t/mine"],
  ]);
  assert.deepEqual(records.events.map((e) => [e.orderId, e.kind, e.delegated, e.cause]), [
    ["t/mine", "input", null, null],
    ["t/mine", "merge_failed", null, "conflict"],
    ["t/handed", "input", null, null],
  ]);
  assert.deepEqual(records.fullRuns, [{ runId: "p", commit: null, askedAt: "at", endedAt: null, result: "passed" }]);
  db.close();
});
