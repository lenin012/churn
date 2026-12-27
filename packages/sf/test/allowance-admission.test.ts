// How the database admits a start against a ready verdict on the allowance.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, test } from "node:test";
import {
  addTask, claimAttempt, claimTask, createOrder, type Db, markStopped, migrations, openDb, orderById, orderHistory,
  putBack, recheckClaim, setTerminal, type StartAllowance,
} from "../src/db.ts";
import foreman, { type ForemanContext } from "../src/foreman.ts";
import type { Factory } from "../src/start.ts";
import { startAllowances } from "../src/worker-allowance.ts";

const root = mkdtempSync(join(tmpdir(), "sf-allowance-"));
after(() => rmSync(root, { recursive: true, force: true }));

const open: StartAllowance = { key: "k", level: "open", reason: "" };
const slow: StartAllowance = { key: "k", level: "slow", reason: "the allowance is slow" };
const hold: StartAllowance = { key: "k", level: "hold", reason: "the allowance is spent" };

const rows = (db: Db, sql: string) => db.prepare(sql).all().map((row) => ({ ...row }));
const queue = (db: Db) => rows(db, "SELECT order_id, n, note, event_id, queued_at, allowance_key FROM queued_starts");

/** An order with one task, and a way to claim it. */
function order(db: Db, slug: string, factory = "t") {
  const { orderId, eventId } = createOrder(db, {
    factory, repo: `/${factory}`, slug, title: "a title", goal: "a goal", direct: true, definitionHash: "h",
  });
  addTask(db, orderId, { role: "implementer", brief: "a brief", checks: [] });
  const claim = (allowance?: StartAllowance, more: { fromQueue?: boolean; workers?: number } = {}) =>
    claimTask(db, {
      orderId, n: 1, note: "a note", eventId, starterPid: process.pid, attempts: 1, workers: 9, ...more,
      minutes: { implementer: 1 }, lastRunDir: () => 0, runDir: (id) => join(root, id),
      allowance: allowance && { implementer: allowance },
    });
  const claimed = (allowance?: StartAllowance) => {
    const result = claim(allowance);
    assert.ok("attemptId" in result, JSON.stringify(result));
    return result.attemptId;
  };
  return { orderId, eventId, claim, claimed };
}

const manual = (db: Db, slug: string, allowance: StartAllowance) =>
  claimAttempt(db, {
    factory: "t", repo: "/t", slug, title: "a title", goal: "a goal", definitionHash: "h", role: "implementer",
    checks: [], minutes: 1, lastRunDir: 0, runDir: (id) => join(root, id), allowance,
  });

test("hold and slow queue a claim, and say why", () => {
  const db = openDb(join(root, "queue.sqlite"));
  const held = order(db, "held");
  assert.deepEqual(held.claim(hold), { queued: true, why: hold.reason });
  // Slow lets the only task run.
  order(db, "first").claimed(slow);
  const second = order(db, "second");
  assert.deepEqual(second.claim(slow), { queued: true, why: slow.reason });
  assert.deepEqual(queue(db).map((row) => row.allowance_key), ["k", "k"]);
  db.close();
});

test("a claim again changes only the key of a queued start", () => {
  const db = openDb(join(root, "again.sqlite"));
  const { claim } = order(db, "again");
  assert.deepEqual(claim(undefined, { workers: 0 }), { queued: true });
  const [before] = queue(db);
  assert.equal(before!.allowance_key, null);
  assert.deepEqual(claim(hold, { fromQueue: true }), { queued: true, why: hold.reason });
  assert.deepEqual(queue(db), [{ ...before, allowance_key: "k" }]);
  db.close();
});

test("a direct claim that the allowance refuses leaves nothing behind", () => {
  const db = openDb(join(root, "direct.sqlite"));
  assert.throws(() => manual(db, "held", hold), /allowance is spent/);
  order(db, "busy").claimed();
  const before = ["orders", "tasks", "attempts"].map((table) => rows(db, `SELECT * FROM ${table}`));
  assert.throws(() => manual(db, "slowed", slow), /allowance is slow/);
  assert.deepEqual(["orders", "tasks", "attempts"].map((table) => rows(db, `SELECT * FROM ${table}`)), before);
  db.close();
});

