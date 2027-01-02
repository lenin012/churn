// A start that a locked database stopped: how its attempt is settled.
import { project } from "./project.ts";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { orderHistory } from "../../src/db.ts";

const reason = "the factory database was locked, and no agent was started";

/** A running attempt whose terminal is gone, with this as the `attempt-result.json` of its wrapper, if any. */
function gone(t: TestContext, file: string | undefined) {
  const made = project(t);
  const id = made.direct("a");
  made.db.prepare("UPDATE attempts SET terminal = 't1' WHERE attempt_id = ?").run(id);
  const [{ run_dir: runDir, order_id: orderId }] = made.all(
    "SELECT run_dir, order_id FROM attempts WHERE attempt_id = ?", id) as [{ run_dir: string; order_id: string }];
  mkdirSync(runDir, { recursive: true });
  if (file !== undefined) writeFileSync(join(runDir, "attempt-result.json"), file);
  const state = () => ({
    attempt: made.all("SELECT result, summary FROM attempts WHERE attempt_id = ?", id)[0],
    order: made.all("SELECT state, reason, owner_action, block_cause FROM orders WHERE order_id = ?", orderId)[0]!,
    used: orderHistory(made.db, orderId).tasks[0]!.used,
    blocked: made.all("SELECT data FROM outbox WHERE name = 'order.blocked'").length,
  });
  return { ...made, orderId, state };
}

test("reconcile settles a start that a locked database stopped, once and uncharged", async (t) => {
  const { orderId, state, reconciled } = gone(t,
    JSON.stringify({ result: "not_started", startCause: "database_locked", summary: reason }));
  await reconciled();

  const settled = state();
  assert.deepEqual(settled.attempt, { result: "not_started", summary: reason });
  assert.equal(settled.used, 0);
  assert.deepEqual([settled.order.state, settled.order.reason, settled.order.block_cause], ["blocked", reason, "not_started"]);
  assert.deepEqual(JSON.parse(settled.order.owner_action as string), {
    action: { kind: "fix" },
    next: "Once no other `churn` command is running, say in a file that the start may resume, then run " +
      `\`churn say ${orderId} --text-file <file>\``,
  });
  assert.equal(settled.blocked, 1);

  await reconciled();
  assert.deepEqual(state(), settled);
});

test("reconcile counts an attempt without that diagnosis as lost", async (t) => {
  const files = [
    ["no file", undefined],
    ["invalid JSON", "{"],
    ["no start cause", JSON.stringify({ result: "not_started", summary: reason })],
  ] as const;
  for (const [name, file] of files) {
    await t.test(name, async (t) => {
      const { state, reconciled } = gone(t, file);
      await reconciled();
      const { attempt, used, blocked } = state();
      assert.deepEqual([attempt!.result, used, blocked], ["lost", 1, 0]);
    });
  }
});
