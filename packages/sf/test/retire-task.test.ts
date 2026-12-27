// The owner's retirement of a failed task that a later task superseded: what it stores, admits and refuses.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import {
  addReviewedTask, addTask, blockIfIdle, blockOrder, claimTask, createOrder, createRequest, type Db, finishAttempt,
  holdOrder, mergeRefusal, openDb, orderById, orderHistory, queuedStart, recordProof, recordTables, releaseOrder,
  requiredChecks, retireTask,
} from "../src/db.ts";
import { eventPrompt } from "../src/prompt.ts";

const root = mkdtempSync(join(tmpdir(), "sf-retire-"));
after(() => rmSync(root, { recursive: true, force: true }));

const owner = { by: "owner", reason: " superseded by task 2 ", reviewRoles: ["reviewer"] };
const rows = (db: Db, sql: string) => db.prepare(sql).all().map((row) => ({ ...row }));
const records = (db: Db) => recordTables.map(([table]) => rows(db, `SELECT * FROM ${table}`));

let orders = 0;

/** An order, and a way to add a task and run it to an end. */
function setup({ manual = false } = {}) {
  const name = `order-${++orders}`;
  const db = openDb(join(root, `${name}.sqlite`));
  const { orderId } = createOrder(db, {
    factory: "t", repo: "/repo", slug: name, title: "a title", goal: "a goal", direct: true, definitionHash: "h",
  });
  if (manual) db.prepare("DELETE FROM events").run();
  const claim = (n: number, eventId: string, { workers = 9, attempts = 1 } = {}) =>
    claimTask(db, {
      orderId, n, eventId, starterPid: process.pid, attempts, workers,
      minutes: { implementer: 1, reviewer: 1 }, lastRunDir: () => 0, runDir: (id) => join(root, id),
    });
  const task = (role = "implementer", checks = ["unit"]) => addTask(db, orderId, { role, brief: "a brief", checks });
  const run = (passed: boolean, { role = "implementer", change }: { role?: string; change?: string } = {}) => {
    const n = task(role, role === "reviewer" ? [] : ["unit"]);
    const claimed = claim(n, `run-${n}`);
    assert.ok("attemptId" in claimed, JSON.stringify(claimed));
    db.prepare("UPDATE attempts SET result = 'reported', outcome = ?, base_commit = 'b', head_commit = 'b' WHERE attempt_id = ?")
      .run(change === undefined ? "done" : "approve", claimed.attemptId);
    finishAttempt(db, claimed.attemptId, passed, undefined, change);
    return claimed.attemptId;
  };
  /** Takes the events as handled, so that only the tasks and reviews say whether the order is idle. */
  const settle = () => db.prepare("UPDATE events SET settled_at = 'then'").run();
  return { db, orderId, claim, task, run, settle };
}

const review = (db: Db, orderId: string) =>
  addReviewedTask(db, orderId, { role: "reviewer", brief: "review", checks: [] },
    { reviewRole: "reviewer", eventId: "ended:none" });

test("a failed task blocks review, merge and idle until it is retired, and approval is still needed", () => {
  const { db, orderId, run, settle } = setup();
  run(false);
  run(true);
  settle();
  assert.deepEqual(review(db, orderId), { refused: "task 1 is failed, and a review needs every task to have passed" });
  assert.equal(mergeRefusal(db, orderId, "owner", true), "task 1 is failed");
  assert.equal(blockIfIdle(db, orderId, "idle", true), true);

  retireTask(db, orderId, 1, owner);
  assert.equal(mergeRefusal(db, orderId, "owner", true), "the change has no review");
  assert.deepEqual(requiredChecks(db, orderId), ["unit"]);
  assert.deepEqual(review(db, orderId), { n: 3, role: "reviewer", added: true });
});

test("with a fresh approval a retired task leaves the order not idle, and a stale one does not count", () => {
  const { db, orderId, run, settle } = setup();
  run(false);
  run(true);
  retireTask(db, orderId, 1, owner);
  run(true, { role: "reviewer", change: "c" });
  settle();
  assert.equal(mergeRefusal(db, orderId, "owner", true), undefined);
  assert.equal(blockIfIdle(db, orderId, "idle", true), false);

  const later = run(true);
  db.prepare("UPDATE attempts SET head_commit = 'new' WHERE attempt_id = ?").run(later);
  assert.equal(mergeRefusal(db, orderId, "owner", true), "a task ran after the latest review");
});

test("retirement keeps the failed task, its attempts and proofs, and refuses to start it again", () => {
  const { db, orderId, claim, run, settle } = setup();
  const failed = run(false);
  recordProof(db, failed, {
    name: "unit", commit: "b", command: "false", exitCode: 1, passed: false, timedOut: false, logPath: "/log",
    outputSha256: "s",
  });
  run(true);
  settle();
  const task = () => ({ ...db.prepare("SELECT * FROM tasks WHERE n = 1").get()! });
  const kept = () => [rows(db, "SELECT * FROM attempts"), rows(db, "SELECT * FROM proofs")];
  const before = task();
  const history = kept();

  const { slug, retired, event } = retireTask(db, orderId, 1, owner);
  assert.equal(slug, orderId.slice("t/".length));
  assert.deepEqual(retired, { by: "owner", at: retired.at, reason: "superseded by task 2" });
  assert.deepEqual(task(), { ...before, retired_by: "owner", retired_at: retired.at, retired_reason: retired.reason });
  assert.deepEqual(kept(), history);
  assert.deepEqual(orderHistory(db, orderId).tasks.map((t) => t.retired), [retired, null]);
  assert.deepEqual(claim(1, "again"), { refused: "task 1 is retired" });

  const prompt = eventPrompt(orderHistory(db, orderId), { eventId: event!, kind: "input", payload: { text: "note" } },
    { roles: ["implementer"], attempts: 3 });
  assert.ok(prompt.includes(`Task 1: implementer, failed, retired by owner at ${retired.at}: superseded by task 2`));
  assert.ok(!/Task 1:.*attempts left/.test(prompt));
  const ended = eventPrompt(orderHistory(db, orderId), { eventId: `ended:${failed}`, kind: "attempt_ended",
    payload: { result: "reported", proofs: [] } }, { roles: ["implementer"], attempts: 3 });
  assert.ok(ended.includes("Task 1 is now failed and retired."));
});

