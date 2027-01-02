import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { StatePaths } from "@churn/journal";
import { addAnswer, claimLeadRun, endLeadRun, addInput, addTask, blockOrder, createOrder, createRequest, finishRequest, grantOperations, insertInput, isQualifyingReply, isRevision, latestQualifyingReply, openDb, orderById, orderHistory, orderRevision, ownerHold, requestRows, requestRevision, storeTakenDefaults, discardRequest, migrations, pendingFollowUp, settleEvent, alive, claimAttempt, type Db, holdOrder, leadRuns, settleStopped } from "../../src/db.ts";
import { driverAuthority, issueDriverGrant, revokeDriverGrant } from "../../src/driver-grant.ts";
import { answerDriver, handInDriver, holdDriver, releaseDriver, replyDriver, retireTaskDriver } from "../../src/driver-relay.ts";
import { eventPrompt } from "../../src/prompt.ts";
import { fitting, fittingFeature, granted } from "./orders-31-45-fixtures.ts";
import { commands, newPid } from "./no-process.ts";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { failKilled, isKilled, startRun } from "../../src/curate.ts";
import { digest } from "../../src/admission.ts";
import { openLegacyDb } from "../legacy-db.ts";

/** An attempt that runs for the order of `slug`, which a hold then stops. */
const startAttempt = (db: Db, repo: string, slug: string) => claimAttempt(db, {
  factory: "test", repo, slug, title: slug, goal: "goal", definitionHash: "hash", role: "implementer", checks: [],
  minutes: 1, lastRunDir: 0, runDir: (id) => join(repo, id),
});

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
    const paths = { root } as StatePaths;
    const id = make(root, "held");
    startAttempt(db, root, "held");
    const idle = make(root, "idle");
    const foreign = make(join(root, "other"), "foreign");
    const hold = { id, key: "hold", revision: orderRevision(db, id)! };
    const unexpected = async () => { throw new Error("unexpected post-commit work"); };
    await assert.rejects(holdDriver(paths, db, authority, hold, unexpected), /live driver grant/);
    await assert.rejects(releaseDriver(paths, db, authority, hold, unexpected), /live driver grant/);
    const grant = issueDriverGrant(db, authority, "2099-01-01T00:00:00Z");
    await assert.rejects(holdDriver(paths, db, authority, { ...hold, until: foreign }, unexpected), /not of/);
    await assert.rejects(holdDriver(paths, db, authority, { ...hold, id: foreign }, unexpected), /not of/);
    await assert.rejects(releaseDriver(paths, db, authority, { ...hold, id: foreign }, unexpected), /not of/);
    await assert.rejects(holdDriver(paths, db, authority, { ...hold, revision: "stale" }, unexpected), /changed/);
    await holdDriver(paths, db, authority, { id: idle, key: "idle", revision: orderRevision(db, idle)! }, unexpected);
    let stops = 0;
    const finish = async (stopped: string[]) => {
      stops++;
      assert.equal(grantOperations(db, grant.grantId).at(-1)?.action, "hold");
      for (const attempt of stopped) settleStopped(db, attempt);
    };
    const held = await holdDriver(paths, db, authority, hold, finish);
    assert.equal(ownerHold(db, id)?.by, "driver");
    assert.deepEqual(await holdDriver(paths, db, authority, hold, finish), held);
    assert.equal(stops, 1);
    await assert.rejects(holdDriver(paths, db, authority, { ...hold, until: id }, unexpected), /key/);
    const release = { id, key: "release", revision: orderRevision(db, id)! };
    await assert.rejects(releaseDriver(paths, db, authority, { ...release, revision: "stale" }, unexpected), /changed/);
    let wakes = 0;
    const wake = async () => { wakes++; assert.equal(grantOperations(db, grant.grantId).at(-1)?.action, "release"); };
    const released = await releaseDriver(paths, db, authority, release, wake);
    assert.equal(ownerHold(db, id), undefined);
    assert.deepEqual(released, {
      order: id, slug: "held", releasedHold: { until: null }, removedLeadWaits: [], remaining: [],
    });
    assert.deepEqual(grantOperations(db, grant.grantId).at(-1)?.result, released);
    assert.deepEqual(await releaseDriver(paths, db, authority, release, wake), released);
    assert.equal(wakes, 1);
    // A result that an earlier runtime recorded replays as it is.
    const legacy = { order: id, slug: "held" };
    db.prepare("UPDATE operations SET result = ? WHERE operation_id = ?").run(JSON.stringify(legacy), release.key);
    assert.deepEqual(await releaseDriver(paths, db, authority, release, wake), legacy);
    assert.equal(wakes, 1);
    revokeDriverGrant(db, root);
    await assert.rejects(holdDriver(paths, db, authority, hold, unexpected), /live driver grant/);
    await assert.rejects(releaseDriver(paths, db, authority, release, unexpected), /live driver grant/);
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
    await assert.rejects(holdDriver({ root } as StatePaths, db, authority, { id: order, key: "hold", revision },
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

test("a replay starts nothing that is obsolete, refused, or never owed", async () => {
  const f = followUps();
  try {
    const pending = (key: string) => pendingFollowUp(f.db, f.root, key);

    const settled = f.blocked("settled");
    await assert.rejects(replyDriver(f.db, f.authority, settled, failing), /recorded/);
    settleEvent(f.db, latestQualifyingReply(f.db, settled.id)!.event_id as string);
    await replyDriver(f.db, f.authority, settled, unexpected);
    assert.equal(pending(settled.key), undefined);

    const reused = f.blocked("reused");
    await assert.rejects(replyDriver(f.db, f.authority, reused, failing), /recorded/);
    await assert.rejects(replyDriver(f.db, f.authority, { ...reused, text: "changed" }, unexpected), /key/);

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

test("a replay starts nothing for an operation from before the follow-up column", async () => {
  const root = mkdtempSync(join(tmpdir(), "driver-legacy-replay-"));
  const path = join(root, "db");
  const authority = driverAuthority({ repo: root, side: "work", account: "account", route: "route" });
  const input = { id: "test/legacy", key: "reply-legacy", text: "direction", revision: "before" };
  const result = { order: input.id, slug: "legacy", event: "input:legacy" };
  const at = "2026-01-01T00:00:00.000Z";
  try {
    const old = openLegacyDb(path, migrations.findIndex((m) => m.includes("ADD COLUMN follow_up")));
    try {
      // Plain SQL: the current writers of operations and grants need the follow-up column.
      old.prepare(`INSERT INTO orders (order_id, factory, repo, slug, title, goal, state, branch, definition_hash, created_at, updated_at)
        VALUES (?, 'test', ?, 'legacy', 'legacy', 'goal', 'open', 'legacy', 'hash', ?, ?)`).run(input.id, root, at, at);
      // The order is open and the event unsettled, so a follow-up that an upgrade filled in would dispatch.
      old.prepare("INSERT INTO events (event_id, order_id, kind, payload, created_at) VALUES (?, ?, 'input', ?, ?)")
        .run(result.event, input.id, JSON.stringify({ text: input.text, delegated: "grant" }), at);
      old.prepare(`INSERT INTO grants (grant_id, repo, level, side, account, route, criteria, scope, actions, choices, limits,
        state, version, expires_at, created_at, updated_at)
        VALUES ('grant', ?, 'project', 'work', 'account', 'driver:route', '[]', ?, '["reply"]', '["behavior"]', ?,
        'active', 1, '2099-01-01T00:00:00.000Z', ?, ?)`)
        .run(root, '{"paths":[],"leave":[]}', '{"retries":0,"concurrent":0,"ceilingMicros":null}', at, at);
      old.prepare(`INSERT INTO operations (operation_id, repo, grant_id, actor, action, target, revision, input_hash, outcome, result, at)
        VALUES (?, ?, 'grant', 'driver', 'reply', ?, ?, ?, 'committed', ?, ?)`)
        .run(input.key, root, input.id, input.revision, digest([input.text]), JSON.stringify(result), at);
    } finally { old.close(); }
    const db = openDb(path);
    try {
      await assert.rejects(replyDriver(db, authority, { ...input, text: "changed" }, unexpected), /key/);
      assert.deepEqual(await replyDriver(db, authority, input, unexpected), result);
      assert.equal(pendingFollowUp(db, root, input.key), undefined);
    } finally { db.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

const noProcess = async () => { throw new Error("no process"); };
const unexpectedWork = async () => { throw new Error("unexpected work"); };

test("a replay finishes the stop of a hold and the wake of a release, once", async () => {
  const f = followUps();
  try {
    const paths = { root: f.root } as StatePaths;
    const id = f.order("held");
    startAttempt(f.db, f.root, "held");
    const hold = { id, key: "hold", revision: orderRevision(f.db, id)! };
    const completed = (action: string) => grantOperations(f.db, f.grant.grantId).filter((op) => op.action === action).length;
    await assert.rejects(holdDriver(paths, f.db, f.authority, hold, noProcess), /recorded, but no process\. The same call/);
    f.reopen();

    // A stop that only was reported leaves the attempt pending, so the next replay tries again.
    let stops = 0;
    await holdDriver(paths, f.db, f.authority, hold, async () => { stops++; });
    assert.equal(pendingFollowUp(f.db, f.root, hold.key)?.kind, "stop");
    let concurrent: unknown;
    const held = await holdDriver(paths, f.db, f.authority, hold, async (stopped) => {
      stops++;
      const other = openDb(join(f.root, "db"));
      try { concurrent = await holdDriver(paths, other, f.authority, hold, unexpectedWork); } finally { other.close(); }
      for (const attempt of stopped) settleStopped(f.db, attempt);
    });
    assert.deepEqual(concurrent, held);
    await holdDriver(paths, f.db, f.authority, hold, unexpectedWork);
    assert.equal(stops, 2);
    assert.equal(pendingFollowUp(f.db, f.root, hold.key), undefined);
    assert.equal(completed("hold"), 1);
    assert.equal(f.db.prepare("SELECT count(*) AS n FROM hold_intervals WHERE order_id = ?").get(id)!.n, 1);

    const release = { id, key: "release", revision: orderRevision(f.db, id)! };
    await assert.rejects(releaseDriver(paths, f.db, f.authority, release, noProcess), /recorded, but no process/);
    f.reopen();
    let wakes = 0;
    const wake = async () => { wakes++; };
    await releaseDriver(paths, f.db, f.authority, release, wake);
    await releaseDriver(paths, f.db, f.authority, release, wake);
    assert.equal(wakes, 1);
    assert.equal(pendingFollowUp(f.db, f.root, release.key), undefined);
    assert.equal(completed("release"), 1);

    holdOrder(f.db, id, "owner");
    const again = { id, key: "release-again", revision: orderRevision(f.db, id)! };
    await assert.rejects(releaseDriver(paths, f.db, f.authority, again, noProcess), /recorded/);
    holdOrder(f.db, id, "owner");
    await releaseDriver(paths, f.db, f.authority, again, unexpectedWork);
    assert.equal(pendingFollowUp(f.db, f.root, again.key), undefined);
  } finally { f.close(); }
});

/** A feature of two slices, the second after the first, drafted under the grant of `granted` for the driver. */
async function twoSlices(t: TestContext) {
  const l = await granted(t);
  const authority = driverAuthority(l.authority);
  issueDriverGrant(l.db, authority, "2099-01-01T00:00:00Z");
  const id = l.drafted({ ...fittingFeature, slices: fittingFeature.slices.map((slice) => ({ ...slice, after: slice.id === "s2" ? ["s1"] : [] })) });
  const revision = requestRevision(requestRows(l.db).find((row) => row.requestId === id)!)!;
  return { ...l, driver: authority, input: { id, key: "hand-in", revision } };
}

test("a replay of a Hand in wakes only the orders that wait for none and are not held", async (t) => {
  for (const heldFirst of [false, true]) {
    const l = await twoSlices(t);
    await assert.rejects(handInDriver(l.paths, l.db, l.driver, l.input, failing), /recorded, but no process/);
    const made = l.made();
    assert.equal(made.length, 2);
    if (heldFirst) holdOrder(l.db, made[0]!, "owner");
    const woken: string[] = [];
    const wake = (_: unknown, order: { orderId: string }) => { woken.push(order.orderId); return undefined; };
    await handInDriver(l.paths, l.db, l.driver, l.input, wake);
    await handInDriver(l.paths, l.db, l.driver, l.input, wake);
    assert.deepEqual(woken, heldFirst ? [] : [made[0]]);
    assert.deepEqual(l.made(), made);
  }
});

/** The Hand in of `twoSlices` in a factory with a lead, which could not start. `before` runs ahead of the Hand in. */
async function leadNotStarted(t: TestContext, before: (db: Db) => void = () => {}) {
  const l = await twoSlices(t);
  mkdirSync(join(l.repo, ".factory/workers/lead"), { recursive: true });
  writeFileSync(join(l.repo, ".factory/workers/lead/worker.md"),
    "---\ndescription: The lead.\nharness:\n  type: pi\n  model: fake/fake\n---\nYou are the lead.\n");
  before(l.db);
  const { spawn } = childProcess;
  Object.assign(childProcess, { spawn: () => ({ pid: undefined, unref() {}, on() {} }) });
  syncBuiltinESMExports();
  try {
    await assert.rejects(handInDriver(l.paths, l.db, l.driver, l.input), /recorded, but could not start churn lead-run/);
  } finally {
    Object.assign(childProcess, { spawn });
    syncBuiltinESMExports();
  }
  commands.length = 0;
  return { ...l, leadStarts: () => commands.filter((command) => command.startsWith("lead-run ")).length };
}

test("a Hand in whose lead cannot start leaves its orders held by none, and a replay starts the lead once", async (t) => {
  const l = await leadNotStarted(t);
  const made = l.made();
  assert.deepEqual(leadRuns(l.db).map((run) => run.pid), [0]);
  await handInDriver(l.paths, l.db, l.driver, l.input);
  await handInDriver(l.paths, l.db, l.driver, l.input);
  assert.equal(l.leadStarts(), 1);
  const [run, ...others] = leadRuns(l.db);
  assert.deepEqual(others, []);
  assert.equal(alive(run!.pid), true);
  assert.deepEqual(l.made(), made);
});

test("a replay starts the lead while the live process that handed the orders in still holds them", async (t) => {
  for (const otherProcess of [false, true]) {
    // The cleanup fails too, so the orders stay with this process.
    const l = await leadNotStarted(t, (db) => db.exec(
      "CREATE TRIGGER no_cleanup BEFORE UPDATE OF lead_pid ON orders WHEN NEW.lead_pid = 0 BEGIN SELECT RAISE(ABORT, 'busy'); END"));
    assert.deepEqual(leadRuns(l.db).map((run) => run.pid), [process.pid]);
    if (otherProcess) {
      // As if another live process had handed them in and not reached its start yet.
      const holder = newPid();
      l.db.prepare("UPDATE orders SET lead_pid = ? WHERE lead_pid = ?").run(holder, process.pid);
      l.db.prepare("UPDATE operations SET follow_up = json_set(follow_up, '$.holder', ?) WHERE operation_id = ?")
        .run(holder, l.input.key);
    }
    const handedInBy = leadRuns(l.db)[0]!.pid;
    const second = openDb(l.paths.db);
    try {
      await handInDriver(l.paths, second, l.driver, l.input);
    } finally { second.close(); }
    await handInDriver(l.paths, l.db, l.driver, l.input);
    assert.equal(l.leadStarts(), 1);
    const [run, ...others] = leadRuns(l.db);
    assert.deepEqual(others, []);
    assert.equal(alive(run!.pid), true);
    assert.ok(run!.pid !== handedInBy && run!.pid !== process.pid);
  }
});

test("a replay starts no lead for orders that were released or that a live run of the lead took", async (t) => {
  for (const taken of [false, true]) {
    const l = await leadNotStarted(t);
    const { repo } = leadRuns(l.db)[0]!;
    assert.equal(pendingFollowUp(l.db, l.driver.repo, l.input.key)?.kind, "lead");
    if (taken) claimLeadRun(l.db, repo, newPid());
    else endLeadRun(l.db, repo, 0, { failed: true });
    const before = leadRuns(l.db);
    assert.equal(before.length, taken ? 1 : 0);
    await handInDriver(l.paths, l.db, l.driver, l.input);
    assert.equal(l.leadStarts(), 0);
    assert.deepEqual(leadRuns(l.db), before);
    assert.equal(pendingFollowUp(l.db, l.driver.repo, l.input.key), undefined);
  }
});

test("a replay starts no curator for an answer whose request has failed or has a newer answer", () => {
  const f = followUps();
  try {
    for (const newer of [false, true]) {
      const input = f.asked();
      assert.throws(() => answerDriver(f.db, f.authority, input, failing), /recorded/);
      failKilled(f.db, f.root);
      const row = () => requestRows(f.db).find((request) => request.requestId === input.id)!;
      assert.equal(row().state, "failed");
      if (newer) addAnswer(f.db, input.id, "the owner's answer");
      const before = row();
      assert.equal(before.state, newer ? "running" : "failed");
      assert.equal(pendingFollowUp(f.db, f.root, input.key)?.kind, "curate");
      answerDriver(f.db, f.authority, input, unexpected);
      assert.deepEqual(row(), before);
      assert.equal(pendingFollowUp(f.db, f.root, input.key), undefined);
    }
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
