// `churn release`: the owner overrules the lead (ADR 0037).
import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { statePaths } from "@churn/journal";
import {
  addInput, addMerge, addTask, blockIfIdle, blockOrder, claimAttempt, claimTask, createOrder, type Db, endLeadRun, finishAttempt, HELD,
  holdOrder, mergeRefusal, openDb, orderById, ownerHold, queueDigest, queuedCandidates, queuedStart, releasedOrders,
  releaseOrder, replyStep, rosterRows, setLeadWaits, setMerged, settleEvent, settleStopped, unhandledOrders, waitsFor,
} from "../../src/db.ts";
import { reconcile } from "../../src/reconcile.ts";
import {
  hc, HOME, makeRepo, PROJECT_STATE_DIR, repo, root, CHURN_STATE_DIR, churn, TEST_LIMIT_MS, terminals, until,
} from "../env.ts";
import { type Call, fakeModel } from "../fake.ts";
import { foremanFactory } from "../foreman-factory.ts";
import { drained, pending, waking } from "../wait-state.ts";

// Policy auto, so that the foreman has its merge tool.
const factory = foremanFactory();
factory[".factory/factory.yaml"] = factory[".factory/factory.yaml"]!.replace("target: main\n", "target: main\n    policy: auto\n");
makeRepo(factory);
const model = await fakeModel(CHURN_STATE_DIR!, HOME!);

function withDb<T>(run: (db: ReturnType<typeof openDb>) => T): T {
  const db = openDb(join(PROJECT_STATE_DIR, "churn.sqlite"));
  try {
    return run(db);
  } finally {
    db.close();
  }
}

const make = (slug: string, extra: Partial<Parameters<typeof createOrder>[1]> = {}) =>
  withDb((db) =>
    createOrder(db, { factory: "t", repo, slug, title: slug, goal: "g", direct: true, definitionHash: "h", ...extra }),
  );

const leadWait = (orderId: string, dependency: string) =>
  withDb((db) => setLeadWaits(db, repo, [{ order: orderId, waitsFor: [dependency], reason: "why" }]));

const waitsOf = (orderId: string) => withDb((db) => waitsFor(db, orderId).map((wait) => [wait.order, wait.reason]));
const rowOf = (orderId: string) =>
  withDb((db) => ({ ...db.prepare("SELECT state, reason, owner_released FROM orders WHERE order_id = ?").get(orderId) }));
const shown = (orderId: string) =>
  withDb((db) => rosterRows(db).find((row: any) => row.order_id === orderId)) as any;
const dependencies = (orderId: string) =>
  withDb((db) => db.prepare("SELECT depends_on, reason FROM order_dependencies WHERE order_id = ?").all(orderId));
const count = (sql: string, orderId: string) => withDb((db) => db.prepare(sql).all(orderId).length);
const attemptsOf = (orderId: string) => count("SELECT 1 FROM attempts WHERE order_id = ?", orderId);
/** `churn release` makes the file before it exits, if it starts a wake. */
const woken = (slug: string) => existsSync(join(PROJECT_STATE_DIR, "orders", slug, "wake.log"));

function release(orderId: string, slug: string) {
  const result = churn(["release", orderId]);
  assert.equal(result.status, 0, result.stderr);
  const printed = JSON.parse(result.stdout);
  assert.deepEqual([printed.order, printed.slug], [orderId, slug]);
}

test("a released order starts, and the lead cannot make it wait again", { timeout: 120_000 }, async () => {
  const { orderId: first } = make("rel-first");
  const { orderId } = make("rel-held");
  leadWait(orderId, first);

  release(orderId, "rel-held");
  assert.deepEqual(waitsOf(orderId), []);
  await until(() => model.prompts["rel-held"] && !waking(orderId), "the foreman to be asked about rel-held");

  leadWait(orderId, first);
  assert.deepEqual(waitsOf(orderId), []);
});

test("a queued start of a released order happens", { timeout: 120_000 }, async () => {
  const { orderId: first } = make("rel-queue-first");
  const { orderId, eventId } = make("rel-queued");
  leadWait(orderId, first);
  const brief = "Do it.\n\nstub:\nwrite fixed yes\nsay Did it.\\nCOMMIT: fix: add the fixed marker\\nOUTCOME: done";
  withDb((db) => addTask(db, orderId, { role: "implementer", brief, checks: [] }));
  const claimed = withDb((db) =>
    claimTask(db, {
      orderId, n: 1, eventId, starterPid: process.pid, attempts: 2, workers: 100,
      minutes: { implementer: 1 }, lastRunDir: () => 0, runDir: (id) => join(root, id),
    }),
  );
  assert.deepEqual(claimed, { queued: true });
  withDb((db) => settleEvent(db, eventId));

  release(orderId, "rel-queued");
  await until(
    // The order of the reads matters: an attempt's end changes its task and adds its event in one step.
    () =>
      attemptsOf(orderId) === 1 &&
      count("SELECT 1 FROM tasks WHERE order_id = ? AND state = 'running'", orderId) === 0 &&
      !pending(orderId) &&
      !waking(orderId),
    `${orderId} to settle`,
  );
  assert.equal(attemptsOf(orderId), 1);
  assert.equal(count("SELECT 1 FROM queued_starts WHERE order_id = ?", orderId), 0);
});

