// How an attempt that the allowance ended is stored (ADR 0060).
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, test } from "node:test";
import {
  addInput, addTask, cancelOrder, claimAttempt, claimTask, createOrder, type Db, holdOrder, migrations, nextEvent,
  openDb, orderById, orderHistory, outboxAfter, queuedCandidates, recordProof, settleEvent, settleRejected,
  unfinishedAttempts, unstartedAttempt,
} from "../src/db.ts";

const root = mkdtempSync(join(tmpdir(), "sf-rejection-"));
after(() => rmSync(root, { recursive: true, force: true }));

const rejection = { window: "session", resetsAt: "2030-01-01T00:00:00.000Z" } as const;
const ending = { result: "no_report", summary: "s", changedLines: 3, endedAt: "2026-01-01T00:00:00.000Z", rejection } as const;

const rows = (db: Db, sql: string) => db.prepare(sql).all().map((row) => ({ ...row }));
const attempt = (db: Db, id: string) => ({ ...db.prepare("SELECT * FROM attempts WHERE attempt_id = ?").get(id)! });
const queue = (db: Db) => rows(db, "SELECT order_id, n, note, event_id, allowance_key FROM queued_starts");

/** An order that was handed to the foreman, with one task and no unhandled input. */
function setup(name: string) {
  const db = openDb(join(root, `${name}.sqlite`));
  const { orderId } = createOrder(db, {
    factory: "t", repo: "/repo", slug: name, title: "a title", goal: "a goal", direct: true, definitionHash: "h",
  });
  settleEvent(db, nextEvent(db, orderId)!.eventId);
  addTask(db, orderId, { role: "implementer", brief: "a brief", checks: ["unit"] });
  const started = (eventId: string, note?: string) => {
    const claimed = claimTask(db, {
      orderId, n: 1, note, eventId, starterPid: process.pid, attempts: 2, workers: 9,
      minutes: { implementer: 1 }, lastRunDir: () => 0, runDir: (id) => join(root, id),
    });
    assert.ok("attemptId" in claimed, JSON.stringify(claimed));
    return claimed.attemptId;
  };
  const taskState = () => db.prepare("SELECT state FROM tasks WHERE order_id = ?").get(orderId)!.state;
  return { db, orderId, started, taskState };
}

test("an older database takes the allowance column, empty", () => {
  const path = join(root, "old.sqlite");
  const before = migrations.findIndex((migration) => migration.includes("ADD COLUMN allowance TEXT"));
  const old = new DatabaseSync(path);
  for (const migration of migrations.slice(0, before)) old.exec(migration);
  old.exec(`CREATE TABLE schema_version (version INTEGER NOT NULL); INSERT INTO schema_version VALUES (${before});
    INSERT INTO orders (order_id, factory, repo, slug, title, goal, state, branch, definition_hash, created_at, updated_at)
      VALUES ('t/o', 't', '/repo', 'o', 'o', 'g', 'open', 'sf/o', 'h', 'at', 'at');
    INSERT INTO tasks (task_id, order_id, n, role, brief, state, checks, created_at, updated_at)
      VALUES ('t/o#1', 't/o', 1, 'implementer', 'b', 'failed', '[]', 'at', 'at');
    INSERT INTO attempts (attempt_id, order_id, task_id, starter_pid, run_dir, result, minutes, started_at)
      VALUES ('a', 't/o', 't/o#1', 1, '/a', 'no_report', 5, 'at');`);
  old.close();

  const db = openDb(path);
  assert.equal(attempt(db, "a").allowance, null);
  assert.equal(orderHistory(db, "t/o").tasks[0]!.used, 1);
  db.close();
});

test("a rejected attempt is not charged, and its task is queued under a settled end event", () => {
  const { db, orderId, started, taskState } = setup("queued");
  const first = started("first", "mind the note");

  assert.deepEqual(settleRejected(db, first, ending), { newlyBlocked: undefined });

  const row = attempt(db, first);
  assert.equal(row.result, "no_report");
  assert.equal(row.outcome, null);
  assert.equal(row.changed_lines, 3);
  assert.deepEqual(JSON.parse(row.allowance as string), rejection);
  assert.equal(taskState(), "waiting");
  assert.equal(orderHistory(db, orderId).tasks[0]!.used, 0);
  assert.equal(nextEvent(db, orderId), undefined);
  assert.deepEqual(unfinishedAttempts(db), []);
  const [event] = rows(db, `SELECT payload, settled_at FROM events WHERE event_id = 'ended:${first}'`);
  assert.ok(event!.settled_at);
  assert.deepEqual(JSON.parse(event!.payload as string), { result: "no_report", outcome: null, headCommit: null, proofs: [] });
  assert.deepEqual(queue(db), [
    { order_id: orderId, n: 1, note: "mind the note", event_id: `ended:${first}`, allowance_key: null },
  ]);

  const snapshot = () => [attempt(db, first), queue(db), outboxAfter(db, 0).events];
  const once = snapshot();
  assert.equal(settleRejected(db, first, { ...ending, summary: "again" }), undefined);
  assert.deepEqual(snapshot(), once);
  assert.equal(outboxAfter(db, 0).events.filter((e) => e.name === "attempt.ended").length, 1);
  db.close();
});

