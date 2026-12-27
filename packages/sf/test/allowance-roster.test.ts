// What the roster shows of a queued Claude worker that the allowance holds.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { addTask, claimTask, createOrder, holdOrder, openDb, rosterRows } from "../src/db.ts";
import { addAllowanceHolds, roster } from "../src/roster.ts";
import { makeRepo, repo, root, worker } from "./env.ts";
import { foremanFactory } from "./foreman-factory.ts";

const files = foremanFactory();
const onClaude = (model: string) => `harness:\n  type: claude-code\n  model: ${model}\n`;
files[".factory/workers/implementer/worker.md"] = worker("custom", onClaude("sonnet"));
files[".factory/workers/planner/worker.md"] = worker("spec");
makeRepo(files);

const readAt = new Date().toISOString();
const resetsAt = new Date(Date.now() + 3_600_000).toISOString();

/** A cache with a fresh reading of the session at `usedPercent`. */
function cache(usedPercent: number, holds: object[] = []) {
  const windows = [{ window: "session", model: null, usedPercent, resetsAt }];
  const entry = { probe: { startedAt: readAt, endedAt: readAt }, reading: { readAt, windows }, holds };
  writeFileSync(join(root, "allowance.json"), JSON.stringify({ version: 1, claude: { personal: entry } }));
}

const db = openDb(join(root, "roster.sqlite"));

/** An order whose one task of `role` waits for a free worker. */
function queued(slug: string, role: string, where = repo) {
  const { orderId, eventId } = createOrder(db, {
    factory: "t", repo: where, slug, title: slug, goal: "g", direct: true, definitionHash: "h",
  });
  addTask(db, orderId, { role, brief: "b", checks: [] });
  claimTask(db, {
    orderId, n: 1, eventId, starterPid: process.pid, attempts: 1, workers: 0,
    minutes: { [role]: 1 }, lastRunDir: () => 0, runDir: (id) => join(root, id),
  });
  return orderId;
}

const claude = queued("claude", "implementer");
const stubbed = queued("stubbed", "planner");
const unloaded = queued("unloaded", "implementer", join(root, "missing"));
holdOrder(db, claude, "ann");

async function shown() {
  const rows = rosterRows(db);
  await addAllowanceHolds(rows, root);
  const orders = roster(rows).repos.flatMap((found) => found.orders) as any[];
  return Object.fromEntries(orders.map((order) => [order.order, order]));
}

test("a held queued Claude worker shows the window, the reading, and the reset, beside the owner's hold", async () => {
  cache(96);
  const orders = await shown();
  assert.deepEqual(orders[claude].allowanceHold, {
    role: "implementer", provider: "claude", window: "session", usedPercent: 96, until: resetsAt, readAt,
  });
  assert.equal(orders[claude].hold.by, "ann");
  assert.equal(orders[stubbed].allowanceHold, null);
  assert.equal(orders[unloaded].allowanceHold, null);
});

test("a slow allowance holds nothing", async () => {
  cache(85);
  assert.equal((await shown())[claude].allowanceHold, null);
});

test("a reading from before a rejection is not shown with it", async () => {
  const since = new Date(Date.parse(readAt) + 1).toISOString();
  cache(50, [{ window: "session", model: null, since, until: resetsAt }]);
  assert.deepEqual((await shown())[claude].allowanceHold, {
    role: "implementer", provider: "claude", window: "session", usedPercent: null, until: resetsAt, readAt: null,
  });
});