test("a released order still waits for the slices before it", () => {
  const { orderId: slice } = make("rel-slice-first");
  const { orderId: other } = make("rel-slice-other");
  const { orderId } = make("rel-slice", { dependsOn: [slice] });
  leadWait(orderId, other);
  // A wait, the lead's or a mandatory one, is no step of the owner's.
  assert.equal(shown(orderId).ownerAction, null);

  release(orderId, "rel-slice");
  assert.deepEqual(waitsOf(orderId), [[slice, null]]);
  assert.equal(shown(orderId).ownerAction, null);
  assert.equal(woken("rel-slice"), false);
});

test("an open order that waits for nothing can be released", () => {
  const { orderId: first } = make("rel-free-first");
  const { orderId } = make("rel-free");

  release(orderId, "rel-free");
  assert.equal(rowOf(orderId).owner_released, 1);
  leadWait(orderId, first);
  assert.deepEqual(waitsOf(orderId), []);
});

test("a released blocked order stays blocked", () => {
  const { orderId: first } = make("rel-blocked-first");
  const { orderId } = make("rel-blocked");
  leadWait(orderId, first);
  withDb((db) => blockOrder(db, orderId, "stuck", replyStep(orderId)));
  const before = shown(orderId);
  assert.deepEqual(before.ownerAction, { kind: "reply" });

  release(orderId, "rel-blocked");
  assert.deepEqual([shown(orderId).ownerAction, shown(orderId).reason], [before.ownerAction, before.reason]);
  assert.doesNotMatch(before.reason, /churn release/);
  assert.deepEqual(waitsOf(orderId), []);
  assert.deepEqual(rowOf(orderId), { state: "blocked", reason: "stuck", owner_released: 1 });
  assert.equal(woken("rel-blocked"), false);
});

test("a released order that is held for the lead stays held until the run ends", () => {
  // A repository of its own: the end of a run also returns older orders of its repository.
  const { orderId } = make("rel-pending", { repo: "/rel-pending", leadPid: process.pid });

  release(orderId, "rel-pending");
  assert.equal(woken("rel-pending"), false);
  assert.deepEqual(withDb((db) => endLeadRun(db, "/rel-pending", process.pid)), [{ orderId, slug: "rel-pending" }]);
});

/** A database of its own, with a way to make orders in it and to claim an attempt of an order's first task. */
function holds(name: string) {
  const db = openDb(join(root, `holds-${name}.sqlite`));
  const order = (slug: string, extra: Partial<Parameters<typeof createOrder>[1]> = {}) =>
    createOrder(db, { factory: "t", repo, slug, title: slug, goal: "g", direct: true, definitionHash: "h", ...extra });
  const claim = (orderId: string, eventId: string) => {
    addTask(db, orderId, { role: "implementer", brief: "b", checks: [] });
    const claimed = claimTask(db, {
      orderId, n: 1, note: "a note", eventId, starterPid: process.pid, attempts: 1, workers: 100,
      minutes: { implementer: 1 }, lastRunDir: () => 0, runDir: (id) => join(root, id),
    });
    assert.ok("attemptId" in claimed, JSON.stringify(claimed));
    return claimed.attemptId;
  };
  return { db, order, claim };
}

const all = (db: Db, sql: string) => db.prepare(sql).all().map((row) => ({ ...row }));
const queuedRows = (db: Db) => all(db, "SELECT order_id, n, note, event_id FROM queued_starts");

test("a hold is stored with its owner, and a new one replaces it", () => {
  const { db, order } = holds("store");
  const { orderId } = order("a");
  const { orderId: target } = order("b");
  assert.equal(ownerHold(db, orderId), undefined);

  assert.deepEqual(holdOrder(db, orderId, "ann"), { held: true, stopped: [] });
  assert.equal(ownerHold(db, orderId)!.by, "ann");
  assert.equal(ownerHold(db, orderId)!.until, null);
  assert.ok(ownerHold(db, orderId)!.at);

  holdOrder(db, orderId, "bob", target);
  assert.deepEqual([ownerHold(db, orderId)!.by, ownerHold(db, orderId)!.until], ["bob", target]);
  assert.equal(all(db, "SELECT 1 FROM holds").length, 1);
  db.close();
});

