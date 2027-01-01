import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import {
  addInput, addMerge, addReviewedTask, addTask, createOrder, type Db, holdOrder, mergeRefusal, once, openDb,
  openOwnerGate, orderById, pendingOwnerGate, releaseOrder, reopenDelegated, retireTask,
} from "../../src/db.ts";
import { gateCode } from "../../src/owner-gate.ts";

const root = mkdtempSync(join(tmpdir(), "churn-owner-gate-"));
after(() => rmSync(root, { recursive: true, force: true }));

const answers = [
  { answer: "approve", to: "land", affirmative: true },
  { answer: "revise", to: "build", affirmative: false },
];

let databases = 0;
const database = () => openDb(join(root, `${++databases}.sqlite`));

/** An order whose work and review passed, and ways to run more. */
function setup(db: Db = database(), slug = "a") {
  const { orderId } = createOrder(db, {
    factory: "t", repo: "/repo", slug, title: "a title", goal: "a goal", direct: true, definitionHash: "h",
  });
  let attempts = 0;
  const run = (role: string, { state = "passed", outcome = "done", change = null as string | null } = {}) => {
    const n = addTask(db, orderId, { role, brief: "a brief", checks: [] });
    db.prepare("UPDATE tasks SET state = ? WHERE order_id = ? AND n = ?").run(state, orderId, n);
    const id = `${orderId}/${role}/${++attempts}`;
    db.prepare(
      `INSERT INTO attempts (attempt_id, order_id, task_id, starter_pid, run_dir, result, outcome, reviewed_change,
         minutes, started_at) VALUES (?, ?, ?, 1, '/run', 'reported', ?, ?, 1, ?)`,
    ).run(id, orderId, `${orderId}#${n}`, outcome, change, new Date().toISOString());
    return id;
  };
  const review = () => run("reviewer", { outcome: "approve", change: "change" });
  /** Opens the gate on a review, and returns its code. */
  const open = (attemptId: string) => {
    const code = gateCode({ order: orderId, attempt: attemptId, change: "change", digest: "digest" });
    const eventId = db.prepare("SELECT event_id FROM events WHERE order_id = ?").get(orderId)!.event_id as string;
    openOwnerGate(db, {
      attemptId, orderId, change: "change", digest: "digest", code, answers, reason: "Look at it.", eventId,
    });
    return code;
  };
  const refusals = () => (["owner", "foreman"] as const).map((by) => mergeRefusal(db, orderId, by, true));
  return { db, orderId, run, review, open, refusals };
}

const records = (db: Db) =>
  ["orders", "events", "owner_gates"].map((table) => db.prepare(`SELECT * FROM ${table}`).all().map((row) => ({ ...row })));

test("both merge actors wait for the affirmative answer", () => {
  const { db, orderId, run, review, open, refusals } = setup();
  run("implementer");
  const code = open(review());
  assert.equal(orderById(db, orderId).state, "blocked");
  assert.deepEqual(db.prepare("SELECT 1 FROM events WHERE settled_at IS NULL").all(), []);
  assert.match(mergeRefusal(db, orderId, "owner", true)!, /owner gate/);
  assert.ok(mergeRefusal(db, orderId, "foreman", true));
  assert.match(addMerge(db, orderId, "owner", () => assert.fail("started"), { review: true })!, /owner gate/);

  addInput(db, orderId, `approve ${code}\n`);
  assert.equal(orderById(db, orderId).state, "open");
  assert.deepEqual(refusals(), [undefined, undefined]);
  const payload = db.prepare("SELECT payload FROM events ORDER BY rowid DESC LIMIT 1").get()!.payload as string;
  assert.equal(JSON.parse(payload).answer, "approve");
});

test("anything but a valid reply is refused and writes nothing", () => {
  const { db, orderId, review, open } = setup();
  const stale = open(review());
  addInput(db, orderId, `revise ${stale}\nMove the button.`);
  const code = open(review());

  const before = records(db);
  for (const text of [
    "Looks good to me.", `yes ${code}`, "approve 000000000000", `approve  ${code}`, ` approve ${code}`,
    `revise ${code}`, `revise ${code}\n \n`, `approve ${stale}`, "Try again.",
  ]) {
    assert.throws(() => addInput(db, orderId, text), new RegExp(`approve ${code}`), text);
  }
  assert.deepEqual(records(db), before);

  const say = () => once(db, "say", "k", () => addInput(db, orderId, `approve ${code}`));
  const first = say();
  assert.deepEqual(say(), { result: first.result, repeated: true });
  const answered = records(db);
  for (const old of [code, stale]) {
    assert.throws(() => addInput(db, orderId, `approve ${old}`), /no longer current/);
  }
  assert.deepEqual(records(db), answered);
});

test("a revision's answer is no request for another reading, and does not permit a merge", () => {
  const { db, orderId, run, review, open, refusals } = setup();
  run("implementer");
  const code = open(review());
  const eventId = addInput(db, orderId, `revise ${code}\nMove the button.`);
  assert.match(refusals()[0]!, /owner gate/);
  const added = addReviewedTask(db, orderId, { role: "reviewer", brief: "b", checks: [] },
    { reviewRole: "reviewer", eventId });
  assert.match((added as { refused: string }).refused, /already read/);
});

test("no other way of going on permits a merge", () => {
  const { db, orderId, run, review, open, refusals } = setup();
  run("implementer", { state: "failed", outcome: "failed" });
  run("implementer");
  const code = open(review());

  assert.throws(() => reopenDelegated(db, orderId, "Try again.", "grant"), /owner gate/);
  assert.throws(() => addInput(db, orderId, "Try again."), new RegExp(code));
  holdOrder(db, orderId, "owner");
  releaseOrder(db, orderId);
  assert.ok(refusals().every(Boolean));
  retireTask(db, orderId, 1, { by: "owner", reason: "superseded", reviewRoles: ["reviewer"] });
  assert.match(refusals()[0]!, /owner gate/);
  assert.match(refusals()[1]!, /owner gate/);
  assert.equal(pendingOwnerGate(db, orderId)!.code, code);
});

