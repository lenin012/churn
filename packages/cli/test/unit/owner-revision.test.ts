// A reply to an order that waits for the owner's merge is a revision (ADR 0090): its records and refusals, on the
// database alone.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import {
  addInput, addReviewedTask, addTask, blockIfIdle, blockOrder, createOrder, createRequest, type Db, isRevision,
  mergeRefusal, once, openDb, openRevision, orderById, orderHistory, ownerDirections, ownerRevisions, type OwnerStep,
  reopenDelegated, replyStep, setOneOrderFeature, settleEvent,
} from "../../src/db.ts";

const root = mkdtempSync(join(tmpdir(), "churn-owner-revision-"));
after(() => rmSync(root, { recursive: true, force: true }));
let databases = 0;

const merge: OwnerStep = { action: { kind: "merge", protectedPaths: ["AGENTS.md"] } };
const WORK = /no task has revised it/;
const REVIEW = /the revision has no review/;

function setup() {
  const db = openDb(join(root, `${++databases}.sqlite`));
  const { orderId } = createOrder(db, {
    factory: "t", repo: "/repo", slug: "a", title: "a title", goal: "a goal", direct: true, definitionHash: "h",
  });
  let attempts = 0;
  const run = (role: string, { outcome = "done", change = null as string | null, commit = "same" } = {}) => {
    const n = addTask(db, orderId, { role, brief: "a brief", checks: [] });
    db.prepare("UPDATE tasks SET state = 'passed' WHERE order_id = ? AND n = ?").run(orderId, n);
    db.prepare(
      `INSERT INTO attempts (attempt_id, order_id, task_id, starter_pid, run_dir, result, outcome, reviewed_change,
         base_commit, head_commit, minutes, started_at) VALUES (?, ?, ?, 1, '/run', 'reported', ?, ?, 'same', ?, 1, ?)`,
    ).run(`${orderId}/${role}/${++attempts}`, orderId, `${orderId}#${n}`, outcome, change, commit, new Date().toISOString());
  };
  const review = (outcome = "approve") => run("reviewer", { outcome, change: "change" });
  const stop = (step: OwnerStep = merge) => blockOrder(db, orderId, "only the owner merges it", step);
  const refusals = (review = true) =>
    (["owner", "foreman"] as const).map((by) => {
      // A foreman is refused a blocked order for its state, before anything else.
      db.prepare("UPDATE orders SET state = 'open' WHERE order_id = ?").run(orderId);
      return mergeRefusal(db, orderId, by, review);
    });
  const events = () => Number(db.prepare("SELECT COUNT(*) AS n FROM events WHERE order_id = ?").get(orderId)!.n);
  return { db, orderId, run, review, stop, refusals, events };
}

const payload = (db: Db, eventId: string) =>
  JSON.parse(db.prepare("SELECT payload FROM events WHERE event_id = ?").get(eventId)!.payload as string);

const refusedBy = (found: (string | undefined)[], pattern: RegExp) => {
  for (const refusal of found) assert.match(refusal ?? "", pattern);
};

const gives = (found: ReturnType<typeof addReviewedTask>) => {
  assert.ok("n" in found, JSON.stringify(found));
  return { n: found.n, added: found.added };
};

test("a reply at any owner-merge stop is a revision, with the exact words", () => {
  const legacy = (reason: string) => (db: Db, orderId: string) =>
    db.prepare("UPDATE orders SET state = 'blocked', reason = ?, owner_action = NULL WHERE order_id = ?").run(reason, orderId);
  const stops: ((db: Db, orderId: string) => unknown)[] = [
    (db, orderId) => blockOrder(db, orderId, "protected", merge),
    (db, orderId) => blockOrder(db, orderId, "unproved", { action: { kind: "merge", protectedPaths: [] } }),
    legacy("merge: changes protected paths AGENTS.md; only the owner merges it"),
    legacy("merge: no check proved it: its tasks name none and the factory declares none; only the owner merges it"),
  ];
  for (const stop of stops) {
    const { db, orderId, run } = setup();
    run("implementer");
    stop(db, orderId);
    const event = addInput(db, orderId, "  Rename it.\n\nKeep the rest.\n");
    assert.deepEqual(payload(db, event), { text: "  Rename it.\n\nKeep the rest.\n", revisesAfter: 1 });
    assert.equal(isRevision(db, event), true);
    assert.equal(orderById(db, orderId).state, "open");
    assert.equal(ownerDirections(db, orderId), "Rename it.\n\nKeep the rest.");
    assert.deepEqual(ownerRevisions(db, orderId), [{ text: "  Rename it.\n\nKeep the rest.\n", after: 1 }]);
  }
});

