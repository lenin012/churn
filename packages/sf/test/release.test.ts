// `sf release`: the owner overrules the lead (ADR 0037).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  addTask, blockOrder, claimTask, createOrder, endLeadRun, openDb, orderById, replyStep, rosterRows, setLeadWaits,
  setMerged, settleEvent, waitsFor,
} from "../src/db.ts";
import { HOME, makeRepo, PROJECT_STATE_DIR, repo, root, SF_STATE_DIR, sf, until } from "./env.ts";
import { fakeModel, withoutPi } from "./fake.ts";
import { foremanFactory } from "./foreman-factory.ts";

makeRepo(foremanFactory());
const model = await fakeModel(SF_STATE_DIR!, HOME!);

function withDb<T>(run: (db: ReturnType<typeof openDb>) => T): T {
  const db = openDb(join(PROJECT_STATE_DIR, "sf.sqlite"));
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
const waking = (orderId: string) => spawnSync("pgrep", ["-f", `main.ts wake-run ${orderId}$`]).status === 0;
/** `sf release` makes the file before it exits, if it starts a wake. */
const woken = (slug: string) => existsSync(join(PROJECT_STATE_DIR, "orders", slug, "wake.log"));

function release(orderId: string, slug: string) {
  const result = sf(["release", orderId]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, `${JSON.stringify({ order: orderId, slug })}\n`);
}

test("a released order starts, and the lead cannot make it wait again", { skip: withoutPi, timeout: 120_000 }, async () => {
  const { orderId: first } = make("rel-first");
  const { orderId } = make("rel-held");
  leadWait(orderId, first);

  release(orderId, "rel-held");
  assert.deepEqual(waitsOf(orderId), []);
  await until(() => model.prompts["rel-held"] && !waking(orderId), "the foreman to be asked about rel-held");

  leadWait(orderId, first);
  assert.deepEqual(waitsOf(orderId), []);
});

test("a queued start of a released order happens", { skip: withoutPi, timeout: 120_000 }, async () => {
  const { orderId: first } = make("rel-queue-first");
  const { orderId, eventId } = make("rel-queued");
  leadWait(orderId, first);
  const brief = "Do it.\n\nstub:\nwrite fixed yes\nsay Did it.\\nOUTCOME: done";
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
      count("SELECT 1 FROM events WHERE order_id = ? AND settled_at IS NULL", orderId) === 0 &&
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
  assert.doesNotMatch(before.reason, /sf release/);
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
    const result = sf(["release", orderId]);
    assert.equal(result.status, 1);
    assert.equal(result.stderr.trim(), `work order ${orderId} is ${state}`);
    assert.equal(rowOf(orderId).owner_released, 0);
    assert.deepEqual(dependencies(orderId), before);
  }
  const unknown = sf(["release", "t/rel-unknown"]);
  assert.equal(unknown.status, 1);
  assert.equal(unknown.stderr.trim(), "no work order t/rel-unknown");
});
