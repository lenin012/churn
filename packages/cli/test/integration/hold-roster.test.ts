// What the roster shows of the owner's hold, of why an attempt stopped, and of a queued Claude worker that the
// allowance holds.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { applyReading, readAllowance, recordHold } from "../../src/allowance.ts";
import {
  addTask, blockOrder, cancelOrder, claimTask, createOrder, type Db, holdOrder, openDb, type OwnerStep, releaseOrder,
  replyStep, rosterRows, setMerged, settleEvent, setWorkerHarness,
} from "../../src/db.ts";
import { addAllowanceHolds, roster } from "../../src/roster.ts";
import { makeRepo, PROJECT_STATE_DIR, repo, root, CHURN_STATE_DIR, churn, TEST_LIMIT_MS, worker } from "../env.ts";
import { foremanFactory } from "../foreman-factory.ts";

const files = foremanFactory();
files[".factory/workers/implementer/worker.md"] = worker("custom", "harness:\n  type: claude-code\n  model: sonnet\n");
makeRepo(files);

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
    ["merge", (orderId) => ({ action: { kind: "merge", protectedPaths: ["p"] }, next: `\`churn merge ${orderId}\`` })],
  ];
  for (const [slug, step] of steps) {
    const orderId = ready(slug);
    blockOrder(db, orderId, "stuck", step(orderId));
    const before = view(db, orderId);
    assert.deepEqual(before.ownerAction, step(orderId).action);

    holdOrder(db, orderId, "ann");
    assert.deepEqual(view(db, orderId), {
      state: "blocked",
      reason: `stuck. \`churn release ${orderId}\``,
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

test("the roster names stages from their briefs without sending the instructions", () => {
  const { db, order } = store("stage-titles");
  const { orderId } = order("inbox");
  addTask(db, orderId, { role: "implementer", brief: "\n## Scope orders to the workspace\r\n\r\nChange the floor.", checks: [] });
  addTask(db, orderId, { role: "implementer", brief: "Show collapsible stages\nChange the order rows.", checks: [] });
  addTask(db, orderId, { role: "reviewer", brief: "", checks: [] });

  const tasks = shown(db, orderId).tasks;
  assert.deepEqual(tasks.map((task: any) => task.title), ["Scope orders to the workspace", "Show collapsible stages", null]);
  assert.ok(tasks.every((task: any) => !("brief" in task)));
  db.close();
});

const fromNow = (ms: number) => new Date(Date.now() + ms).toISOString();
const HOUR_MS = 3_600_000;

/** An entry whose reading, taken now, has one window at `usedPercent`. */
function reading(
  usedPercent: number,
  window: "session" | "weekly_all" | "weekly_scoped" = "weekly_all",
  model: string | null = null,
) {
  const readAt = fromNow(0);
  const windows = [{ window, model, usedPercent, resetsAt: fromNow(HOUR_MS) }];
  return { probe: { startedAt: readAt, endedAt: readAt }, reading: { readAt, windows }, holds: [] };
}

const cache = (entry: object, top = root) =>
  writeFileSync(join(top, "allowance.json"), JSON.stringify({ version: 1, claude: { personal: entry } }));

/** An order whose one task of `role` waits for a free worker. */
function queued(db: Db, slug: string, role = "implementer", where = repo) {
  const { orderId, eventId } = createOrder(db, {
    factory: "t", repo: where, slug, title: slug, goal: "g", direct: true, definitionHash: "h",
  });
  addTask(db, orderId, { role, brief: "b", checks: [] });
  const claimed = claimTask(db, {
    orderId, n: 1, eventId, starterPid: process.pid, attempts: 1, workers: 0,
    minutes: { [role]: 1 }, lastRunDir: () => 0, runDir: (id) => join(root, id),
  });
  assert.ok("queued" in claimed, JSON.stringify(claimed));
  return { orderId, eventId };
}

/** The order as the roster shows it with the allowance cache under `root`. */
async function allowed(db: Db, orderId: string) {
  const rows = rosterRows(db);
  await addAllowanceHolds(rows, root);
  return roster(rows).repos.flatMap((found) => found.orders).find((o: any) => o.order === orderId) as any;
}

const unread = {
  role: "implementer", provider: "claude", window: "session", model: null, usedPercent: null, readAt: null,
};

test("a held queued Claude worker shows every field, apart from the owner's hold", async () => {
  const db = openDb(join(root, "allowance.sqlite"));
  const { orderId } = queued(db, "a");
  const entry = reading(96);
  cache(entry);
  const allowanceHold = {
    role: "implementer", provider: "claude", window: "weekly_all", model: null, usedPercent: 96,
    until: entry.reading.windows[0]!.resetsAt, readAt: entry.reading.readAt,
  };
  const both = async () => {
    const { allowanceHold, hold, ownerAction } = await allowed(db, orderId);
    return { allowanceHold, hold, ownerAction };
  };
  const unowned = { allowanceHold, hold: null, ownerAction: null };
  assert.deepEqual(await both(), unowned);

  holdOrder(db, orderId, "ann");
  assert.deepEqual(await both(), { allowanceHold, hold: held(db, orderId, "ann"), ownerAction: release });

  releaseOrder(db, orderId);
  assert.deepEqual(await both(), unowned);
  db.close();
});

test("a rejection with no later reading shows unknown reading details", async () => {
  const db = openDb(join(root, "rejected.sqlite"));
  const { orderId } = queued(db, "a");
  // The reading is from before the rejection, so it is not shown with it.
  cache(reading(50, "session"));
  const resetsAt = fromNow(HOUR_MS);
  recordHold(root, "personal", { window: "session", model: null, since: fromNow(1), until: resetsAt });
  assert.deepEqual((await allowed(db, orderId)).allowanceHold, { ...unread, until: resetsAt });

  recordHold(root, "personal", { window: "session", model: null, since: fromNow(1), until: null });
  assert.deepEqual((await allowed(db, orderId)).allowanceHold, { ...unread, until: null });
  db.close();
});

test("a rejection hold outlasts its reset until a reading from after it ends it", async () => {
  const db = openDb(join(root, "reset.sqlite"));
  const { orderId } = queued(db, "a");
  const until = fromNow(-HOUR_MS);
  cache({ holds: [] });
  recordHold(root, "personal", { window: "session", model: null, since: fromNow(-2 * HOUR_MS), until });
  assert.deepEqual((await allowed(db, orderId)).allowanceHold, { ...unread, until });

  const { probe, reading: next } = reading(50, "session");
  cache(applyReading({ ...readAllowance(root, "personal")!, probe }, next, 95));
  assert.equal((await allowed(db, orderId)).allowanceHold, null);
  db.close();
});

test("a stub worker, a slow allowance, no queued work, and an unloaded factory show no allowance hold", async () => {
  const db = openDb(join(root, "unheld.sqlite"));
  const claude = queued(db, "claude").orderId;
  const stubbed = queued(db, "stubbed", "planner").orderId;
  const unloaded = queued(db, "unloaded", "implementer", join(root, "missing")).orderId;
  const { orderId: idle } = createOrder(db, {
    factory: "t", repo, slug: "idle", title: "idle", goal: "g", direct: true, definitionHash: "h",
  });

  cache(reading(96));
  for (const orderId of [stubbed, unloaded, idle]) assert.equal((await allowed(db, orderId)).allowanceHold, null);
  cache(reading(85));
  assert.equal((await allowed(db, claude)).allowanceHold, null);
  db.close();
});

/** A recorded Codex window, with its reset and its observation so many milliseconds from now. */
const meter = (usedPercent: number, reset = HOUR_MS, observed = 0) => {
  const row = {
    window: "primary", usedPercent, windowMinutes: 300, resetsAt: fromNow(reset), observedAt: fromNow(observed),
  };
  writeFileSync(join(root, "codex-meter.json"), JSON.stringify({ version: 1, codex: { personal: [row] } }));
  return row;
};

test("a Claude-only project has none of the harness keys", async () => {
  const db = openDb(join(root, "claude-only.sqlite"));
  const { orderId } = queued(db, "a");
  const order = await allowed(db, orderId);
  const [found] = roster(rosterRows(db)).repos as any[];
  assert.ok(!("workerHarness" in found) && !("harnessWait" in order) && !("harness" in order.tasks[0]));
  db.close();
});

test("a chosen harness shows beside a running Claude attempt and a queued Codex task with its hold", async () => {
  const db = openDb(join(root, "codex.sqlite"));
  const planner = join(repo, ".factory/workers/planner/worker.md");
  const implementer = join(repo, ".factory/workers/implementer/worker.md");
  const alternate = "x-churn:\n  alternateHarness: { type: codex, model: gpt-6.1-terra }\n";
  writeFileSync(implementer, worker("implement", `harness:\n  type: claude-code\n  model: sonnet\n${alternate}`));
  writeFileSync(planner, worker("spec", "harness:\n  type: claude-code\n  model: opus\n"));

  const { orderId: running, eventId } = createOrder(db, {
    factory: "t", repo, slug: "running", title: "running", goal: "g", direct: true, definitionHash: "h",
  });
  addTask(db, running, { role: "implementer", brief: "b", checks: [] });
  claimTask(db, {
    orderId: running, n: 1, eventId, starterPid: process.pid, attempts: 1, workers: 100,
    minutes: { implementer: 1 }, lastRunDir: () => 0, runDir: (id) => join(root, id),
  });
  db.prepare("UPDATE attempts SET harness = 'claude-code' WHERE order_id = ?").run(running);
  const { orderId } = queued(db, "codex");
  const unable = queued(db, "unable", "planner").orderId;
  setWorkerHarness(db, repo, "codex");

  const full = meter(96);
  const shownAll = async () => {
    const rows = rosterRows(db);
    await addAllowanceHolds(rows, root);
    const [found] = roster(rows).repos as any[];
    const of = (id: string) => found.orders.find((order: any) => order.order === id);
    return { choice: found.workerHarness.harness, running: of(running), queued: of(orderId), unable: of(unable) };
  };
  let all = await shownAll();
  assert.equal(all.choice, "codex");
  assert.equal(all.running.tasks[0].harness, "claude-code");
  assert.equal(all.queued.tasks[0].harness, "codex");
  const hold = {
    role: "implementer", provider: "codex", window: "primary", model: null, windowMinutes: 300, usedPercent: 96,
    readAt: full.observedAt, until: full.resetsAt,
  };
  assert.deepEqual(all.queued.allowanceHold, hold);
  assert.match(all.unable.harnessWait, /"planner" there: it declares no alternateHarness/);
  assert.equal(all.unable.allowanceHold, null);
  assert.equal(all.unable.tasks[0].harness, "claude-code");

  const stale = meter(96, HOUR_MS, -HOUR_MS);
  all = await shownAll();
  assert.deepEqual(all.queued.allowanceHold, { ...hold, usedPercent: null, readAt: stale.observedAt, until: stale.resetsAt });

  meter(96, -1000, -HOUR_MS);
  assert.equal((await shownAll()).queued.allowanceHold, null);
  db.close();
});

test("`churn roster --json` shows the allowance hold without asking the provider", { timeout: TEST_LIMIT_MS }, () => {
  const db = openDb(join(PROJECT_STATE_DIR, "churn.sqlite"));
  const { orderId, eventId } = queued(db, "cli");
  // Else the reconcile would wake a foreman for it.
  settleEvent(db, eventId);
  db.close();
  for (const [window, model] of [["weekly_all", null], ["weekly_scoped", "Sonnet"]] as const) {
    const entry = reading(96, window, model);
    cache(entry, CHURN_STATE_DIR);
    const before = readFileSync(join(CHURN_STATE_DIR!, "allowance.json"), "utf8");

    const result = churn(["roster", "--json"]);
    assert.equal(result.status, 0, result.stderr);
    const [order] = JSON.parse(result.stdout).repos.flatMap((found: any) => found.orders);
    assert.equal(order.order, orderId);
    assert.deepEqual(order.allowanceHold, {
      role: "implementer", provider: "claude", window, model, usedPercent: 96,
      until: entry.reading.windows[0]!.resetsAt, readAt: entry.reading.readAt,
    });
    assert.equal(readFileSync(join(CHURN_STATE_DIR!, "allowance.json"), "utf8"), before);
  }
});