test("an ordinary reply is no revision", () => {
  const { db, orderId, stop } = setup();
  stop(replyStep(orderId));
  const event = addInput(db, orderId, "Go on.");
  assert.deepEqual(payload(db, event), { text: "Go on." });
  assert.equal(isRevision(db, event), false);
  assert.equal(openRevision(db, orderId), undefined);
});

test("blank words, or the owner's own merge, change nothing", () => {
  const { db, orderId, run, stop, events } = setup();
  run("implementer");
  stop();
  const row = () => ({ ...db.prepare("SELECT * FROM orders WHERE order_id = ?").get(orderId) });
  const before = { row: row(), events: events() };
  assert.throws(() => addInput(db, orderId, " \n"), /say what to change/);
  const asked = (by: string) =>
    db.prepare("INSERT OR REPLACE INTO merges (order_id, pid, asked_at, doing, asked_by) VALUES (?, 1, 'at', 'waiting', ?)")
      .run(orderId, by);
  asked("owner");
  assert.throws(() => addInput(db, orderId, "Rename it."), /has not ended, and nothing was recorded/);
  assert.deepEqual({ row: row(), events: events() }, before);
  asked("foreman");
  assert.ok(isRevision(db, addInput(db, orderId, "Rename it.")));
});

test("a keyed repeat adds no event", () => {
  const { db, orderId, stop, events } = setup();
  stop();
  const say = () => once(db, "say", "key", () => addInput(db, orderId, "Rename it."));
  const first = say();
  const before = events();
  assert.equal(say().result, first.result);
  assert.equal(events(), before);
});

test("a revision restarts the count, and needs the work and then another review", () => {
  const { db, orderId, run, review, stop, refusals } = setup();
  run("implementer");
  review("changes_requested");
  const ended = db.prepare("SELECT attempt_id FROM attempts ORDER BY rowid DESC LIMIT 1").get()!.attempt_id as string;
  db.prepare("INSERT INTO events (event_id, order_id, kind, payload, created_at) VALUES (?, ?, 'attempt_ended', '{}', 'at')")
    .run(`ended:${ended}`, orderId);
  run("implementer");
  review();
  assert.equal(orderHistory(db, orderId).rejections, 1);
  assert.deepEqual(refusals(), [undefined, undefined]);

  stop();
  const eventId = addInput(db, orderId, "Rename it.");
  const history = orderHistory(db, orderId);
  assert.equal(history.rejections, 0);
  assert.equal(history.approvalCounts, false);
  assert.deepEqual(history.revision, { text: "Rename it.", missing: "work" });
  refusedBy(refusals(), WORK);
  refusedBy(refusals(false), WORK);

  const add = (role: string) =>
    addReviewedTask(db, orderId, { role, brief: "b", checks: [] }, { reviewRole: "reviewer", eventId });
  assert.ok("refused" in add("reviewer"));
  assert.deepEqual(gives(add("implementer")), { n: 5, added: true });
  assert.deepEqual(gives(add("implementer")), { n: 5, added: false });

  // The fix commits nothing, so the earlier approval would still cover the change.
  db.prepare("UPDATE tasks SET state = 'passed' WHERE order_id = ?").run(orderId);
  assert.equal(openRevision(db, orderId)!.missing, "review");
  refusedBy(refusals(), REVIEW);
  assert.match(orderHistory(db, orderId).ungated!, REVIEW);
  assert.deepEqual(refusals(false), [undefined, undefined]);

  review();
  assert.equal(openRevision(db, orderId), undefined);
  assert.equal(ownerDirections(db, orderId), undefined);
  assert.deepEqual(refusals(), [undefined, undefined]);
});

