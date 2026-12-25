// Each tool's rule, on the extension itself, with no pi and no model.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import {
  addInput, createOrder, type MergeFailure, mergeRefusal, nextEvent, openDb, orderById, recordDecision, recordMergeFailure,
  wasDecided,
} from "../src/db.ts";
import foreman, { type ForemanContext } from "../src/foreman.ts";

const state = mkdtempSync(join(tmpdir(), "sf-tools-"));
after(() => rmSync(state, { recursive: true, force: true }));
const db = openDb(join(state, "sf.sqlite"));

function orderFor(slug: string) {
  return createOrder(db, { factory: "t", repo: "/repo", slug, title: slug, goal: "g", direct: true, definitionHash: "h" }).orderId;
}

/** The tools of one run about this order and event. */
function tools(order: string, event: string, changed: Partial<ForemanContext> = {}) {
  const context: ForemanContext = {
    state,
    order,
    slug: order.split("/")[1]!,
    event,
    wakePid: process.pid,
    roles: { implementer: { minutes: 5, checks: ["unit"] } },
    attempts: 2,
    workers: 2,
    merge: false,
    ...changed,
  };
  process.env.SF_FOREMAN = JSON.stringify(context);
  const found: Record<string, (args: object) => Promise<string>> = {};
  foreman({
    registerTool: (tool) => (found[tool.name] = async (args) => (await tool.execute("c", args)).content[0]!.text),
    on: () => {},
  });
  return found as Record<"add_task" | "start_attempt" | "block" | "merge", (args: object) => Promise<string>>;
}

const set = (sql: string, ...values: string[]) => db.prepare(sql).run(...values);

test("add_task takes only a role that may have a task", async () => {
  const order = orderFor("add");
  const { add_task } = tools(order, "e-add");
  assert.match(await add_task({ role: "foreman", brief: "b" }), /^refused: "foreman" is not a role/);
  assert.match(await add_task({ role: "nobody", brief: "b" }), /^refused: "nobody" is not a role/);
  assert.equal(await add_task({ role: "implementer", brief: "b" }), "added task 1 for the implementer");
  assert.equal(await add_task({ role: "implementer", brief: "b" }), "added task 2 for the implementer");
  assert.equal(db.prepare("SELECT checks FROM tasks WHERE task_id = ?").get(`${order}#1`)!.checks, '["unit"]');
});

test("start_attempt says why it refuses", async () => {
  const order = orderFor("start");
  await tools(order, "e0").add_task({ role: "implementer", brief: "b" });
  await tools(order, "e0").add_task({ role: "implementer", brief: "b" });
  const refusal = (event: string, task: number, changed: Partial<ForemanContext> = {}) =>
    tools(order, event, changed).start_attempt({ task });

  assert.equal(await refusal("e1", 9), "refused: there is no task 9");
  assert.equal(await refusal("e1", 1, { roles: {} }), 'refused: the factory has no role "implementer" any more');
  assert.equal(await refusal("e1", 1, { workers: 0 }), "refused: 0 workers are running, which is the limit");
  assert.equal(await refusal("e1", 1), "attempt start/implementer/1 starts when you stop");
  assert.equal(await refusal("e1", 2), "refused: this event has already started an attempt");
  assert.equal(await refusal("e2", 2), "refused: task 1 is running, and only one task of a work order runs at a time");

  set("UPDATE tasks SET state = 'passed' WHERE task_id = ?", `${order}#1`);
  assert.equal(await refusal("e2", 1), "refused: task 1 is passed");
  set("UPDATE tasks SET state = 'failed' WHERE task_id = ?", `${order}#1`);
  assert.equal(await refusal("e2", 1, { attempts: 1 }), "refused: task 1 has no attempts left");
  set("UPDATE orders SET state = 'blocked' WHERE order_id = ?", order);
  assert.equal(await refusal("e2", 1), "refused: the work order is blocked");
});

