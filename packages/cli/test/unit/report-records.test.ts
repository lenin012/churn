// What `churn report` reads of one repository.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import {
  addInput, addPiRun, blockOrder, claimAttempt, createOrder, createRequest, handIn, openDb, recordMergeFailure, reportRecords, setDefaultLanding, setMerged,
  setRestoredMetric,
} from "../../src/db.ts";
import { requiredKinds } from "../../src/report.ts";

const root = mkdtempSync(join(tmpdir(), "churn-report-records-"));
after(() => rmSync(root, { recursive: true, force: true }));

test("only a line that records a required finding of a known kind counts", () => {
  for (const [line, kinds] of [
    ["required [wrong-behavior] a.ts:1: x", ["wrong-behavior"]],
    ["- required [missing-test] a.ts:1: x", ["missing-test"]],
    ["2. required [weakened-check] a.ts:1: x", ["weakened-check"]],
    ["**required [outside-plan]** a.ts:1: x", ["outside-plan"]],
    ["- **required** [other] a.ts:1: x", ["other"]],
    ["required [wrong-behavior] new: a.ts:1: x", ["wrong-behavior"]],
    ["- required [other] a.ts:1: x\n- required [other] a.ts:2: y", ["other", "other"]],
    ["note: a.ts:1: x", []],
    ["fixed [missing-test] a.ts:1: x", []],
    ["required [style] a.ts:1: x", []],
    ["required: a.ts:1: x", []],
    ["> required [other] a.ts:1: x", []],
    ["The earlier required [other] finding is gone.", []],
  ] as const) assert.deepEqual(requiredKinds(line), kinds, line);
});

