import assert from "node:assert/strict";
import { test } from "node:test";
import type { FactoryDefinition } from "@churn/contracts";
import { addInput, blockOrder, createOrder, nextEvent, openDb, orderById, orderHistory, referencedOrderLandings, setLeadWaits, setMerged, settleEvent } from "../../src/db.ts";
import { insertInput } from "../../src/db/events.ts";
import { eventPrompt } from "../../src/prompt.ts";
import { newestPlan } from "../../src/start.ts";

test("foreman sees recorded landings from the full current plan, lead waits and owner inputs", () => {
  const db = openDb(":memory:");
  try {
    const make = (slug: string, repo = "/repo", factory = "t", goal = "goal") => createOrder(db, {
      factory, repo, slug, title: `Title ${slug}`, goal, direct: true, definitionHash: "h",
    }).orderId;
    const current = make("current", "/repo", "t", "opening t/goal-only");
    const lead = make("lead");
    const planned = make("planned");
    const open = make("open");
    const blocked = make("blocked");
    const cancelled = make("cancelled");
    const noCommit = make("no-commit");
    const sendbackOnly = make("sendback-only");
    make("title-only");
    make("prefix-only");
    make("path-only");
    make("case-only");
    make("file-only");
    const foreign = make("foreign", "/other", "other");
    const commit = "0123456789abcdef0123456789abcdef01234567";
    setLeadWaits(db, "/repo", [{ order: current, waitsFor: [lead], reason: "depends on it" }]);
    setMerged(db, lead, commit);
    setMerged(db, planned, commit);
    setMerged(db, noCommit, null);
    setMerged(db, foreign, "foreign-secret-commit");
    blockOrder(db, blocked, "waiting");
    db.prepare("UPDATE orders SET state = 'cancelled' WHERE order_id = ?").run(cancelled);

    const task = db.prepare(`INSERT INTO tasks (task_id, order_id, n, role, brief, state, checks, created_at, updated_at)
      VALUES (?, ?, ?, ?, 'brief', 'passed', '[]', 'now', 'now')`);
    const attempt = db.prepare(`INSERT INTO attempts (attempt_id, order_id, task_id, starter_pid, run_dir, result, outcome, summary, minutes, started_at)
      VALUES (?, ?, ?, 1, '/run', 'reported', 'done', ?, 1, 'now')`);
    task.run("old", current, 1, "planner");
    attempt.run("old-attempt", current, "old", "t/old-plan");
    task.run("plan", current, 2, "planner");
    attempt.run("plan-attempt", current, "plan", "one\ntwo\nthree\n` t/planned ` and \"t/open\". t/current");
    task.run("worker", current, 3, "worker");
    attempt.run("worker-attempt", current, "worker", "t/unrelated-report");
    const definition = { roles: { planner: { name: "planner", kind: "spec" }, worker: { name: "worker", kind: "implement" } } } as unknown as FactoryDefinition;
    const reply = addInput(db, current, "t/blocked t/missing other/foreign t/open");
    settleEvent(db, reply);
    const gate = insertInput(db, current, { text: "answer", answer: "revise", directions: "`t/cancelled` and t/no-commit", to: "work", affirmative: false });
    settleEvent(db, gate);
    const sendback = insertInput(db, current, { text: "t/sendback-only.", revisesAfter: 3 });
    settleEvent(db, sendback);
    insertInput(db, current, { text: "t/delegated-only", delegated: "grant" });
    addInput(db, current, "bare-slug Title title-only x/t/prefix-only t/path-only/path T/case-only t/file-only..txt unrelated/path");

    const plan = newestPlan(db, current, definition)?.summary;
    const rows = referencedOrderLandings(db, orderById(db, current), "t", plan);
    const prompt = eventPrompt(orderHistory(db, current), nextEvent(db, current)!, { roles: [], attempts: 2, referencedOrders: rows });
    const section = prompt.split("Referenced work orders:\n")[1]!.split("\n\n")[0]!;
    assert.deepEqual(section.split("\n").slice(0, -1), [
      `  ${lead}: merged, landing commit ${commit}`,
      `  ${planned}: merged, landing commit ${commit}`,
      `  ${open}: open`,
      `  ${blocked}: blocked`,
      "  t/missing: not found here",
      `  ${foreign}: not found here`,
      `  ${cancelled}: cancelled`,
      `  ${noCommit}: merged`,
      `  ${sendbackOnly}: open`,
    ]);
    assert.match(section, /Use a merged record with a landing commit to satisfy the plan dependency without asking the owner for proof/);
    assert.match(section, /Missing, unmerged, and merged records without a landing commit leave the existing wait or block behavior in effect/);
    assert.match(prompt, /one\n    two\n    three\n    \[cut\]/);
    assert.doesNotMatch(section, /foreign-secret-commit|old-plan|unrelated-report|goal-only|delegated-only|planned-extra-long/);
  } finally { db.close(); }
});

test("empty and self-only references omit the section", () => {
  const db = openDb(":memory:");
  try {
    const { orderId } = createOrder(db, { factory: "t", repo: "/repo", slug: "self", title: "Self", goal: "t/ignored", direct: true, definitionHash: "h" });
    for (const plan of [undefined, "`t/self` t/self"]) {
      const rows = referencedOrderLandings(db, orderById(db, orderId), "t", plan);
      assert.deepEqual(rows, []);
      assert.doesNotMatch(eventPrompt(orderHistory(db, orderId), nextEvent(db, orderId)!, { roles: [], attempts: 1, referencedOrders: rows }), /Referenced work orders:/);
    }
    db.prepare("DELETE FROM events WHERE order_id = ?").run(orderId);
    insertInput(db, orderId, { text: "t/first-reply", say: true });
    assert.deepEqual(referencedOrderLandings(db, orderById(db, orderId), "t"), [
      { orderId: "t/first-reply", state: null, commit: null },
    ]);
  } finally { db.close(); }
});

test("backslash path separators on either side do not identify orders", () => {
  const db = openDb(":memory:");
  try {
    const make = (slug: string) => createOrder(db, { factory: "t", repo: "/repo", slug, title: slug, goal: "goal", direct: true, definitionHash: "h" }).orderId;
    const current = make("current");
    const left = make("left");
    const right = make("right");
    const mixed = make("mixed");
    for (const id of [left, right, mixed]) setMerged(db, id, "landing-commit");
    addInput(db, current, "docs\\t/left t/right\\notes.md docs\\t/mixed\\notes.md");
    assert.deepEqual(referencedOrderLandings(db, orderById(db, current), "t"), []);
  } finally { db.close(); }
});