test("merge exists only when the policy lets the foreman merge, and says why it refuses", async () => {
  const order = orderFor("merge");
  assert.equal(tools(order, "e").merge, undefined);
  const { merge, add_task } = tools(order, "e", { merge: true });
  const task = (state: string) => set("UPDATE tasks SET state = ? WHERE order_id = ?", state, order);

  assert.equal(await merge({}), "refused: the work order has no task");
  await add_task({ role: "implementer", brief: "b" });
  assert.equal(await merge({}), "refused: task 1 is waiting");
  task("running");
  assert.equal(await merge({}), "refused: task 1 is running");
  task("failed");
  assert.equal(await merge({}), "refused: task 1 is failed");
  task("passed");
  assert.equal(await merge({}), "the merge starts when you stop");
  set("UPDATE orders SET state = 'blocked' WHERE order_id = ?", order);
  assert.equal(await merge({}), "refused: the work order is blocked");
});

const conflict: MergeFailure = { cause: "conflict", files: ["f"] };

test("after a failed merge the foreman may not merge until a later event", async () => {
  const order = orderFor("again");
  const { merge, add_task } = tools(order, "e", { merge: true });
  await add_task({ role: "implementer", brief: "b" });
  set("UPDATE tasks SET state = 'passed' WHERE order_id = ?", order);
  set("UPDATE orders SET state = 'blocked', reason = 'r' WHERE order_id = ?", order);
  assert.equal(mergeRefusal(db, order, "owner"), undefined);
  assert.equal(mergeRefusal(db, order, "foreman"), "the work order is blocked");

  assert.equal(recordMergeFailure(db, order, conflict, 2), true);
  assert.deepEqual([orderById(db, order).state, orderById(db, order).reason], ["open", null]);
  assert.equal(await merge({}), "refused: the merge failed, and only a later event allows another");
  assert.equal(mergeRefusal(db, order, "owner"), undefined);

  set("INSERT INTO events (event_id, order_id, kind, payload, created_at) VALUES ('ended:x', ?, 'attempt_ended', '{}', 'at')", order);
  assert.equal(await merge({}), "the merge starts when you stop");
});

test("failed merges are events up to the cap, which the owner's input resets", () => {
  const order = orderFor("cap");
  assert.equal(recordMergeFailure(db, order, conflict, 2), true);
  assert.equal(recordMergeFailure(db, order, conflict, 2), true);
  set("UPDATE orders SET state = 'blocked', reason = 'r' WHERE order_id = ?", order);
  assert.equal(recordMergeFailure(db, order, conflict, 2), false);
  assert.deepEqual([orderById(db, order).state, orderById(db, order).reason], ["blocked", "r"]);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM events WHERE order_id = ?").get(order)!.n, 3);

  addInput(db, order, "more");
  assert.equal(recordMergeFailure(db, order, conflict, 2), true);
});

test("block sets the reason, and no tool acts for a wake that has ended", async () => {
  const order = orderFor("block");
  assert.equal(await tools(order, "e").block({ reason: "why" }), "the work order is blocked");
  assert.deepEqual([orderById(db, order).state, orderById(db, order).reason], ["blocked", "why"]);

  const orphan = tools(order, "e", { wakePid: 2 ** 22 + 1 });
  for (const call of [orphan.block({ reason: "r" }), orphan.add_task({ role: "implementer", brief: "b" }), orphan.start_attempt({ task: 1 })]) {
    await assert.rejects(call, /the wake of this run has ended/);
  }
});

test("a failed call does not count as a decision on the event", () => {
  const order = orderFor("orphan");
  const { eventId } = nextEvent(db, order)!;
  const call = { eventId, model: null, tool: "block", args: "{}", result: "" };
  recordDecision(db, { ...call, isError: true });
  assert.equal(wasDecided(db, eventId), false);
  recordDecision(db, { ...call, isError: false });
  assert.equal(wasDecided(db, eventId), true);
});