test("an ungated role starts while others run, and queues under 'none'", () => {
  const db = openDb(join(root, "ungated.sqlite"));
  const ungated: StartAllowance = { key: "none", level: "open", reason: "" };
  order(db, "busy").claimed();
  order(db, "free").claimed(ungated);
  assert.deepEqual(order(db, "full").claim(ungated, { workers: 0 }), { queued: true });
  assert.deepEqual(queue(db).map((row) => row.allowance_key), ["none"]);
  db.close();
});

test("slow counts only the tasks of its own factory", () => {
  const db = openDb(join(root, "shared.sqlite"));
  order(db, "other", "u").claimed();
  order(db, "mine").claimed(slow);
  db.close();
});

test("a claim that is put back starts again for the same event, without using an attempt", () => {
  const db = openDb(join(root, "back.sqlite"));
  const { orderId, eventId, claim, claimed } = order(db, "back");
  claim(undefined, { workers: 0 });
  db.exec("UPDATE queued_starts SET queued_at = 'first'");
  const taken = claim(open, { fromQueue: true });
  assert.ok("attemptId" in taken);

  assert.equal(recheckClaim(db, taken.attemptId, open), undefined);
  // It does not count against itself.
  assert.equal(recheckClaim(db, taken.attemptId, slow), undefined);
  assert.equal(recheckClaim(db, taken.attemptId, hold), hold.reason);
  assert.equal(putBack(db, taken.attemptId, "again", "k"), false);
  assert.deepEqual(queue(db), [
    { order_id: orderId, n: 1, note: "a note", event_id: eventId, queued_at: "first", allowance_key: "k" },
  ]);
  const [task] = orderHistory(db, orderId).tasks;
  assert.equal(task!.used, 0);
  assert.equal(task!.state, "waiting");

  db.exec("DELETE FROM queued_starts");
  claimed(open);
  db.close();
});

test("a claim that was never queued goes back with the time it started", () => {
  const db = openDb(join(root, "fallback.sqlite"));
  const id = order(db, "fallback").claimed();
  assert.equal(putBack(db, id, "no", null), true);
  const { started_at } = db.prepare("SELECT started_at FROM attempts").get()!;
  assert.deepEqual(queue(db).map((row) => [row.queued_at, row.allowance_key]), [[started_at, null]]);
  db.close();
});

test("a stopped or launched attempt is not put back, and a closed order is not queued", () => {
  const db = openDb(join(root, "guard.sqlite"));
  const stopped = order(db, "stopped").claimed();
  markStopped(db, stopped, "hold");
  const launched = order(db, "launched").claimed();
  setTerminal(db, launched, "term");
  assert.equal(putBack(db, stopped, "no", "k"), false);
  assert.equal(putBack(db, launched, "no", "k"), false);
  assert.deepEqual(rows(db, "SELECT result FROM attempts ORDER BY rowid"), [{ result: "stopped" }, { result: "running" }]);

  const cancelled = order(db, "cancelled");
  const id = cancelled.claimed();
  db.prepare("UPDATE orders SET state = 'cancelled' WHERE order_id = ?").run(cancelled.orderId);
  assert.equal(putBack(db, id, "no", "k"), true);
  assert.deepEqual(queue(db), []);
  db.close();
});

test("a queued start of an older database has no allowance key", () => {
  const path = join(root, "old.sqlite");
  const before = migrations.findIndex((migration) => migration.includes("allowance_key"));
  const old = new DatabaseSync(path);
  for (const migration of migrations.slice(0, before)) old.exec(migration);
  old.exec(`CREATE TABLE schema_version (version INTEGER NOT NULL); INSERT INTO schema_version VALUES (${before});
    INSERT INTO orders (order_id, factory, repo, slug, title, goal, state, branch, definition_hash, created_at, updated_at)
      VALUES ('t/o', 't', '/repo', 'o', 'o', 'g', 'open', 'sf/o', 'h', 'at', 'at');
    INSERT INTO queued_starts (order_id, n, event_id, queued_at) VALUES ('t/o', 1, 'e', 'at');`);
  old.close();

  const db = openDb(path);
  assert.deepEqual(queue(db), [{ order_id: "t/o", n: 1, note: null, event_id: "e", queued_at: "at", allowance_key: null }]);
  db.close();
});