test("a refused hold changes nothing", () => {
  const { db, order, claim } = holds("refused");
  const { orderId, eventId } = order("a");
  const { orderId: waiter } = order("waiter", { dependsOn: [orderId] });
  const { orderId: led } = order("led");
  const { orderId: held } = order("held");
  const { orderId: other } = order("other", { repo: "/other" });
  const { orderId: cancelled } = order("cancelled");
  const { orderId: merged } = order("merged");
  db.prepare("UPDATE orders SET state = 'cancelled' WHERE order_id = ?").run(cancelled);
  setMerged(db, merged, "c");
  setLeadWaits(db, repo, [{ order: led, waitsFor: [orderId], reason: "why" }]);
  holdOrder(db, held, "ann", led);
  claim(orderId, eventId);
  const snapshot = () => [all(db, "SELECT * FROM holds"), all(db, "SELECT * FROM attempts"), all(db, "SELECT * FROM events")];
  const before = snapshot();

  const refused = (target: string, message: RegExp) => assert.throws(() => holdOrder(db, orderId, "ann", target), message);
  refused(orderId, /until itself/);
  refused("t/unknown", /no work order/);
  refused(cancelled, /is cancelled/);
  refused(other, /another project/);
  // A required wait, a lead's wait, and a hold until a merge, each closing a cycle.
  refused(waiter, /the waits make a cycle/);
  refused(led, /the waits make a cycle/);
  refused(held, /the waits make a cycle/);
  assert.throws(() => holdOrder(db, merged, "ann"), /is merged/);
  assert.throws(() => holdOrder(db, cancelled, "ann"), /is cancelled/);
  // The lead may not close a cycle with a hold either.
  assert.throws(() => setLeadWaits(db, repo, [{ order: led, waitsFor: [held], reason: "why" }]), /make a cycle/);
  // A merge that lives, and one that died.
  for (const pid of [process.ppid, 2 ** 30]) {
    db.prepare("INSERT OR REPLACE INTO merges (order_id, pid, asked_at, doing, asked_by) VALUES (?, ?, 'a', 'waiting', 'owner')")
      .run(orderId, pid);
    assert.throws(() => holdOrder(db, orderId, "ann"), /a merge that has not ended/);
    assert.throws(() => holdOrder(db, orderId, "ann", merged), /a merge that has not ended/);
  }
  assert.deepEqual(snapshot(), before);
  db.close();
});

test("a hold until a merged order changes nothing", () => {
  const { db, order, claim } = holds("noop");
  const { orderId, eventId } = order("a");
  const { orderId: target } = order("b");
  const { orderId: merged } = order("c");
  claim(orderId, eventId);
  holdOrder(db, orderId, "ann", target);
  setMerged(db, merged, "c");
  const before = [all(db, "SELECT * FROM holds"), all(db, "SELECT * FROM attempts")];

  assert.deepEqual(holdOrder(db, orderId, "bob", merged), { held: false });
  assert.deepEqual([all(db, "SELECT * FROM holds"), all(db, "SELECT * FROM attempts")], before);
  db.close();
});

test("a release queues a stopped attempt's task once, after its stop settles, with its note and event", () => {
  const { db, order, claim } = holds("resume");
  const { orderId, eventId } = order("a");
  const id = claim(orderId, eventId);
  settleEvent(db, eventId);

  assert.deepEqual(holdOrder(db, orderId, "ann"), { held: true, stopped: [id] });
  assert.deepEqual(all(db, "SELECT result, stopped_by, event_id FROM attempts"), [
    { result: "stopped", stopped_by: "hold", event_id: eventId },
  ]);
  releaseOrder(db, orderId);
  assert.deepEqual(queuedRows(db), []);
  assert.equal(settleStopped(db, id), true);
  const queued = [{ order_id: orderId, n: 1, note: "a note", event_id: eventId }];
  assert.deepEqual(queuedRows(db), queued);
  assert.equal(queuedStart(db, orderId)!.event.eventId, eventId);
  releaseOrder(db, orderId);
  assert.deepEqual(queuedRows(db), queued);

  // The one attempt that the task has is still unused.
  const again = claimTask(db, {
    orderId, n: 1, eventId, starterPid: process.pid, attempts: 1, workers: 100,
    minutes: { implementer: 1 }, lastRunDir: () => 0, runDir: (id) => join(root, id), fromQueue: true,
  });
  assert.ok("attemptId" in again, JSON.stringify(again));
  releaseOrder(db, orderId);
  assert.deepEqual(queuedRows(db), []);
  db.close();
});

test("a manual attempt without a stored event resumes by a settled one, and stays away from the foreman", () => {
  const { db } = holds("manual");
  const claimed = claimAttempt(db, {
    factory: "t", repo, slug: "m", title: "m", goal: "g", definitionHash: "h", role: "implementer", checks: [],
    eventId: "external", minutes: 1, lastRunDir: 0, runDir: (id) => join(root, id),
  });
  assert.ok("attemptId" in claimed);
  holdOrder(db, "t/m", "ann");
  settleStopped(db, claimed.attemptId);
  assert.deepEqual(queuedRows(db), []);
  releaseOrder(db, "t/m");

  const [event] = all(db, "SELECT event_id, kind, settled_at FROM events");
  assert.equal(event!.kind, "attempt_ended");
  assert.ok(event!.settled_at);
  assert.deepEqual(queuedRows(db), [{ order_id: "t/m", n: 1, note: null, event_id: event!.event_id }]);
  assert.deepEqual(all(db, "SELECT event_id FROM attempts"), [{ event_id: "external" }]);
  db.close();
});

