import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { addInput, addTask, blockOrder, createOrder, createRequest, finishRequest, grantOperations, isRevision, openDb, orderById, orderRevision, ownerHold, requestRows, requestRevision } from "../../src/db.ts";
import { isQualifyingReply } from "../../src/db/events.ts";
import { driverAuthority, issueDriverGrant, revokeDriverGrant } from "../../src/driver-grant.ts";
import { answerDriver, handInDriver, holdDriver, releaseDriver, replyDriver, retireTaskDriver } from "../../src/driver-relay.ts";
import { fitting, granted } from "./orders-31-45-fixtures.ts";

test("driver retires a superseded task and audits before wake without the reason", () => {
  const root = mkdtempSync(join(tmpdir(), "driver-retire-"));
  const db = openDb(join(root, "db"));
  try {
    const authority = driverAuthority({ repo: root, side: "work", account: "account", route: "route" });
    const id = createOrder(db, { factory: "test", repo: root, slug: "retire", title: "retire", goal: "goal", direct: true, definitionHash: "hash" }).orderId;
    addTask(db, id, { role: "implementer", brief: "b", checks: [] });
    addTask(db, id, { role: "implementer", brief: "b", checks: [] });
    db.prepare("UPDATE tasks SET state = CASE n WHEN 1 THEN 'failed' ELSE 'passed' END WHERE order_id = ?").run(id);
    addInput(db, id, "start foreman");
    const input = { id, key: "retire", revision: orderRevision(db, id)!, task: 1, reason: "private reason" };
    const unexpected = () => { throw new Error("unexpected wake"); };
    assert.throws(() => retireTaskDriver(db, authority, input, [], unexpected), /live driver grant/);
    const grant = issueDriverGrant(db, authority, "2099-01-01T00:00:00Z");
    assert.throws(() => retireTaskDriver(db, authority, { ...input, revision: "stale" }, [], unexpected), /changed/);
    assert.throws(() => retireTaskDriver(db, authority, input, ["implementer"], unexpected), /review/);
    let wakes = 0;
    const wake = () => { wakes++; assert.equal(grantOperations(db, grant.grantId).at(-1)?.action, "retire_task"); };
    const result = retireTaskDriver(db, authority, input, [], wake);
    assert.deepEqual(retireTaskDriver(db, authority, input, [], wake), result);
    assert.equal(wakes, 1);
    const task = db.prepare("SELECT retired_by, retired_reason FROM tasks WHERE order_id = ? AND n = 1").get(id)!;
    assert.equal(task.retired_by, "driver");
    assert.equal(task.retired_reason, input.reason);
    assert.equal(JSON.stringify(grantOperations(db, grant.grantId).at(-1)?.result).includes(input.reason), false);
    assert.throws(() => retireTaskDriver(db, authority, { ...input, reason: "changed" }, [], unexpected), /key/);
    revokeDriverGrant(db, root);
    assert.throws(() => retireTaskDriver(db, authority, input, [], unexpected), /live driver grant/);
  } finally { db.close(); rmSync(root, { recursive: true, force: true }); }
});

