// A cancelled order is never revived.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { addReviewedTask, addTask, blockOrder, claimAttempt, createOrder, type Db, openDb, orderById } from "../src/db.ts";
import { HOME, makeRepo, PROJECT_STATE_DIR, repo, root, SF_STATE_DIR, sf } from "./env.ts";
import { fakeModel, withoutPi } from "./fake.ts";
import { foremanFactory } from "./foreman-factory.ts";

makeRepo(foremanFactory());
const model = await fakeModel(SF_STATE_DIR!, HOME!);

function withDb<T>(run: (db: Db) => T): T {
  const db = openDb(join(PROJECT_STATE_DIR, "sf.sqlite"));
  try {
    return run(db);
  } finally {
    db.close();
  }
}

/** A new order that is then cancelled, with its first event unsettled. */
const cancelled = (slug: string) =>
  withDb((db) => {
    const made = createOrder(db, {
      factory: "t", repo, slug, title: slug, goal: "g", direct: true, definitionHash: "h",
    });
    db.prepare("UPDATE orders SET state = 'cancelled' WHERE order_id = ?").run(made.orderId);
    return made;
  });

const rows = (sql: string) => withDb((db) => db.prepare(sql).all().map((row) => ({ ...row })));
const work = () => [rows("SELECT * FROM tasks"), rows("SELECT * FROM attempts")];

test("a cancelled order is not blocked", () => {
  const { orderId } = cancelled("cancel-block");
  const state = () => [withDb((db) => orderById(db, orderId)), rows("SELECT * FROM outbox")];
  const before = state();

  assert.equal(withDb((db) => blockOrder(db, orderId, "stuck")), false);
  assert.deepEqual(state(), before);
});

test("a cancelled order takes no task and no attempt", () => {
  const { orderId } = cancelled("cancel-work");
  const before = work();
  const task = { role: "implementer", brief: "b", checks: [] };
  const refused = { message: `work order ${orderId} is cancelled` };

  assert.throws(() => withDb((db) => addTask(db, orderId, task)), refused);
  assert.throws(
    () => withDb((db) => addReviewedTask(db, orderId, task, { reviewRole: "reviewer", eventId: "e" })),
    refused,
  );
  assert.throws(
    () =>
      withDb((db) =>
        claimAttempt(db, {
          factory: "t", repo, slug: "cancel-work", title: "t", goal: "g", definitionHash: "h", role: "implementer",
          checks: [], eventId: "new", minutes: 1, lastRunDir: 0, runDir: (id) => join(root, id),
        }),
      ),
    refused,
  );
  assert.deepEqual(work(), before);
});

test("a wake settles a cancelled order's events without asking the foreman", { skip: withoutPi }, () => {
  const { orderId } = cancelled("cancel-wake");

  const result = sf(["wake-run", orderId]);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(rows("SELECT 1 FROM events WHERE order_id = 't/cancel-wake' AND settled_at IS NULL"), []);
  assert.equal(model.prompts["cancel-wake"], undefined);
  assert.deepEqual(rows("SELECT 1 FROM attempts WHERE order_id = 't/cancel-wake'"), []);
});