test("a merge of the awaited order ends only the hold, and a release also overrules the lead", () => {
  const { db, order, claim } = holds("expiry");
  const { orderId: target } = order("target");
  const { orderId: required } = order("required");
  const { orderId: led } = order("led");
  const { orderId } = order("a", { dependsOn: [required] });
  const stopped = () => db.prepare("SELECT released_at FROM holds WHERE order_id = ?").get(orderId)!.released_at;
  const overruled = () => db.prepare("SELECT owner_released FROM orders WHERE order_id = ?").get(orderId)!.owner_released;
  setLeadWaits(db, repo, [{ order: orderId, waitsFor: [led], reason: "why" }]);
  holdOrder(db, orderId, "ann", target);
  db.prepare("UPDATE orders SET updated_at = 'before' WHERE order_id = ?").run(orderId);

  setMerged(db, target, "c");
  assert.equal(ownerHold(db, orderId), undefined);
  assert.equal(stopped(), null);
  assert.equal(overruled(), 0);
  assert.deepEqual(waitsFor(db, orderId).map((wait) => wait.order), [required, led]);
  assert.notEqual(db.prepare("SELECT updated_at FROM orders WHERE order_id = ?").get(orderId)!.updated_at, "before");

  holdOrder(db, orderId, "ann");
  releaseOrder(db, orderId);
  assert.ok(stopped());
  assert.equal(overruled(), 1);
  assert.deepEqual(waitsFor(db, orderId).map((wait) => wait.order), [required]);

  // A merge of the awaited order queues the stopped work, and a block stays and queues none.
  const { orderId: next } = order("next");
  const { orderId: running, eventId: runningEvent } = order("running");
  const { orderId: blocked, eventId: blockedEvent } = order("blocked");
  for (const [held, event] of [[running, runningEvent], [blocked, blockedEvent]] as const) {
    const id = claim(held, event);
    holdOrder(db, held, "ann", next);
    settleStopped(db, id);
  }
  blockOrder(db, blocked, "stuck", replyStep(blocked));
  assert.deepEqual(queuedRows(db), []);
  setMerged(db, next, "c");
  assert.deepEqual(queuedRows(db).map((row) => row.order_id), [running]);
  releaseOrder(db, blocked);
  assert.deepEqual([orderById(db, blocked).state, orderById(db, blocked).reason], ["blocked", "stuck"]);
  assert.equal(queuedRows(db).length, 1);
  db.close();
});

/** Asks to start the order's first task for an event. */
const start = (db: Db, orderId: string, eventId: string, fromQueue = false) =>
  claimTask(db, {
    orderId, n: 1, eventId, starterPid: process.pid, attempts: 3, workers: 100,
    minutes: { implementer: 1 }, lastRunDir: () => 0, runDir: (id) => join(root, id), fromQueue,
  });
const ids = (orders: { orderId: string }[]) => orders.map((order) => order.orderId);

test("a stopped task that is queued or claimed another way is not resumed again", () => {
  const { db, order, claim } = holds("stale-resume");
  const resumeOf = (orderId: string) => db.prepare("SELECT resume FROM holds WHERE order_id = ?").get(orderId)!.resume;

  // The foreman's start is queued while the order is held.
  const { orderId: queued, eventId } = order("queued");
  const first = claim(queued, eventId);
  holdOrder(db, queued, "ann");
  settleStopped(db, first);
  assert.deepEqual(start(db, queued, "decided"), { queued: true });
  assert.equal(resumeOf(queued), "[]");
  releaseOrder(db, queued);
  const run = start(db, queued, "decided", true);
  assert.ok("attemptId" in run, JSON.stringify(run));
  finishAttempt(db, run.attemptId, false);
  assert.deepEqual(queuedRows(db), []);

  // A blocked order is released, reopened by a reply, and its task is started.
  const { orderId: blocked, eventId: blockedEvent } = order("blocked");
  const stopped = claim(blocked, blockedEvent);
  holdOrder(db, blocked, "ann");
  settleStopped(db, stopped);
  blockOrder(db, blocked, "stuck", replyStep(blocked));
  releaseOrder(db, blocked);
  const again = start(db, blocked, addInput(db, blocked, "go on"));
  assert.ok("attemptId" in again, JSON.stringify(again));
  assert.equal(resumeOf(blocked), "[]");
  finishAttempt(db, again.attemptId, false);
  assert.deepEqual(queuedRows(db), []);
  db.close();
});

test("a held order is not selected to start or to wake, and its start is queued", () => {
  const { db, order } = holds("selection");
  const { orderId, eventId } = order("a");
  addTask(db, orderId, { role: "implementer", brief: "b", checks: [] });
  holdOrder(db, orderId, "ann");

  assert.deepEqual(start(db, orderId, eventId), { queued: true });
  assert.equal(queuedStart(db, orderId)!.event.eventId, eventId);
  assert.deepEqual(start(db, orderId, eventId, true), { queued: true });
  assert.equal(queuedRows(db).length, 1);
  assert.deepEqual(all(db, "SELECT 1 FROM attempts"), []);
  assert.deepEqual([queuedCandidates(db), releasedOrders(db), unhandledOrders(db)], [[], [], []]);
  db.prepare("UPDATE orders SET lead_pid = 1 WHERE order_id = ?").run(orderId);
  assert.deepEqual(endLeadRun(db, repo, 1), []);

  releaseOrder(db, orderId);
  for (const selected of [queuedCandidates(db), releasedOrders(db), unhandledOrders(db)]) {
    assert.deepEqual(ids(selected), [orderId]);
  }
  db.prepare("UPDATE orders SET lead_pid = 1 WHERE order_id = ?").run(orderId);
  assert.deepEqual(ids(endLeadRun(db, repo, 1)), [orderId]);
  db.close();
});