test("the next attempt still gets the failed checks of the last charged one", () => {
  const { db, started } = setup("checks");
  const charged = started("first");
  recordProof(db, charged, {
    name: "unit", commit: "c", command: "true", exitCode: 1, passed: false, timedOut: false, logPath: "/log",
    outputSha256: "s",
  });
  db.prepare("UPDATE attempts SET result = 'reported' WHERE attempt_id = ?").run(charged);
  db.prepare("UPDATE tasks SET state = 'failed'").run();
  const rejected = started("second");
  settleRejected(db, rejected, ending);
  started(`ended:${rejected}`);

  assert.deepEqual(unstartedAttempt(db, `ended:${rejected}`)!.failedChecks, [{ name: "unit", logPath: "/log" }]);
  db.close();
});

test("an attempt that the owner stopped or cancelled stays stopped", () => {
  for (const stop of ["hold", "cancel"] as const) {
    const { db, orderId, started } = setup(`stopped-${stop}`);
    const id = started("first");
    if (stop === "hold") holdOrder(db, orderId, "owner");
    else cancelOrder(db, orderId);

    assert.equal(settleRejected(db, id, ending), undefined);
    assert.equal(attempt(db, id).result, "stopped");
    assert.equal(attempt(db, id).allowance, null);
    assert.deepEqual(queue(db), []);
    db.close();
  }
});

test("the queued retry waits for what the order waits for", () => {
  const { db, orderId, started } = setup("waits");
  const id = started("first");
  const other = createOrder(db, {
    factory: "t", repo: "/repo", slug: "other", title: "t", goal: "g", direct: true, definitionHash: "h",
  }).orderId;
  db.prepare("INSERT INTO order_dependencies (order_id, depends_on) VALUES (?, ?)").run(orderId, other);
  settleRejected(db, id, ending);

  assert.equal(queue(db).length, 1);
  assert.deepEqual(queuedCandidates(db), []);
  db.prepare("UPDATE orders SET state = 'merged' WHERE order_id = ?").run(other);
  assert.deepEqual(queuedCandidates(db).map((c) => c.orderId), [orderId]);
  db.close();
});

test("an attempt of an order that the foreman does not have is only recorded", () => {
  const db = openDb(join(root, "direct.sqlite"));
  const claimed = claimAttempt(db, {
    factory: "t", repo: "/repo", slug: "direct", title: "t", goal: "g", definitionHash: "h", role: "implementer",
    checks: [], minutes: 1, lastRunDir: 0, runDir: (id) => join(root, id),
  });
  assert.ok("attemptId" in claimed);

  assert.deepEqual(settleRejected(db, claimed.attemptId, ending), { newlyBlocked: undefined });
  assert.equal(orderById(db, "t/direct").state, "open");
  assert.equal(orderHistory(db, "t/direct").tasks[0]!.used, 0);
  assert.deepEqual(queue(db), []);
  assert.equal(nextEvent(db, "t/direct"), undefined);
  db.close();
});

test("a hand-launched attempt of a handed order is only recorded", () => {
  const { db, orderId, taskState } = setup("mixed");
  const claimed = claimAttempt(db, {
    factory: "t", repo: "/repo", slug: "mixed", title: "t", goal: "g", definitionHash: "h", role: "implementer",
    checks: [], eventId: "by-hand", minutes: 1, lastRunDir: 0, runDir: (id) => join(root, id),
  });
  assert.ok("attemptId" in claimed);

  assert.deepEqual(settleRejected(db, claimed.attemptId, ending), { newlyBlocked: undefined });
  assert.equal(taskState(), "waiting");
  assert.equal(orderById(db, orderId).state, "open");
  assert.equal(orderHistory(db, orderId).tasks[0]!.used, 0);
  assert.deepEqual(queue(db), []);
  assert.equal(nextEvent(db, orderId), undefined);
  db.close();
});

test("the third rejection since the owner's last input blocks the order", () => {
  const { db, orderId, started } = setup("third");
  let eventId = "first";
  const reject = () => {
    const id = started(eventId);
    eventId = `ended:${id}`;
    return settleRejected(db, id, ending);
  };
  reject();
  reject();
  addInput(db, orderId, "go on");
  assert.deepEqual(reject(), { newlyBlocked: undefined });
  assert.deepEqual(reject(), { newlyBlocked: undefined });
  assert.equal(queue(db).length, 1);

  assert.deepEqual(reject(), { newlyBlocked: "/repo" });
  assert.equal(orderById(db, orderId).state, "blocked");
  assert.match(orderById(db, orderId).reason!, /allowance ended task 1 3 times/);
  assert.match(db.prepare("SELECT owner_action FROM orders WHERE order_id = ?").get(orderId)!.owner_action as string, /sf say/);
  assert.deepEqual(queue(db), []);
  assert.equal(orderHistory(db, orderId).tasks[0]!.used, 0);
  db.close();
});
