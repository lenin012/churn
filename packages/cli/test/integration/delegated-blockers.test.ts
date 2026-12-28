import { configure, makeRepo, repo, root } from "../env.ts";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { statePaths } from "@churn/journal";
import {
  addTask, blockOrder, createOrder, type Db, linkWork, nextEvent, openDb, orderById, packetRows, recordMergeFailure,
  settleEvent, workOf,
} from "../../src/db.ts";
import { resolveIntent } from "../../src/delegated-blockers.ts";
import { currentAuthority, type LaunchBound } from "../../src/delegated-spend.ts";
import { issueGrant } from "../../src/delegation.ts";
import { resolvePacket } from "../../src/order.ts";
import { project } from "../../src/supervision-state.ts";
import { foremanFactory } from "../foreman-factory.ts";

makeRepo(foremanFactory());
configure(`side: personal\nfactories:\n  - path: ${repo}\ntrees:\n  - path: ${root}\n    accounts: [personal]\n`);

const authority = await currentAuthority(repo, { account: "personal" });
const price: LaunchBound = { worst: 1, cost: () => 1 };

/** A delegated order, with a grant of this many retries, and the wakes that it gets. */
function setUp({ retries = 1, ceilingMicros = null as number | null, priced = true } = {}) {
  const paths = statePaths({ CHURN_STATE_DIR: mkdtempSync(join(root, "blockers-")) });
  const db = openDb(paths.db);
  const { grantId } = issueGrant(db, authority, "issue", {
    level: "outcome",
    outcome: "it works",
    criteria: [{ id: "o1", text: "it works", check: "test", evidence: "automated" }],
    scope: { paths: ["src/**"], leave: [] },
    actions: ["retry"],
    choices: [],
    limits: { retries, concurrent: 9, ceilingMicros },
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
  });
  const { orderId, eventId } = createOrder(db, {
    factory: "t", repo, slug: "a", title: "a", goal: "g", direct: false, definitionHash: "",
  });
  settleEvent(db, eventId);
  linkWork(db, { subjectId: orderId, repo: authority.repo, kind: "order", grantId, scope: { paths: ["src/**"], leave: [] } });
  const woken: string[] = [];
  const supervisor = {
    db, paths, bound: () => (priced ? price : undefined),
    wake: (_: unknown, { orderId }: { orderId: string }) => void woken.push(orderId),
  };
  /** Projects, and resolves what is pending. Returns the intents that it resolved. */
  const supervise = async () => {
    project(db, authority.repo);
    const pending = db.prepare("SELECT id FROM intents WHERE state = 'pending'").all().map((row) => row.id as string);
    for (const id of pending) await resolveIntent(supervisor, id);
    return pending;
  };
  return { db, paths, orderId, grantId, woken, supervisor, supervise };
}

const stateOf = (db: Db, orderId: string) => orderById(db, orderId).state;
const block = (db: Db, orderId: string, reason = "the worktree was busy") =>
  blockOrder(db, orderId, reason, undefined, "not_started");

test("a retry is counted once across a replay, and the next failure is asked of the owner", async () => {
  const { db, orderId, woken, supervisor, supervise } = setUp();
  block(db, orderId);
  const [intent] = await supervise();
  await resolveIntent(supervisor, intent!);
  assert.equal(stateOf(db, orderId), "open");
  assert.deepEqual(woken, [orderId]);
  const event = nextEvent(db, orderId)!;
  assert.ok(event.payload.delegated);
  settleEvent(db, event.eventId);

  block(db, orderId, "the worktree was busy again");
  await supervise();
  assert.equal(stateOf(db, orderId), "blocked");
  assert.equal(woken.length, 1);
  const [packet, ...others] = packetRows(db, authority.repo);
  assert.equal(others.length, 0);
  assert.match((packet!.body as { why: { stopped: string } }).why.stopped, /retries are used up/);
});

test("only a recorded cause permits a retry, and no launch without a price", async () => {
  for (const [stop, made] of [
    [(db: Db, id: string) => blockOrder(db, id, "foreman failed: retry me"), setUp()],
    [(db: Db, id: string) => block(db, id, "the sign-in has expired"), setUp()],
    [(db: Db, id: string) => blockOrder(db, id, "no price", undefined, "grant"), setUp({ ceilingMicros: 10, priced: false })],
  ] as const) {
    const { db, orderId, woken, supervise } = made;
    stop(db, orderId);
    await supervise();
    await supervise();
    assert.equal(stateOf(db, orderId), "blocked");
    assert.deepEqual(woken, []);
    assert.equal(packetRows(db, authority.repo).length, 1);
  }
});

test("a resolution of a packet whose state has passed does nothing", async () => {
  const { db, paths, orderId, supervisor, supervise } = setUp();
  blockOrder(db, orderId, "which one?");
  await supervise();
  const [packet] = packetRows(db, authority.repo);
  blockOrder(db, orderId, "another question");
  const context = { db, paths, wake: supervisor.wake };
  assert.equal(await resolvePacket(context, packet!.id, packet!.stateKey, "take_over"), "stale");
  assert.ok(workOf(db, orderId));
  assert.equal(packetRows(db, authority.repo)[0]!.state, "stale");

  await supervise();
  const open = packetRows(db, authority.repo).find(({ state }) => state === "open")!;
  await assert.rejects(resolvePacket(context, open.id, open.stateKey, "merge"), /lists no choice/);
  assert.equal(await resolvePacket(context, open.id, open.stateKey, "take_over"), "resolved");
  assert.equal(workOf(db, orderId), undefined);
});

test("a delegated retry does not start the merge-failure count again", async () => {
  const { db, orderId, supervise } = setUp();
  addTask(db, orderId, { role: "implementer", brief: "b", checks: [] });
  const failure = { cause: "conflict" as const, files: ["a"] };
  assert.equal(recordMergeFailure(db, orderId, failure, 1), true);
  settleEvent(db, nextEvent(db, orderId)!.eventId);
  block(db, orderId);
  await supervise();
  assert.ok(nextEvent(db, orderId)!.payload.delegated);
  assert.equal(recordMergeFailure(db, orderId, failure, 1), false);
});