test("a lost wake of a lifted hold is recovered once the required and lead waits have merged", () => {
  for (const lift of ["release", "expiry"]) {
    const { db, order } = holds(`recover-${lift}`);
    const { orderId: target } = order("target");
    const { orderId: required } = order("required");
    const { orderId: led } = order("led");
    const { orderId } = order("a", { dependsOn: [required] });
    setLeadWaits(db, repo, [{ order: orderId, waitsFor: [led], reason: "why" }]);
    holdOrder(db, orderId, "ann", target);
    const woken = () => ids(releasedOrders(db)).includes(orderId);

    if (lift === "release") releaseOrder(db, orderId);
    else setMerged(db, target, "c");
    assert.equal(woken(), false);
    setMerged(db, required, "c");
    // Only the explicit release overrules the lead.
    assert.equal(woken(), lift === "release");
    setMerged(db, led, "c");
    assert.equal(woken(), true);
    blockOrder(db, orderId, "stuck", replyStep(orderId));
    releaseOrder(db, orderId);
    assert.equal(woken(), false);
    assert.equal(orderById(db, orderId).state, "blocked");
    db.close();
  }
});

test("a lifted hold wakes queued resumed work, but hands no manual order's events to the foreman", () => {
  const { db } = holds("manual-wake");
  const manual = {
    factory: "t", repo, slug: "m", title: "m", goal: "g", definitionHash: "h", role: "implementer", checks: [],
    minutes: 1, lastRunDir: 0, runDir: (id: string) => join(root, id),
  };
  const first = claimAttempt(db, manual);
  assert.ok("attemptId" in first);
  finishAttempt(db, first.attemptId, true);
  holdOrder(db, "t/m", "ann");
  releaseOrder(db, "t/m");
  assert.deepEqual([releasedOrders(db), unhandledOrders(db)], [[], []]);

  const second = claimAttempt(db, manual);
  assert.ok("attemptId" in second);
  holdOrder(db, "t/m", "ann");
  settleStopped(db, second.attemptId);
  releaseOrder(db, "t/m");
  db.prepare("UPDATE events SET settled_at = 'then'").run();
  // The queue starts it, and no event wakes it.
  assert.deepEqual([ids(queuedCandidates(db)), releasedOrders(db)], [["t/m"], []]);
  db.close();
});

test("a held order refuses a manual attempt, but still answers for an event that has one", () => {
  const { db, order } = holds("attempt");
  const { orderId } = order("a");
  const claim = (eventId: string) =>
    claimAttempt(db, {
      factory: "t", repo, slug: "a", title: "a", goal: "g", definitionHash: "h", role: "implementer", checks: [],
      eventId, minutes: 1, lastRunDir: 0, runDir: (id) => join(root, id),
    });
  claim("first");
  holdOrder(db, orderId, "ann");
  const before = all(db, "SELECT * FROM attempts");

  assert.throws(
    () => claim("second"),
    (error: Error) => error.message.startsWith(HELD) && error.message.includes(`churn release ${orderId}`),
  );
  assert.ok("existing" in claim("first"));
  assert.deepEqual(all(db, "SELECT * FROM attempts"), before);
  db.close();
});

test("a queued start outlasts a stop that is not settled", () => {
  const { db, order, claim } = holds("pending");
  const { orderId, eventId } = order("a");
  const id = claim(orderId, "other");
  db.prepare("INSERT INTO queued_starts (order_id, n, note, event_id, queued_at) VALUES (?, 1, NULL, ?, 'q')")
    .run(orderId, eventId);
  holdOrder(db, orderId, "ann");

  assert.equal(queuedStart(db, orderId), undefined);
  assert.equal(queuedRows(db).length, 1);
  releaseOrder(db, orderId);
  assert.equal(queuedStart(db, orderId), undefined);
  assert.equal(queuedRows(db).length, 1);
  settleStopped(db, id);
  assert.equal(queuedStart(db, orderId)!.event.eventId, eventId);
  db.close();
});

test("a held order is not blocked for being idle", () => {
  const { db, order } = holds("idle");
  const { orderId, eventId } = order("a");
  settleEvent(db, eventId);
  holdOrder(db, orderId, "ann");

  assert.equal(blockIfIdle(db, orderId, "idle"), false);
  assert.equal(orderById(db, orderId).state, "open");
  releaseOrder(db, orderId);
  assert.equal(blockIfIdle(db, orderId, "idle"), true);
  db.close();
});

