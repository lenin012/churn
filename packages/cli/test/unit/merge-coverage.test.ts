import assert from "node:assert/strict";
import { test } from "node:test";
import type { FactoryDefinition } from "@churn/contracts";
import { changedDeclarations } from "../../src/checks.ts";
import {
  addInput, blockOrder, createOrder, openDb, orderHistory, recordMergeFailure, rosterRows, setMerged,
} from "../../src/db.ts";
import { landingDefinition, OwnerStepError } from "../../src/merge.ts";
import { eventPrompt } from "../../src/prompt.ts";

test("a missing lane gives the exact owner remedy with and without listed lanes", () => {
  for (const ids of [["integration", "ui"], []]) {
    const lanes = Object.fromEntries(ids.map((id) => [id, {}]));
    const definition = { lanes } as FactoryDefinition;
    assert.throws(() => landingDefinition({ orderId: "t/a", lane: "docs" } as Parameters<typeof landingDefinition>[0], definition),
      (error: unknown) => {
        assert.ok(error instanceof OwnerStepError);
        assert.equal(error.message, `this factory no longer has the lane "docs"; ${ids.length ? "its lanes are: integration, ui" : "it declares none"}`);
        assert.deepEqual(error.step, {
          action: { kind: "fix" },
          next: "Restore the lane \"docs\" and run `churn merge t/a`, or hand in a replacement order" +
            (ids.length ? " on one of the listed lanes" : ""),
        });
        return true;
      });
  }
});

test("reordering unchanged declarations changes their checks", () => {
  const one = { run: "one", timeoutMinutes: 1, required: true };
  const two = { run: "two", timeoutMinutes: 1, required: true };
  const before = { checks: { one, two } } as unknown as FactoryDefinition;
  const after = { checks: { two, one } } as unknown as FactoryDefinition;
  assert.deepEqual(changedDeclarations(before, before), []);
  assert.deepEqual(changedDeclarations(before, after), ["two", "one"]);
});

test("the roster distinguishes open and merged orders and settled replies", () => {
  const db = openDb(":memory:");
  try {
    const { orderId } = createOrder(db, { factory: "t", repo: "/repo", slug: "a", title: "a", goal: "g", direct: true, definitionHash: "h" });
    db.prepare("UPDATE events SET settled_at = '2000-01-01T00:00:00.000Z' WHERE order_id = ?").run(orderId);
    const event = addInput(db, orderId, "reply");
    const row = () => rosterRows(db)[0]!;
    assert.equal(row().unreadReply, false);
    setMerged(db, orderId, "commit");
    assert.equal(row().unreadReply, true);
    db.prepare("UPDATE events SET settled_at = '2000-01-01T00:00:00.000Z' WHERE event_id = ?").run(event);
    assert.equal(row().unreadReply, false);
  } finally {
    db.close();
  }
});

test("a reply settled before landing stays absent from the merged roster", () => {
  const db = openDb(":memory:");
  try {
    const { orderId } = createOrder(db, { factory: "t", repo: "/repo", slug: "a", title: "a", goal: "g", direct: true, definitionHash: "h" });
    db.prepare("UPDATE events SET settled_at = '2000-01-01T00:00:00.000Z' WHERE order_id = ?").run(orderId);
    const event = addInput(db, orderId, "reply");
    db.prepare("UPDATE events SET settled_at = '2000-01-01T00:00:00.000Z' WHERE event_id = ?").run(event);
    setMerged(db, orderId, "commit");
    assert.equal(rosterRows(db)[0]!.unreadReply, false);
  } finally { db.close(); }
});

test("merge failures reach the prompt and the open roster until blocked", () => {
  const db = openDb(":memory:");
  try {
    for (const [slug, failure, description] of [
      ["check", { cause: "check", commit: "abc", checks: [{ name: "unit", logPath: "/unit.log" }] },
        "the checks unit failed on the commit rebased onto the target"],
      ["conflict", { cause: "conflict", files: ["a.ts", "b.ts"] }, "the branch conflicts with the target in a.ts, b.ts"],
    ] as const) {
      const { orderId } = createOrder(db, { factory: "t", repo: "/repo", slug, title: slug, goal: "g", direct: true, definitionHash: "h" });
      recordMergeFailure(db, orderId, failure.cause === "check"
        ? { ...failure, checks: [...failure.checks] }
        : { ...failure, files: [...failure.files] }, 3);
      const event = db.prepare("SELECT event_id, created_at FROM events WHERE order_id = ? AND kind = 'merge_failed'").get(orderId)!;
      const prompt = eventPrompt(orderHistory(db, orderId), { eventId: String(event.event_id), kind: "merge_failed", payload: failure }, { roles: [], attempts: 3 });
      assert.ok(prompt.includes(`Event: the merge failed: ${description}. Nothing was merged. No task is left to run, so fixing it needs a new task.`));
      const row = () => rosterRows(db).find((item) => (item as unknown as { order_id: string }).order_id === orderId)!;
      assert.deepEqual({ ...row().mergeFailure }, { cause: failure.cause, at: event.created_at });
      blockOrder(db, orderId, "blocked");
      assert.equal(row().mergeFailure, null);
    }
  } finally {
    db.close();
  }
});
