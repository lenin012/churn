// What the roster shows of the owner's hold, and of why an attempt stopped.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import {
  addTask, blockOrder, cancelOrder, claimTask, createOrder, type Db, holdOrder, openDb, type OwnerStep, releaseOrder,
  replyStep, rosterRows, setMerged,
} from "../src/db.ts";
import { roster } from "../src/roster.ts";

const root = mkdtempSync(join(tmpdir(), "sf-hold-roster-"));
after(() => rmSync(root, { recursive: true, force: true }));

function store(name: string) {
  const db = openDb(join(root, `${name}.sqlite`));
  const order = (slug: string) =>
    createOrder(db, { factory: "t", repo: "/repo", slug, title: slug, goal: "g", direct: true, definitionHash: "h" });
  const claim = (orderId: string, eventId: string) => {
    addTask(db, orderId, { role: "implementer", brief: "b", checks: [] });
    const claimed = claimTask(db, {
      orderId, n: 1, eventId, starterPid: process.pid, attempts: 1, workers: 100,
      minutes: { implementer: 1 }, lastRunDir: () => 0, runDir: (id) => join(root, id),
    });
    assert.ok("attemptId" in claimed, JSON.stringify(claimed));
  };
  /** An open order that only the owner's hold can keep from merging. */
  const ready = (slug: string) => {
    const { orderId } = order(slug);
    addTask(db, orderId, { role: "implementer", brief: "b", checks: [] });
    db.prepare("UPDATE tasks SET state = 'passed' WHERE order_id = ?").run(orderId);
    return orderId;
  };
  return { db, order, claim, ready };
}

const shown = (db: Db, orderId: string) =>
  roster(rosterRows(db)).repos.flatMap((repo) => repo.orders).find((o: any) => o.order === orderId) as any;

const view = (db: Db, orderId: string) => {
  const { state, reason, ownerAction, hold, mergeable } = shown(db, orderId);
  return { state, reason, ownerAction, hold, mergeable };
};

const held = (db: Db, orderId: string, by: string, until: string | null = null) => {
  const { at } = db.prepare("SELECT at FROM holds WHERE order_id = ?").get(orderId)!;
  return { by, at, until };
};

const release = { kind: "release" };

test("a manual hold shows its metadata and a release action, and suppresses Merge until released", () => {
  const { db, ready } = store("manual");
  const orderId = ready("a");
  const open = { state: "open", reason: null, ownerAction: null, hold: null, mergeable: true };
  assert.deepEqual(view(db, orderId), open);

  holdOrder(db, orderId, "ann");
  assert.deepEqual(view(db, orderId), { ...open, ownerAction: release, hold: held(db, orderId, "ann"), mergeable: false });
  assert.deepEqual(
    { ...db.prepare("SELECT state, reason, owner_action FROM orders WHERE order_id = ?").get(orderId) },
    { state: "open", reason: null, owner_action: null },
  );

  releaseOrder(db, orderId);
  assert.deepEqual(view(db, orderId), open);
  db.close();
});

test("a hold until an order clears when that order merges", () => {
  const { db, order, ready } = store("merged-target");
  const { orderId: target } = order("target");
  const orderId = ready("a");
  holdOrder(db, orderId, "ann", target);
  assert.deepEqual(shown(db, orderId).hold, held(db, orderId, "ann", target));

  setMerged(db, target, "c");
  assert.deepEqual(view(db, orderId), { state: "open", reason: null, ownerAction: null, hold: null, mergeable: true });
  db.close();
});

test("a hold until a cancelled order stays until it is released", () => {
  const { db, order, ready } = store("cancelled-target");
  const { orderId: target } = order("target");
  const orderId = ready("a");
  holdOrder(db, orderId, "ann", target);
  cancelOrder(db, target);

  assert.equal(shown(db, target).state, "cancelled");
  assert.deepEqual([shown(db, orderId).hold, shown(db, orderId).ownerAction], [held(db, orderId, "ann", target), release]);

  releaseOrder(db, orderId);
  assert.deepEqual([shown(db, orderId).hold, shown(db, orderId).ownerAction], [null, null]);
  db.close();
});

test("a held blocked order keeps its diagnostic, and gets its action back on release", () => {
  const { db, ready } = store("blocked");
  const steps: [string, (orderId: string) => OwnerStep][] = [
    ["reply", replyStep],
    ["merge", (orderId) => ({ action: { kind: "merge", protectedPaths: ["p"] }, next: `\`sf merge ${orderId}\`` })],
  ];
  for (const [slug, step] of steps) {
    const orderId = ready(slug);
    blockOrder(db, orderId, "stuck", step(orderId));
    const before = view(db, orderId);
    assert.deepEqual(before.ownerAction, step(orderId).action);

    holdOrder(db, orderId, "ann");
    assert.deepEqual(view(db, orderId), {
      state: "blocked",
      reason: `stuck. \`sf release ${orderId}\``,
      ownerAction: release,
      hold: held(db, orderId, "ann"),
      mergeable: false,
    });
    assert.deepEqual(
      { ...db.prepare("SELECT reason, owner_action FROM orders WHERE order_id = ?").get(orderId) },
      { reason: "stuck", owner_action: JSON.stringify(step(orderId)) },
    );

    releaseOrder(db, orderId);
    assert.deepEqual(view(db, orderId), before);
  }
  db.close();
});

test("the roster shows why an attempt stopped", () => {
  const { db, order, claim } = store("stopped");
  const orders = ["held", "cancelled", "normal"].map((slug) => {
    const { orderId, eventId } = order(slug);
    claim(orderId, eventId);
    return orderId;
  });
  holdOrder(db, orders[0]!, "ann");
  cancelOrder(db, orders[1]!);

  assert.deepEqual(orders.map((orderId) => shown(db, orderId).tasks[0].attempts[0].stoppedBy), ["hold", "cancel", null]);
  db.close();
});