test("a held order that could merge is refused to the owner and to the foreman", () => {
  const { db, order, claim } = holds("merge");
  const { orderId, eventId } = order("a");
  finishAttempt(db, claim(orderId, eventId), true);
  assert.equal(mergeRefusal(db, orderId, "owner"), undefined);
  holdOrder(db, orderId, "ann");

  for (const by of ["owner", "foreman"] as const) {
    const refusal = addMerge(db, orderId, by, () => assert.fail("the merge started"));
    assert.ok(refusal!.startsWith(HELD), refusal);
    assert.equal(refusal!.endsWith("Stop now."), by === "foreman");
  }
  assert.deepEqual(all(db, "SELECT 1 FROM merges"), []);
  releaseOrder(db, orderId);
  assert.equal(mergeRefusal(db, orderId, "owner"), undefined);

  // The hold is named only when nothing else refuses.
  const { orderId: empty } = order("empty");
  holdOrder(db, empty, "ann");
  assert.equal(mergeRefusal(db, empty, "foreman"), "the work order has no task");
  holdOrder(db, orderId, "ann");
  assert.equal(mergeRefusal(db, orderId, "foreman", true), "the change has no review");
  db.close();
});

test("the lead sees the order that a hold lasts until, once, and cannot clear the hold", () => {
  const { db, order } = holds("digest");
  const { orderId: target } = order("target");
  const { orderId } = order("a");
  const { orderId: both } = order("both", { dependsOn: [target] });
  holdOrder(db, orderId, "ann", target);
  holdOrder(db, both, "ann", target);
  const waitsIn = (id: string) => queueDigest(db, repo).find((row) => row.id === id)!.waits.map((wait) => wait.order);

  assert.deepEqual([waitsIn(orderId), waitsIn(both)], [[target], [target]]);
  setLeadWaits(db, repo, [{ order: orderId, waitsFor: [], reason: "why" }]);
  assert.equal(ownerHold(db, orderId)!.until, target);
  assert.throws(() => setLeadWaits(db, repo, [{ order: target, waitsFor: [orderId], reason: "why" }]), /make a cycle/);
  releaseOrder(db, orderId);
  assert.deepEqual(waitsIn(orderId), []);
  db.close();
});

const options = { timeout: TEST_LIMIT_MS };

/** A brief whose stub worker does this and reports done. */
const work = (subject: string, ...lines: string[]) => `Do it.\n\nstub:\n${[...lines, `say Did it.\\nCOMMIT: ${subject}\\nOUTCOME: done`].join("\n")}`;
const startOne = (brief: string): Call[] => [["add_task", { role: "implementer", brief }], ["start_attempt", { task: 1 }]];
const rows = (sql: string, orderId: string) =>
  withDb((db) => db.prepare(sql).all(orderId).map((row) => ({ ...row }))) as any[];
const attemptRows = (orderId: string) =>
  rows("SELECT result, stopped_by, ended_at, run_dir FROM attempts WHERE order_id = ? ORDER BY rowid", orderId);
const unsettledOf = (orderId: string) => count("SELECT 1 FROM events WHERE order_id = ? AND settled_at IS NULL", orderId);
const queuedOf = (orderId: string) => count("SELECT 1 FROM queued_starts WHERE order_id = ?", orderId);
const passed = (orderId: string) =>
  until(
    () =>
      count("SELECT 1 FROM tasks WHERE order_id = ? AND state = 'passed'", orderId) === 1 &&
      !pending(orderId) &&
      !waking(orderId),
    `${orderId} to pass`,
  );

function hold(orderId: string, slug: string, ...args: string[]) {
  const result = churn(["hold", orderId, ...args]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, `${JSON.stringify({ order: orderId, slug, held: true })}\n`);
  return result;
}

function textFile(name: string, text: string) {
  const path = join(root, name);
  writeFileSync(path, text);
  return path;
}

/** What `churn reconcile` does, but only for this project's database. */
async function reconcileProject() {
  const db = openDb(join(PROJECT_STATE_DIR, "churn.sqlite"));
  try {
    await reconcile(db, hc, statePaths(process.env, "t"));
  } finally {
    db.close();
  }
}

test("an unstarted held order is started by nothing, and once by its release", options, async () => {
  model.scripts["hold-unstarted"] = (prompt) =>
    prompt.includes("a new work order") ? startOne(work("fix: add the fixed marker", "write fixed yes")) : [];
  const { orderId } = make("hold-unstarted");
  hold(orderId, "hold-unstarted");

  assert.equal(churn(["wake-run", orderId]).status, 0);
  assert.equal(churn(["say", orderId, "--text-file", textFile("hold-unstarted.say", "Go.")]).status, 0);
  await reconcileProject();
  const brief = textFile("hold-unstarted.brief", "# x\n");
  const started = churn(["start", "implementer", "--brief", brief, "--order", "hold-unstarted"]);
  assert.equal(started.status, 1);
  assert.match(started.stderr, new RegExp(HELD));
  await drained(`main.ts wake-run ${orderId}$`);
  assert.deepEqual([model.prompts["hold-unstarted"], attemptsOf(orderId), unsettledOf(orderId)], [undefined, 0, 2]);

  release(orderId, "hold-unstarted");
  await passed(orderId);
  assert.equal(attemptsOf(orderId), 1);
});