test("driver hold and release bind their targets and audit before post-commit work", async () => {
  const root = mkdtempSync(join(tmpdir(), "driver-hold-"));
  const db = openDb(join(root, "db"));
  try {
    const authority = driverAuthority({ repo: root, side: "work", account: "account", route: "route" });
    const make = (repo: string, slug: string) => createOrder(db, {
      factory: "test", repo, slug, title: slug, goal: "goal", direct: true, definitionHash: "hash",
    }).orderId;
    const id = make(root, "held");
    const foreign = make(join(root, "other"), "foreign");
    const hold = { id, key: "hold", revision: orderRevision(db, id)! };
    const unexpected = async () => { throw new Error("unexpected post-commit work"); };
    await assert.rejects(holdDriver(db, authority, hold, unexpected), /live driver grant/);
    await assert.rejects(releaseDriver(db, authority, hold, unexpected), /live driver grant/);
    const grant = issueDriverGrant(db, authority, "2099-01-01T00:00:00Z");
    await assert.rejects(holdDriver(db, authority, { ...hold, until: foreign }, unexpected), /not of/);
    await assert.rejects(holdDriver(db, authority, { ...hold, id: foreign }, unexpected), /not of/);
    await assert.rejects(releaseDriver(db, authority, { ...hold, id: foreign }, unexpected), /not of/);
    await assert.rejects(holdDriver(db, authority, { ...hold, revision: "stale" }, unexpected), /changed/);
    let stops = 0;
    const finish = async () => { stops++; assert.equal(grantOperations(db, grant.grantId).at(-1)?.action, "hold"); };
    const held = await holdDriver(db, authority, hold, finish);
    assert.equal(ownerHold(db, id)?.by, "driver");
    assert.deepEqual(await holdDriver(db, authority, hold, finish), held);
    assert.equal(stops, 1);
    await assert.rejects(holdDriver(db, authority, { ...hold, until: id }, unexpected), /key/);
    const release = { id, key: "release", revision: orderRevision(db, id)! };
    await assert.rejects(releaseDriver(db, authority, { ...release, revision: "stale" }, unexpected), /changed/);
    let wakes = 0;
    const wake = async () => { wakes++; assert.equal(grantOperations(db, grant.grantId).at(-1)?.action, "release"); };
    const released = await releaseDriver(db, authority, release, wake);
    assert.equal(ownerHold(db, id), undefined);
    assert.deepEqual(await releaseDriver(db, authority, release, wake), released);
    assert.equal(wakes, 1);
    revokeDriverGrant(db, root);
    await assert.rejects(holdDriver(db, authority, hold, unexpected), /live driver grant/);
    await assert.rejects(releaseDriver(db, authority, release, unexpected), /live driver grant/);
  } finally { db.close(); rmSync(root, { recursive: true, force: true }); }
});