test("a one-order feature takes only its tester-fixer, and no second review", () => {
  const { db, orderId, run, review, stop, refusals } = setup();
  setOneOrderFeature(db, orderId, createRequest(db, { repo: "/repo", text: "x" }), {
    reviewer: "reviewer", verifier: "tester-fixer",
  });
  run("implementer");
  review();
  run("tester-fixer");
  stop();
  const eventId = addInput(db, orderId, "Rename it.");
  refusedBy(refusals(), WORK);
  const add = (role: string) =>
    addReviewedTask(db, orderId, { role, brief: "b", checks: [] }, { reviewRole: "reviewer", eventId });
  assert.ok("refused" in add("reviewer"));
  assert.ok("refused" in add("implementer"));
  assert.deepEqual(gives(add("tester-fixer")), { n: 4, added: true });
  assert.deepEqual(gives(add("tester-fixer")), { n: 4, added: false });
  db.prepare("UPDATE tasks SET state = 'passed' WHERE order_id = ?").run(orderId);
  // The attempt that passes the task.
  db.prepare(
    `INSERT INTO attempts (attempt_id, order_id, task_id, starter_pid, run_dir, result, outcome, minutes, started_at)
     VALUES ('fix', ?, ?, 1, '/run', 'reported', 'done', 1, 'at')`,
  ).run(orderId, `${orderId}#4`);
  assert.equal(openRevision(db, orderId), undefined);
  assert.deepEqual(refusals(), [undefined, undefined]);
});

test("a landing order needs only its tester-fixer's work", () => {
  const { db, orderId, run, review, stop } = setup();
  db.prepare(
    `INSERT INTO features (request_id, repo, title, target, brief, created_at, landing_order_id)
     VALUES (?, '/repo', 't', 'feature', '{}', 'at', ?)`,
  ).run(createRequest(db, { repo: "/repo", text: "x" }), orderId);
  run("tester-fixer");
  review();
  stop();
  const eventId = addInput(db, orderId, "Rename it.");
  const add = addReviewedTask(
    db, orderId, { role: "tester-fixer", brief: "b", checks: [] },
    { reviewRole: "reviewer", verifyRole: "tester-fixer", eventId },
  );
  assert.deepEqual(gives(add), { n: 3, added: true });
  db.prepare("UPDATE tasks SET state = 'passed' WHERE order_id = ?").run(orderId);
  assert.equal(openRevision(db, orderId), undefined);
});

test("an order without reviews needs only the work", () => {
  const { db, orderId, run, stop, refusals } = setup();
  run("implementer");
  stop();
  addInput(db, orderId, "Rename it.");
  refusedBy(refusals(false), WORK);
  run("implementer");
  assert.equal(openRevision(db, orderId), undefined);
  assert.deepEqual(refusals(false), [undefined, undefined]);
});

test("a standalone order's tester-fixer is not added for a revision", () => {
  const { db, orderId, run, stop } = setup();
  run("implementer");
  stop();
  const eventId = addInput(db, orderId, "Rename it.");
  const add = addReviewedTask(
    db, orderId, { role: "tester-fixer", brief: "b", checks: [] },
    { reviewRole: "reviewer", verifyRole: "tester-fixer", eventId },
  );
  assert.ok("refused" in add);
});

test("an idle revised order is blocked, and no grant reopens its merge stop", () => {
  const { db, orderId, run, stop } = setup();
  run("implementer");
  stop();
  assert.throws(() => reopenDelegated(db, orderId, "Try again.", "grant"), /not one that a grant reopens/);
  const eventId = addInput(db, orderId, "Rename it.");
  for (const { event_id } of db.prepare("SELECT event_id FROM events").all()) settleEvent(db, event_id as string);
  assert.equal(isRevision(db, eventId), true);
  assert.equal(blockIfIdle(db, orderId, "nothing was done"), true);
  assert.equal(orderById(db, orderId).state, "blocked");
});