test("a running attempt is stopped uncounted, keeps its files, and resumes once", options, async () => {
  const gate = join(root, "hold-running.gate");
  model.scripts["hold-running"] = (prompt) =>
    prompt.includes("a new work order") ? startOne(work("fix: add the fixed marker", "write kept yes", `wait ${gate}`, "write fixed yes")) : [];
  const { orderId } = make("hold-running");
  assert.equal(churn(["wake", orderId]).status, 0);
  const kept = join(`${repo}.churn-hold-running`, "kept");
  try {
    await until(() => existsSync(kept) && !waking(orderId), "the worker to write its file");
    hold(orderId, "hold-running");
    await until(() => attemptRows(orderId)[0].ended_at, "the stop to settle");
    assert.deepEqual(attemptRows(orderId).map((a) => [a.result, a.stopped_by]), [["stopped", "hold"]]);
    assert.ok(existsSync(kept));
  } finally {
    writeFileSync(gate, "");
  }

  release(orderId, "hold-running");
  await passed(orderId);
  release(orderId, "hold-running");
  await drained(`main.ts wake-run ${orderId}$`);
  assert.deepEqual(attemptRows(orderId).map((a) => a.result), ["stopped", "reported"]);
  assert.equal(model.prompts["hold-running"]!.length, 2);
});

test("a manual order resumes without its old events reaching the foreman", options, async () => {
  const gate = join(root, "hold-manual.gate");
  const brief = textFile("hold-manual.brief", `# Work\n\n${work("feat: retain the marker", "write kept yes", `wait ${gate}`)}\n`);
  const run = () => churn(["start", "implementer", "--brief", brief, "--order", "hold-manual"]);
  const orderId = "t/hold-manual";
  assert.equal(run().status, 0);
  try {
    await until(() => existsSync(join(`${repo}.churn-hold-manual`, "kept")), "the worker to write its file");
    // As an earlier attempt's end leaves it: an event that no foreman settles.
    withDb((db) =>
      db
        .prepare(
          "INSERT INTO events (event_id, order_id, kind, payload, created_at) VALUES ('stale', ?, 'attempt_ended', '{}', 'a')",
        )
        .run(orderId),
    );
    hold(orderId, "hold-manual");
    await until(() => attemptRows(orderId)[0].ended_at, "the stop to settle");
  } finally {
    writeFileSync(gate, "");
  }

  release(orderId, "hold-manual");
  await until(() => attemptRows(orderId)[1]?.ended_at && !waking(orderId), "the resumed attempt to end");
  assert.deepEqual(attemptRows(orderId).map((a) => a.result), ["stopped", "reported"]);
  assert.equal(model.prompts["hold-manual"], undefined);
  assert.equal(rowOf(orderId).state, "open");
});

test("churn wake still hands a manual order's events to the foreman", options, async () => {
  const orderId = "t/wake-manual";
  withDb((db) => {
    const claimed = claimAttempt(db, {
      factory: "t", repo, slug: "wake-manual", title: "m", goal: "g", definitionHash: "h", role: "implementer",
      checks: [], minutes: 1, lastRunDir: 0, runDir: (id) => join(root, id),
    });
    assert.ok("attemptId" in claimed);
    finishAttempt(db, claimed.attemptId, true);
  });

  assert.equal(churn(["wake", orderId]).status, 0);
  await until(() => model.prompts["wake-manual"] && !waking(orderId), "the foreman to be asked");
  assert.equal(unsettledOf(orderId), 0);
});

test("a reconcile recovers the wake that a merge lost, but not past a wait of the lead", options, async () => {
  const { orderId: target } = make("hold-until-target");
  const { orderId: led } = make("hold-until-led");
  const { orderId: free } = make("hold-until-free");
  const { orderId: waiter } = make("hold-until-waiter");
  leadWait(waiter, led);
  hold(free, "hold-until-free", "--until", target);
  hold(waiter, "hold-until-waiter", "--until", target);

  withDb((db) => setMerged(db, target, "c"));
  await reconcileProject();
  await until(() => model.prompts["hold-until-free"] && !waking(free), "the foreman to be asked");
  assert.equal(woken("hold-until-waiter"), false);

  release(waiter, "hold-until-waiter");
  await until(() => model.prompts["hold-until-waiter"] && !waking(waiter), "the foreman to be asked");
});

test("a hold that wins while the foreman starts a task queues it, and it starts once", options, async () => {
  const { orderId } = make("hold-deciding");
  model.scripts["hold-deciding"] = (prompt) => {
    if (!prompt.includes("a new work order")) return [];
    withDb((db) => holdOrder(db, orderId, "ann"));
    return startOne(work("fix: add the fixed marker", "write fixed yes"));
  };
  assert.equal(churn(["wake", orderId]).status, 0);
  await until(() => queuedOf(orderId) === 1 && !waking(orderId), "the start to be queued");
  assert.deepEqual([attemptsOf(orderId), unsettledOf(orderId)], [0, 1]);

  release(orderId, "hold-deciding");
  await passed(orderId);
  assert.equal(attemptsOf(orderId), 1);
  assert.equal(model.prompts["hold-deciding"]!.length, 2);
});