test("driver replies only to blocked local orders and audits before waking", async () => {
  const root = mkdtempSync(join(tmpdir(), "driver-reply-"));
  const db = openDb(join(root, "db"));
  try {
    const authority = driverAuthority({ repo: root, side: "work", account: "account", route: "route" });
    const make = (repo: string, slug: string) => createOrder(db, {
      factory: "test", repo, slug, title: slug, goal: "goal", direct: true, definitionHash: "hash",
    }).orderId;
    const id = make(root, "reply");
    const input = () => ({ id, key: "reply-1", text: "private direction", revision: orderRevision(db, id)! });
    const wake = () => { throw new Error("unexpected wake"); };
    await assert.rejects(replyDriver(db, authority, input(), wake), /live driver grant/);
    const grant = issueDriverGrant(db, authority, "2099-01-01T00:00:00Z");
    await assert.rejects(replyDriver(db, authority, input(), wake), /not blocked/);
    blockOrder(db, id, "waiting");
    const args = input();
    await assert.rejects(replyDriver(db, authority, { ...args, revision: "stale" }, wake), /changed/);
    const foreign = make(join(root, "other"), "foreign");
    blockOrder(db, foreign, "waiting");
    await assert.rejects(replyDriver(db, authority, { ...args, id: foreign }, wake), /not of/);
    db.prepare("INSERT INTO owner_gates (attempt_id, order_id, change, digest, code, answers, opened_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run("attempt", id, "change", "digest", "code", "[]", "now");
    await assert.rejects(replyDriver(db, authority, args, wake), /owner gate/);
    db.prepare("DELETE FROM owner_gates WHERE attempt_id = ?").run("attempt");
    let wakes = 0;
    const observed = () => { wakes++; assert.equal(grantOperations(db, grant.grantId).at(-1)?.action, "reply"); };
    const result = await replyDriver(db, authority, args, observed) as { event: string };
    assert.equal(isQualifyingReply(db, id, result.event), true);
    assert.equal(JSON.parse(db.prepare("SELECT payload FROM events WHERE event_id = ?").get(result.event)!.payload as string).delegated, grant.grantId);
    assert.deepEqual(await replyDriver(db, authority, args, observed), result);
    assert.equal(wakes, 1);
    assert.equal(orderById(db, id).state, "open");
    assert.equal(JSON.stringify(grantOperations(db, grant.grantId).at(-1)?.result).includes(args.text), false);
    await assert.rejects(replyDriver(db, authority, { ...args, text: "changed" }, wake), /key/);
    blockOrder(db, id, "merge", { action: { kind: "merge", protectedPaths: [] } });
    const mergeArgs = { ...input(), key: "reply-2" };
    const revision = await replyDriver(db, authority, mergeArgs, observed) as { event: string };
    assert.equal(isRevision(db, revision.event), true);
    revokeDriverGrant(db, root);
    await assert.rejects(replyDriver(db, authority, mergeArgs, wake), /live driver grant/);
  } finally { db.close(); rmSync(root, { recursive: true, force: true }); }
});

test("a behavior answer and its attribution commit together before wake", () => {
  const root = mkdtempSync(join(tmpdir(), "driver-answer-"));
  const db = openDb(join(root, "db"));
  try {
    const authority = driverAuthority({ repo: root, side: "work", account: "account", route: "route" });
    const grant = issueDriverGrant(db, authority, "2099-01-01T00:00:00Z");
    const id = createRequest(db, { repo: root, text: "request", origin: "external" });
    finishRequest(db, id, { kind: "questions", questions: [{ question: "Behavior?", kind: "behavior" }] } as never);
    const revision = requestRevision(requestRows(db)[0]!)!;
    let wakes = 0;
    const args = { id, key: "answer-1", text: "answer", revision };
    const wake = () => { wakes++; assert.equal(grantOperations(db, grant.grantId).at(-1)?.action, "answer"); };
    answerDriver(db, authority, args, wake);
    answerDriver(db, authority, args, wake);
    assert.equal(wakes, 1);
    const row = requestRows(db)[0]!;
    assert.equal(row.origin, "external");
    assert.equal(row.state, "running");
    assert.deepEqual(row.entries.at(-1)?.delegated, { grantId: grant.grantId, operationId: args.key });
    assert.equal(row.entries.at(-1)?.text, "answer");
    const audit = grantOperations(db, grant.grantId).at(-1)!;
    assert.equal(audit.actor, "driver");
    assert.equal(audit.target, id);
    assert.equal(audit.revision, revision);
    assert.deepEqual(audit.result, { request: id });
    assert.throws(() => answerDriver(db, authority, { ...args, text: "different" }, wake), /key/);
    assert.throws(() => answerDriver(db, authority, { ...args, revision: "different" }, wake), /key/);
    revokeDriverGrant(db, root);
    assert.throws(() => answerDriver(db, authority, args, wake), /live driver grant/);
    issueDriverGrant(db, authority, "2099-01-01T00:00:00Z");
    assert.throws(() => answerDriver(db, authority, { ...args, key: "new-key", grantId: grant.grantId }, wake), /revoked/);
    assert.throws(() => answerDriver(db, authority, args, wake), /key/);
  } finally { db.close(); rmSync(root, { recursive: true, force: true }); }
});

test("answers require a live grant and a current local behavior batch", () => {
  const root = mkdtempSync(join(tmpdir(), "driver-answer-"));
  const db = openDb(join(root, "db"));
  try {
    const authority = driverAuthority({ repo: root, side: "work", account: "account", route: "route" });
    const make = (repo: string, questions: unknown[]) => {
      const id = createRequest(db, { repo, text: "request" });
      finishRequest(db, id, { kind: "questions", questions } as never);
      return { id, key: id, text: "answer", revision: requestRevision(requestRows(db).find((row) => row.requestId === id)!)! };
    };
    const local = make(root, [{ question: "Behavior?", kind: "behavior" }]);
    const wake = () => { throw new Error("unexpected wake"); };
    assert.throws(() => answerDriver(db, authority, local, wake), /live driver grant/);
    const expired = issueDriverGrant(db, authority, "2000-01-02T00:00:00Z", new Date("2000-01-01T00:00:00Z"));
    assert.throws(() => answerDriver(db, authority, local, wake), /live driver grant/);
    const grant = issueDriverGrant(db, authority, "2099-01-01T00:00:00Z");
    assert.throws(() => answerDriver(db, authority, { ...local, revision: "stale" }, wake), /changed/);
    const foreign = make(join(root, "other"), [{ question: "Behavior?", kind: "behavior" }]);
    assert.throws(() => answerDriver(db, authority, foreign, wake), /not of/);
    for (const questions of [[], [{ question: "Untyped?" }],
      [{ question: "Behavior?", kind: "behavior" }, { question: "Other?", kind: "scope" }]]) {
      assert.throws(() => answerDriver(db, authority, make(root, questions), wake), /behavior questions/);
    }
    assert.equal(grantOperations(db, grant.grantId).filter((op) => op.action === "answer").length, 0);
    assert.equal(grantOperations(db, expired.grantId).filter((op) => op.action === "answer").length, 0);
    revokeDriverGrant(db, root);
    assert.throws(() => answerDriver(db, authority, local, wake), /live driver grant/);
  } finally { db.close(); rmSync(root, { recursive: true, force: true }); }
});

test("driver Hand in records its orders before wake and replays without another effect", async (t) => {
  const l = await granted(t);
  const authority = driverAuthority(l.authority);
  const grant = issueDriverGrant(l.db, authority, "2099-01-01T00:00:00Z");
  const id = l.drafted();
  const revision = requestRevision(requestRows(l.db).find((row) => row.requestId === id)!)!;
  const input = { id, key: "hand-in-1", revision };
  let wakes = 0;
  const wake = () => {
    wakes++;
    assert.equal(grantOperations(l.db, grant.grantId).at(-1)?.action, "hand_in");
    return undefined;
  };
  const result = await handInDriver(l.paths, l.db, authority, input, wake);
  assert.ok(result.orders.length);
  for (const order of result.orders) {
    const event = l.db.prepare("SELECT payload FROM events WHERE order_id = ? AND kind = 'input' ORDER BY rowid LIMIT 1").get(order.order)!;
    assert.equal(JSON.parse(event.payload as string).provenance, "grant_hand_in");
  }
  assert.deepEqual(grantOperations(l.db, grant.grantId).at(-1)?.result, result);
  assert.equal(requestRows(l.db).find((row) => row.requestId === id)?.origin, "external");
  assert.deepEqual(await handInDriver(l.paths, l.db, authority, input, wake), result);
  assert.equal(wakes, 1);
  await assert.rejects(handInDriver(l.paths, l.db, authority, { ...input, lane: "other" }, wake), /key/);
  revokeDriverGrant(l.db, authority.repo);
  await assert.rejects(handInDriver(l.paths, l.db, authority, input, wake), /live driver grant/);
});

test("driver Hand in leaves a stale lane removal preview and audit unchanged", async (t) => {
  const l = await granted(t, { lanes: true });
  const authority = driverAuthority(l.authority);
  const grant = issueDriverGrant(l.db, authority, "2099-01-01T00:00:00Z");
  const id = l.drafted({ ...fitting, lane_definition: { operation: "remove", lane: "docs", goal: "", stages: [], new_roles: [], checks: [], approvals: [] }, affected_orders: [] });
  l.order("late", { lane: "docs" });
  const before = requestRows(l.db).find((row) => row.requestId === id)!;
  const orders = l.db.prepare("SELECT count(*) AS n FROM orders").get()!.n;
  const audit = grantOperations(l.db, grant.grantId);
  await assert.rejects(handInDriver(l.paths, l.db, authority, { id, key: "stale", revision: requestRevision(before)! }, () => { throw new Error("unexpected wake"); }), /more orders are now in lane/);
  assert.deepEqual(requestRows(l.db).find((row) => row.requestId === id), before);
  assert.equal(l.db.prepare("SELECT count(*) AS n FROM orders").get()!.n, orders);
  assert.deepEqual(grantOperations(l.db, grant.grantId), audit);
});