test("the report reads only its repository, and the one text it reads is that of review reports", () => {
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
  const review = db.prepare(
    `INSERT INTO attempts (attempt_id, order_id, task_id, starter_pid, run_dir, result, outcome, summary, minutes,
       started_at, ended_at) VALUES (?, ?, ?, 1, '/nowhere', 'reported', ?, ?, 1, 'at', 'end')`,
  );
  for (const [slug, k, outcome] of [["mine", 1, "changes_requested"], ["theirs", 1, "changes_requested"],
    ["mine", 2, "approve"]] as const) {
    review.run(`${slug}/reviewer/${k}`, `t/${slug}`, `t/${slug}#1`, outcome, `${outcome} of ${slug}`);
  }
  const requestId = createRequest(db, { repo: "/repo", text: "x" });
  db.prepare("UPDATE requests SET state = 'drafted' WHERE request_id = ?").run(requestId);
  const draft = { id: "a", title: "a", slug: "handed", goal: "g", after: [], kind: "feat", need: "n", files: [] };
  handIn(db, requestId, { id: "t", hash: "h" }, () => [draft]);
  db.exec(`INSERT INTO full_check_runs (run_id, repo, source, state, pid, asked_at) VALUES
    ('p', '/repo', 'periodic', 'passed', 1, 'at'), ('m', '/repo', 'manual', 'passed', 1, 'at'),
    ('o', '/other', 'periodic', 'passed', 1, 'at')`);

  const times = { startedAt: "at", endedAt: "end" };
  addPiRun(db, { runId: "curator", kind: "curator", requestId, ...times });
  addPiRun(db, { runId: "foreman", kind: "foreman", orderId: "t/mine", ...times });
  addPiRun(db, { runId: "elsewhere", kind: "foreman", orderId: "t/theirs", ...times });
  const only = createRequest(db, { repo: "/asked-only", text: "x" });
  addPiRun(db, { runId: "only", kind: "curator", requestId: only, model: "m", modelCalls: 0, ...times });
  assert.deepEqual(reportRecords(db, "/asked-only").piRuns.map((r) => [r.runId, r.repo, r.model, r.modelCalls]), [
    ["only", "/asked-only", "m", 0],
  ]);

  const records = reportRecords(db, "/repo");
  assert.deepEqual(records.piRuns.map((r) => [r.runId, r.orderId, r.requestId]), [
    ["curator", null, requestId],
    ["foreman", "t/mine", null],
  ]);
  assert.deepEqual(records.orders.map((o) => [o.orderId, o.lane, o.requestId, o.homePatch]), [
    ["t/mine", "docs", null, 0],
    ["t/handed", null, requestId, 0],
  ]);
  assert.equal(records.orders[0]!.handedInAt, null);
  const { updated_at } = db.prepare("SELECT updated_at FROM requests WHERE request_id = ?").get(requestId)!;
  assert.equal(records.orders[1]!.handedInAt, updated_at);
  assert.deepEqual(records.attempts.map((a) => [a.attemptId, a.taskId, a.outcome, a.stoppedBy]), [
    ["mine/implementer/1", "t/mine#1", null, null],
    ["mine/reviewer/1", "t/mine#1", "changes_requested", null],
    ["mine/reviewer/2", "t/mine#1", "approve", null],
  ]);
  assert.deepEqual(records.reviewReports, [
    { orderId: "t/mine", endedAt: "end", summary: "changes_requested of mine" },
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

test("an order has landed lines only when it merged at the commit of its landing record", () => {
  const db = openDb(join(root, "landed.sqlite"));
  const { orderId } = createOrder(db, {
    factory: "t", repo: "/repo", slug: "one", title: "one", goal: "g", direct: true, definitionHash: "h",
  });
  setDefaultLanding(db, orderId, { attemptId: "a", target: "main", commit: "c", homeCommit: null, changedLines: 12,
    firstPass: true });
  const landed = () => reportRecords(db, "/repo").orders[0]!.landedLines;
  assert.equal(landed(), null);
  setMerged(db, orderId, "other");
  assert.equal(landed(), null);
  db.prepare("UPDATE orders SET merged_commit = 'c' WHERE order_id = ?").run(orderId);
  assert.equal(landed(), 12);
  db.close();
});

test("a restored metric fills only what the landing at the merged commit did not observe", () => {
  const db = openDb(join(root, "restored.sqlite"));
  const make = (slug: string, homePatch = false) => createOrder(db, {
    factory: "t", repo: "/repo", slug, title: slug, goal: "g", direct: true, definitionHash: "h",
    homePatch, homeCommit: homePatch ? "home" : null,
  }).orderId;
  const restore = (orderId: string, metric: "changed_lines" | "first_pass", value: number, commit = "c") =>
    setRestoredMetric(db, orderId, { commit, metric, value, source: "group_records", base: null, target: null });
  const read = (orderId: string) => {
    const order = reportRecords(db, "/repo").orders.find((found) => found.orderId === orderId)!;
    return [order.landedLines, order.restoredLines, order.firstPass, order.restoredFirstPass];
  };

  const observed = make("observed");
  setDefaultLanding(db, observed, {
    attemptId: "a", target: "main", commit: "c", homeCommit: null, changedLines: 0, firstPass: null,
  });
  assert.equal(restore(observed, "first_pass", 0), false);
  setMerged(db, observed, "c");
  assert.equal(restore(observed, "first_pass", 0, "other"), false);
  assert.equal(restore(observed, "changed_lines", 5), false);
  assert.equal(restore(observed, "first_pass", 0), true);
  assert.equal(restore(observed, "first_pass", 1), false);
  assert.deepEqual(read(observed), [0, null, null, 0]);

  const patch = make("patch", true);
  setMerged(db, patch, "c");
  assert.equal(restore(patch, "changed_lines", 5), false);

  const bare = make("bare");
  setMerged(db, bare, "c");
  assert.equal(restore(bare, "changed_lines", 0), true);
  assert.deepEqual(read(bare), [null, 0, null, null]);
  // A value of another commit of the order is not read.
  db.prepare("UPDATE orders SET merged_commit = 'd' WHERE order_id = ?").run(bare);
  assert.deepEqual(read(bare), [null, null, null, null]);
  db.close();
});