test("a hold between the claim and the launch leaves no terminal, and release starts the task", options, async () => {
  model.scripts["hold-claimed"] = (prompt) =>
    prompt.includes("a new work order") ? startOne(work("fix: add the fixed marker", "write fixed yes")) : [];
  const { orderId } = make("hold-claimed");
  // A terminal that holds the name of the worker's, so that the wake waits before it launches.
  const blocker = await hc.run({ name: "hold-claimed-implementer", cwd: root, labels: {}, command: { argv: ["sleep", "600"] }, env: {} });
  try {
    assert.equal(churn(["wake", orderId]).status, 0);
    await until(() => attemptsOf(orderId) === 1, "the claim");
    assert.match(hold(orderId, "hold-claimed").stderr, /is still being stopped/);
  } finally {
    await hc.kill(blocker.address);
  }
  await until(() => attemptRows(orderId)[0].ended_at && !waking(orderId), "the wake to give the attempt up");
  assert.equal(unsettledOf(orderId), 1);
  assert.equal((await terminals()).filter((t) => t.labels["churn.order"] === "hold-claimed").length, 0);

  release(orderId, "hold-claimed");
  await passed(orderId);
  assert.deepEqual(attemptRows(orderId).map((a) => a.result), ["stopped", "reported"]);
});

test("a hold that wins over a merge decision defers the merge until the release", options, async () => {
  const { orderId } = make("hold-merging");
  let held = false;
  model.scripts["hold-merging"] = (prompt) => {
    if (prompt.includes("a new work order")) return startOne(work("fix: add the merge markers", "write fixed yes", "write hold-merged yes"));
    if (!held) {
      held = true;
      withDb((db) => holdOrder(db, orderId, "ann"));
    }
    return [["merge", {}]];
  };
  assert.equal(churn(["wake", orderId]).status, 0);
  await until(() => held && !waking(orderId), "the merge decision");
  assert.deepEqual([rowOf(orderId).state, unsettledOf(orderId)], ["open", 1]);
  assert.equal(count("SELECT 1 FROM merges WHERE order_id = ?", orderId), 0);

  release(orderId, "hold-merging");
  await until(() => rowOf(orderId).state === "merged" && !waking(orderId), "the merge");
  assert.equal(model.prompts["hold-merging"]!.length, 2);
});

test("a refused hold command changes nothing, and one until a merged order stops nothing", () => {
  const { orderId, eventId } = make("hold-invalid");
  const { orderId: merged } = make("hold-invalid-merged");
  withDb((db) => {
    addTask(db, orderId, { role: "implementer", brief: "b", checks: [] });
    claimTask(db, {
      orderId, n: 1, eventId, starterPid: process.pid, attempts: 2, workers: 100,
      minutes: { implementer: 1 }, lastRunDir: () => 0, runDir: (id) => join(root, id),
    });
    setMerged(db, merged, "c");
  });
  const unchanged = () => {
    assert.equal(withDb((db) => ownerHold(db, orderId)), undefined);
    assert.deepEqual(attemptRows(orderId).map((a) => a.result), ["running"]);
  };

  for (const args of [["--until", ""], ["--until="], ["--until", "t/hold-unknown"], ["--until", orderId], ["extra"]]) {
    assert.equal(churn(["hold", orderId, ...args]).status, 1, args.join(" "));
    unchanged();
  }
  assert.equal(churn(["hold", orderId], { CHURN_WORKER: "1" }).status, 1);
  const noop = churn(["hold", orderId, "--until", merged]);
  assert.equal(noop.stdout, `${JSON.stringify({ order: orderId, slug: "hold-invalid", held: false })}\n`, noop.stderr);
  unchanged();

  withDb((db) =>
    db
      .prepare("INSERT INTO merges (order_id, pid, asked_at, doing, asked_by) VALUES (?, ?, 'a', 'waiting', 'owner')")
      .run(orderId, process.pid),
  );
  const merging = churn(["hold", orderId]);
  assert.equal(merging.status, 1);
  assert.match(merging.stderr, /a merge that has not ended/);
  unchanged();
  // Neither the merge nor the attempt is real, so nothing may act on them later.
  withDb((db) => {
    db.prepare("DELETE FROM merges WHERE order_id = ?").run(orderId);
    finishAttempt(db, "hold-invalid/implementer/1", true);
  });
});

test("a merged, a cancelled and an unknown order cannot be released", () => {
  const { orderId: first } = make("rel-done-first");
  const { orderId: merged } = make("rel-merged");
  const { orderId: cancelled } = make("rel-cancelled");
  for (const orderId of [merged, cancelled]) leadWait(orderId, first);
  withDb((db) => {
    setMerged(db, merged, "c");
    db.prepare("UPDATE orders SET state = 'cancelled' WHERE order_id = ?").run(cancelled);
  });

  for (const orderId of [merged, cancelled]) {
    const before = dependencies(orderId);
    const { state } = withDb((db) => orderById(db, orderId));
    const result = churn(["release", orderId]);
    assert.equal(result.status, 1);
    assert.equal(result.stderr.trim(), `work order ${orderId} is ${state}`);
    assert.equal(rowOf(orderId).owner_released, 0);
    assert.deepEqual(dependencies(orderId), before);
  }
  const unknown = churn(["release", "t/rel-unknown"]);
  assert.equal(unknown.status, 1);
  assert.equal(unknown.stderr.trim(), "no work order t/rel-unknown");
});
