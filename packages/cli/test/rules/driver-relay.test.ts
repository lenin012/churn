import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { addInput, addTask, blockOrder, createOrder, createRequest, finishRequest, grantOperations, insertInput, isQualifyingReply, isRevision, latestQualifyingReply, openDb, orderById, orderHistory, orderRevision, ownerHold, requestRows, requestRevision, storeTakenDefaults, discardRequest, migrations, pendingFollowUp, settleEvent } from "../../src/db.ts";
import { driverAuthority, issueDriverGrant, revokeDriverGrant } from "../../src/driver-grant.ts";
import { answerDriver, handInDriver, holdDriver, releaseDriver, replyDriver, retireTaskDriver } from "../../src/driver-relay.ts";
import { eventPrompt } from "../../src/prompt.ts";
import { fitting, granted } from "./orders-31-45-fixtures.ts";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { isKilled, startRun } from "../../src/curate.ts";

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

test("reply boundaries, lookups and prompt guidance agree", () => {
  const db = openDb(":memory:");
  try {
    const make = (slug: string) => createOrder(db, { factory: "test", repo: "/repo", slug, title: slug, goal: "goal", direct: true, definitionHash: "hash" }).orderId;
    const id = make("reply-predicate");
    const other = make("other-predicate");
    addTask(db, id, { role: "implementer", brief: "b", checks: [] });
    const cases: [Record<string, unknown>, boolean][] = [
      [{ say: true }, true], [{ revisesAfter: 0 }, true], [{ delegated: "grant" }, true],
      [{ say: true, answer: null }, true], [{ say: true, answer: "" }, false],
      [{ say: true, answer: false }, false], [{ say: 1 }, false], [{ revisesAfter: "0" }, false],
      [{ delegated: "" }, false], [{ delegated: true }, false], [{}, false],
    ];
    let latest: string | undefined;
    for (const [fields, expected] of cases) {
      const payload = { text: "continue", ...fields };
      const eventId = insertInput(db, id, payload as never);
      const stored = JSON.parse(db.prepare("SELECT payload FROM events WHERE event_id = ?").get(eventId)!.payload as string);
      assert.equal(Object.hasOwn(stored, "budgetAfter"), expected, JSON.stringify(fields));
      if (expected) { assert.equal(stored.budgetAfter, null); latest = eventId; }
      assert.equal(isQualifyingReply(db, id, eventId), expected, JSON.stringify(fields));
      assert.equal(isQualifyingReply(db, other, eventId), false);
      assert.equal(latestQualifyingReply(db, id)?.event_id, latest);
      const prompt = eventPrompt(orderHistory(db, id), { eventId, kind: "input", payload }, { roles: ["implementer"], attempts: 2 });
      assert.equal(prompt.includes("On this reply, add_task may"), expected, JSON.stringify(fields));
    }
    const taskId = db.prepare("SELECT task_id FROM tasks WHERE order_id = ?").get(id)!.task_id;
    db.prepare("INSERT INTO attempts (attempt_id, order_id, task_id, starter_pid, run_dir, result, minutes, started_at) VALUES (?, ?, ?, 1, '', 'lost', 0, ?)")
      .run("first", id, taskId!, "2026-01-01T00:00:00Z");
    const anchored = insertInput(db, id, { text: "again", say: true });
    assert.equal(JSON.parse(db.prepare("SELECT payload FROM events WHERE event_id = ?").get(anchored)!.payload as string).budgetAfter, "first");
    assert.equal(orderHistory(db, id).tasks[0]!.used, 0);
    db.prepare("INSERT INTO attempts (attempt_id, order_id, task_id, starter_pid, run_dir, result, minutes, started_at) VALUES (?, ?, ?, 1, '', 'lost', 0, ?)")
      .run("second", id, taskId!, "2026-01-03T00:00:00Z");
    const unmarked = insertInput(db, id, { text: "unmarked" });
    assert.equal(latestQualifyingReply(db, id)?.event_id, anchored);
    assert.equal(orderHistory(db, id).tasks[0]!.used, 1);
    db.prepare("INSERT INTO events (event_id, order_id, kind, payload, created_at) VALUES (?, ?, 'merge_failed', ?, ?)")
      .run("non-input", id, JSON.stringify({ say: true, cause: "conflict", files: [] }), "2026-01-04T00:00:00Z");
    assert.equal(isQualifyingReply(db, id, "non-input"), false);
    assert.equal(latestQualifyingReply(db, id)?.event_id, anchored);
    assert.doesNotMatch(eventPrompt(orderHistory(db, id), { eventId: "non-input", kind: "merge_failed", payload: { say: true, cause: "conflict", files: [] } }, { roles: [], attempts: 2 }), /On this reply, add_task may/);
    db.prepare("UPDATE events SET payload = ?, created_at = ?, settled_at = ? WHERE event_id = ?")
      .run(JSON.stringify({ text: "historical", say: true }), "2026-01-02T00:00:00Z", "2026-01-04T00:00:00Z", anchored);
    assert.equal(latestQualifyingReply(db, id)?.event_id, anchored);
    assert.equal(isQualifyingReply(db, id, anchored), true);
    assert.equal(orderHistory(db, id).tasks[0]!.used, 1);
    assert.equal(isQualifyingReply(db, id, unmarked), false);
  } finally { db.close(); }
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

test("the driver's effects are limited to the grant's stored actions and choices", async () => {
  const root = mkdtempSync(join(tmpdir(), "driver-limits-"));
  const db = openDb(join(root, "db"));
  try {
    const authority = driverAuthority({ repo: root, side: "work", account: "account", route: "route" });
    const grant = issueDriverGrant(db, authority, "2099-01-01T00:00:00Z");
    const store = (column: "actions" | "choices", values: string[]) =>
      db.prepare(`UPDATE grants SET ${column} = ? WHERE grant_id = ?`).run(JSON.stringify(values), grant.grantId);
    const audit = () => grantOperations(db, grant.grantId);
    const unchanged = audit();

    const order = createOrder(db, { factory: "test", repo: root, slug: "held", title: "held", goal: "goal", direct: true, definitionHash: "hash" }).orderId;
    const revision = orderRevision(db, order)!;
    store("actions", grant.actions.filter((action) => action !== "hold"));
    await assert.rejects(holdDriver(db, authority, { id: order, key: "hold", revision },
      async () => { throw new Error("unexpected post-commit work"); }), /does not allow hold/);
    assert.equal(ownerHold(db, order), undefined);
    assert.equal(orderRevision(db, order), revision);
    assert.deepEqual(audit(), unchanged);

    store("actions", grant.actions);
    const ask = (questions: unknown[]) => {
      const id = createRequest(db, { repo: root, text: "request" });
      finishRequest(db, id, { kind: "questions", questions } as never);
      return id;
    };
    const row = (id: string) => requestRows(db).find((request) => request.requestId === id)!;
    const answer = (id: string, wake: () => void) =>
      answerDriver(db, authority, { id, key: id, text: "answer", revision: requestRevision(row(id))! }, wake);
    const refused = (id: string) => {
      const before = row(id);
      assert.throws(() => answer(id, () => { throw new Error("unexpected wake"); }), /grant covers only/);
      assert.deepEqual(row(id), before);
      assert.deepEqual(audit(), unchanged);
    };
    const mixed = ask([{ question: "Behavior?", kind: "behavior" }, { question: "Scope?", kind: "scope" }]);
    const untyped = ask([{ question: "Untyped?" }]);
    refused(mixed);
    refused(untyped);
    store("choices", ["behavior", "scope"]);
    refused(untyped);
    let wakes = 0;
    answer(mixed, () => { wakes++; });
    assert.equal(wakes, 1);
    assert.equal(row(mixed).state, "running");
    assert.equal(audit().at(-1)?.action, "answer");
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

test("driver Hand in stays on the draft's own lane and refuses what waits for the owner", async (t) => {
  const l = await granted(t, { lanes: true });
  const authority = driverAuthority(l.authority);
  const grant = issueDriverGrant(l.db, authority, "2099-01-01T00:00:00Z");
  const draft = { lane: "docs", lane_reason: "So." };
  const row = (id: string) => requestRows(l.db).find((request) => request.requestId === id)!;
  const orders = () => l.db.prepare("SELECT count(*) AS n FROM orders").get()!.n;
  let wakes = 0;
  const wake = () => { wakes++; return undefined; };

  const own = l.drafted(draft);
  const defaulted = l.drafted(draft);
  storeTakenDefaults(l.db, defaulted, [{} as Parameters<typeof storeTakenDefaults>[2][number]]);
  const asked = createRequest(l.db, { repo: l.repo, text: "Name the error.", origin: "external" });
  finishRequest(l.db, asked, { kind: "questions", questions: [{ question: "Behavior?", kind: "behavior" }] } as never);

  for (const [id, lane, refusal] of [
    [own, "docs", /only on its own lane/],
    [own, "ui", /only on its own lane/],
    [defaulted, undefined, /default that the owner has not seen/],
    [l.drafted({}, "owner"), undefined, /external requests only/],
    [asked, undefined, /not drafted/],
  ] as const) {
    const before = row(id);
    const count = orders();
    const audit = grantOperations(l.db, grant.grantId);
    const input = { id, key: `refused-${id}-${lane}`, revision: requestRevision(before)!, lane };
    await assert.rejects(handInDriver(l.paths, l.db, authority, input, wake), refusal);
    assert.deepEqual(row(id), before);
    assert.equal(orders(), count);
    assert.deepEqual(grantOperations(l.db, grant.grantId), audit);
    assert.equal(wakes, 0);
  }

  const result = await handInDriver(l.paths, l.db, authority,
    { id: own, key: "own-lane", revision: requestRevision(row(own))! }, wake);
  assert.equal(result.orders.length, 1);
  assert.equal(l.db.prepare("SELECT lane FROM orders WHERE order_id = ?").get(result.orders[0]!.order)!.lane, "docs");
  assert.equal(wakes, 1);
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

/** A database with a driver grant, and what the follow-up cases act on. */
function followUps() {
  const root = mkdtempSync(join(tmpdir(), "driver-follow-up-"));
  const path = join(root, "db");
  const authority = driverAuthority({ repo: root, side: "work", account: "account", route: "route" });
  let db = openDb(path);
  const grant = issueDriverGrant(db, authority, "2099-01-01T00:00:00Z");
  return {
    root, authority, grant,
    get db() { return db; },
    reopen() { db.close(); db = openDb(path); },
    close() { db.close(); rmSync(root, { recursive: true, force: true }); },
    order(slug: string) {
      return createOrder(db, { factory: "test", repo: root, slug, title: slug, goal: "goal", direct: true, definitionHash: "hash" }).orderId;
    },
    asked() {
      const id = createRequest(db, { repo: root, text: "request" });
      finishRequest(db, id, { kind: "questions", questions: [{ question: "Behavior?", kind: "behavior" }] } as never);
      return { id, key: `answer-${id}`, text: "answer", revision: requestRevision(requestRows(db).find((row) => row.requestId === id)!)! };
    },
    blocked(slug: string) {
      const id = this.order(slug);
      blockOrder(db, id, "waiting");
      return { id, key: `reply-${slug}`, text: "direction", revision: orderRevision(db, id)! };
    },
    retiring(slug: string, { input = true } = {}) {
      const id = this.order(slug);
      addTask(db, id, { role: "implementer", brief: "b", checks: [] });
      db.prepare("UPDATE tasks SET state = 'failed' WHERE order_id = ?").run(id);
      // A retirement makes an event only for an order with an input, which a new order has.
      if (!input) db.prepare("DELETE FROM events WHERE order_id = ?").run(id);
      return { id, key: `retire-${slug}`, task: 1, reason: "superseded", revision: orderRevision(db, id)! };
    },
    count: (table: "events" | "request_entries") => db.prepare(`SELECT count(*) AS n FROM ${table}`).get()!.n,
  };
}

const failing = () => { throw new Error("no process"); };
const unexpected = () => { throw new Error("unexpected dispatch"); };

test("a replay starts what a committed answer, reply or retirement left unstarted, once", async () => {
  const f = followUps();
  try {
    const answer = f.asked();
    const reply = f.blocked("replied");
    const retire = f.retiring("retired");
    const acts = [
      async (wake: () => void) => answerDriver(f.db, f.authority, answer, wake),
      (wake: () => void) => replyDriver(f.db, f.authority, reply, wake),
      async (wake: () => void) => retireTaskDriver(f.db, f.authority, retire, [], wake),
    ];
    for (const act of acts) {
      await assert.rejects(act(failing), /recorded, but no process\. The same call with the same key/);
      const done = [f.count("events"), f.count("request_entries"), grantOperations(f.db, f.grant.grantId)];
      f.reopen();
      let wakes = 0;
      const wake = () => { wakes++; };
      const result = await act(wake);
      assert.deepEqual(await act(wake), result);
      assert.equal(wakes, 1);
      assert.deepEqual([f.count("events"), f.count("request_entries"), grantOperations(f.db, f.grant.grantId)], done);
    }
    assert.equal(grantOperations(f.db, f.grant.grantId).filter((op) => op.action !== "driver_grant.issue").length, 3);
  } finally { f.close(); }
});

test("a replay starts nothing that is obsolete, refused, from before the change, or never owed", async () => {
  const f = followUps();
  try {
    const pending = (key: string) => pendingFollowUp(f.db, f.root, key);

    const settled = f.blocked("settled");
    await assert.rejects(replyDriver(f.db, f.authority, settled, failing), /recorded/);
    settleEvent(f.db, latestQualifyingReply(f.db, settled.id)!.event_id as string);
    await replyDriver(f.db, f.authority, settled, unexpected);
    assert.equal(pending(settled.key), undefined);

    const legacy = f.blocked("legacy");
    await assert.rejects(replyDriver(f.db, f.authority, legacy, failing), /recorded/);
    await assert.rejects(replyDriver(f.db, f.authority, { ...legacy, text: "changed" }, unexpected), /key/);
    f.db.exec("ALTER TABLE operations DROP COLUMN follow_up");
    f.db.exec(migrations.find((migration) => migration.includes("follow_up"))!);
    await replyDriver(f.db, f.authority, legacy, unexpected);

    const eventless = f.retiring("eventless", { input: false });
    retireTaskDriver(f.db, f.authority, eventless, [], unexpected);
    retireTaskDriver(f.db, f.authority, eventless, [], unexpected);
    assert.equal(pending(eventless.key), undefined);

    const revoked = f.blocked("revoked");
    await assert.rejects(replyDriver(f.db, f.authority, revoked, failing), /recorded/);
    revokeDriverGrant(f.db, f.root);
    await assert.rejects(replyDriver(f.db, f.authority, revoked, unexpected), /live driver grant/);
    assert.equal(pending(revoked.key)?.kind, "wake");
  } finally { f.close(); }
});

test("an answer whose curator cannot start names no runner, and a replay starts one", async (t) => {
  const l = await granted(t);
  const authority = driverAuthority(l.authority);
  issueDriverGrant(l.db, authority, "2099-01-01T00:00:00Z");
  const row = (id: string) => requestRows(l.db).find((request) => request.requestId === id)!;
  const ask = () => {
    const id = createRequest(l.db, { repo: l.repo, text: "Name the error." });
    finishRequest(l.db, id, { kind: "questions", questions: [{ question: "Behavior?", kind: "behavior" }] } as never);
    return { id, key: `answer-${id}`, text: "answer", revision: requestRevision(row(id))! };
  };
  const [replayed, discarded] = [ask(), ask()];
  const wake = (id: string) => () => startRun(l.paths, l.db, id);
  const { spawn } = childProcess;
  Object.assign(childProcess, { spawn: () => ({ pid: undefined, unref() {}, on() {} }) });
  syncBuiltinESMExports();
  try {
    for (const input of [replayed, discarded]) {
      assert.throws(() => answerDriver(l.db, authority, input, wake(input.id)), /could not start churn curate-run/);
      assert.equal(isKilled(row(input.id)), true);
      assert.notEqual(row(input.id).runnerPid, process.pid);
    }
  } finally {
    Object.assign(childProcess, { spawn });
    syncBuiltinESMExports();
  }
  assert.equal(discardRequest(l.db, discarded.id), undefined);
  answerDriver(l.db, authority, replayed, wake(replayed.id));
  assert.equal(isKilled(row(replayed.id)), false);
  assert.ok(row(replayed.id).runnerPid > 0);
  assert.notEqual(row(replayed.id).runnerPid, process.pid);
});