test("retirement drops the queued start of the task, and no queued start of it starts", () => {
  const { db, orderId, claim, run } = setup();
  run(false);
  run(true);
  assert.deepEqual(claim(1, "retry", { workers: 0, attempts: 3 }), { queued: true });
  const { event } = retireTask(db, orderId, 1, owner);
  assert.deepEqual(rows(db, "SELECT * FROM queued_starts"), []);

  db.prepare("INSERT INTO queued_starts (order_id, n, event_id, queued_at) VALUES (?, 1, ?, 'then')").run(orderId, event);
  assert.equal(queuedStart(db, orderId), undefined);
});

test("the tester-fixer task of a landing order is not retired", () => {
  const { db, orderId, run } = setup();
  run(false);
  run(true);
  const requestId = createRequest(db, { repo: "/repo", text: "a feature" });
  db.prepare(
    `INSERT INTO features (request_id, repo, title, target, brief, created_at, landing_order_id)
     VALUES (?, '/repo', 'a feature', 'feature', '{}', 'then', ?)`,
  ).run(requestId, orderId);
  const before = records(db);
  assert.throws(() => retireTask(db, orderId, 1, owner), /lands a feature/);
  assert.deepEqual(records(db), before);
});

test("retirement drops the resume that a hold kept for the task", () => {
  const { db, orderId, run } = setup();
  run(false);
  run(true);
  holdOrder(db, orderId, "owner");
  db.prepare("UPDATE holds SET resume = ?").run(
    JSON.stringify([{ attemptId: "a", n: 1, note: null, eventId: "run-1" }]));
  retireTask(db, orderId, 1, owner);
  assert.deepEqual(rows(db, "SELECT resume FROM holds"), [{ resume: "[]" }]);
  releaseOrder(db, orderId);
  assert.deepEqual(rows(db, "SELECT * FROM queued_starts"), []);
});

test("a blocked foreman order reopens with one input", () => {
  const { db, orderId, run, settle } = setup();
  run(false);
  run(true);
  settle();
  blockOrder(db, orderId, "waits for your merge", { action: { kind: "merge", protectedPaths: [] } });
  const { event } = retireTask(db, orderId, 1, owner);
  assert.equal(orderById(db, orderId).state, "open");
  const inputs = db.prepare("SELECT event_id, payload FROM events WHERE kind = 'input' AND settled_at IS NULL").all();
  assert.deepEqual(inputs.map((input) => input.event_id), [event]);
  assert.match(inputs[0]!.payload as string, /Task 1 is retired: superseded by task 2.*must not run again/);
});

test("a manual order gets no event and keeps its state", () => {
  const { db, orderId, run } = setup({ manual: true });
  run(false);
  run(true);
  blockOrder(db, orderId, "stuck");
  const events = rows(db, "SELECT * FROM events");
  assert.equal(retireTask(db, orderId, 1, owner).event, null);
  assert.equal(orderById(db, orderId).state, "blocked");
  assert.deepEqual(rows(db, "SELECT * FROM events"), events);
});

test("a refused retirement changes nothing", () => {
  const { db, orderId, run } = setup();
  const other = createOrder(db, {
    factory: "t", repo: "/repo", slug: "other", title: "a title", goal: "a goal", direct: true, definitionHash: "h",
  });
  for (let n = 1; n <= 3; n++) addTask(db, other.orderId, { role: "implementer", brief: "a brief", checks: [] });
  db.prepare("UPDATE tasks SET state = 'passed' WHERE order_id = ?").run(other.orderId);
  const refuses = (n: number, expected: RegExp, options = owner) => {
    const before = records(db);
    assert.throws(() => retireTask(db, orderId, n, options), expected);
    assert.deepEqual(records(db), before);
  };
  run(true); // 1: a lower passed task does not supersede.
  run(false); // 2
  refuses(9, /has no task 9/);
  refuses(1, /only a failed task/);
  refuses(2, /needs a reason/, { ...owner, reason: "  " });
  refuses(2, /no later task that passed/);
  run(false, { role: "reviewer" }); // 3
  run(true); // 4
  refuses(3, /is a review/);
  db.prepare("INSERT INTO merges (order_id, pid, asked_at, doing, asked_by) VALUES (?, ?, 'then', 'waiting', 'owner')")
    .run(orderId, process.pid);
  refuses(2, /merge that has not ended/);
  db.prepare("UPDATE merges SET pid = 999999999").run();
  refuses(2, /merge that has not ended/);
  db.prepare("DELETE FROM merges").run();
  retireTask(db, orderId, 2, owner);
  refuses(2, /already retired/);
  for (const state of ["merged", "cancelled"]) {
    db.prepare("UPDATE orders SET state = ? WHERE order_id = ?").run(state, orderId);
    refuses(2, new RegExp(`is ${state}`));
  }
});