test("at 96% the foreman's start is queued for the allowance, and the order is not blocked", async (t) => {
  // It is also the top and the state directory: `openDb` of the foreman's tools finds `sf.sqlite` in it.
  const state = mkdtempSync(join(root, "foreman-"));

  // A fresh reading, so that nothing asks the provider.
  const readAt = new Date().toISOString();
  const resetsAt = new Date(Date.now() + 3_600_000).toISOString();
  const windows = [
    { window: "session", model: null, usedPercent: 96, resetsAt },
    { window: "weekly_all", model: null, usedPercent: 10, resetsAt },
  ];
  const account = { probe: { startedAt: readAt, endedAt: readAt }, reading: { readAt, windows }, holds: [] };
  writeFileSync(join(state, "allowance.json"), JSON.stringify({ version: 1, claude: { main: account } }));

  const role = (name: string, kind: string, type: string) => ({ name, kind, harness: { type, model: "sonnet" } });
  const factory = {
    definition: {
      account: "main",
      foreman: "foreman",
      roles: {
        foreman: role("foreman", "foreman", "claude-code"),
        lead: role("lead", "lead", "claude-code"),
        implementer: role("implementer", "implement", "claude-code"),
        stubbed: role("stubbed", "implement", "stub"),
      },
    },
    config: { accounts: {}, allowance: { claude: { slowPercent: 80, holdPercent: 95 } } },
  } as unknown as Factory;
  const allowance = await startAllowances(factory, state, state, ["foreman", "lead", "implementer", "stubbed"]);
  assert.deepEqual(Object.keys(allowance), ["implementer"]);
  assert.deepEqual(Object.keys(allowance.implementer!).sort(), ["key", "level", "reason"]);
  assert.equal(allowance.implementer!.level, "hold");
  assert.ok(allowance.implementer!.reason.includes(`session window, which resets at ${resetsAt}`));

  const db = openDb(join(state, "sf.sqlite"));
  t.after(() => db.close());
  const { orderId, slug, eventId } = createOrder(db, {
    factory: "t", repo: state, slug: "held", title: "Held", goal: "Do it.", direct: true, definitionHash: "h",
  });
  addTask(db, orderId, { role: "implementer", brief: "Do it.", checks: [] });

  const context: ForemanContext = {
    state,
    order: orderId,
    slug,
    event: eventId,
    wakePid: process.pid,
    roles: { implementer: { minutes: 5, checks: [] } },
    attempts: 2,
    workers: 1,
    merge: false,
    allowance,
  };
  const earlier = process.env.SF_FOREMAN;
  t.after(() => {
    if (earlier === undefined) delete process.env.SF_FOREMAN;
    else process.env.SF_FOREMAN = earlier;
  });
  process.env.SF_FOREMAN = JSON.stringify(context);
  const tools = new Map<string, Parameters<Parameters<typeof foreman>[0]["registerTool"]>[0]>();
  foreman({ registerTool: (tool) => void tools.set(tool.name, tool), on: () => {} });

  const answer = (await tools.get("start_attempt")!.execute("call", { task: 1 })).content[0]!.text;
  assert.match(answer, /resets at .* Do not block the order\. Stop now\./);
  assert.equal(orderById(db, orderId).state, "open");
  assert.deepEqual(queue(db).map((row) => [row.n, row.event_id, row.allowance_key]), [
    [1, eventId, JSON.stringify(["claude", "main", "sonnet"])],
  ]);
  assert.deepEqual(rows(db, "SELECT 1 FROM attempts"), []);
});
