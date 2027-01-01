// The rules retries-01 to retries-12 of docs/rules-catalogue.md: how often work and merges are tried again, and what a
// review allows.
import { forSeeds, piRuns, printed, project } from "./project.ts";
import { failures, type FileChange, fixer, records, reviewer, station, worktree } from "./retries-01-12-fixtures.ts";
import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  addInput, addReviewedTask, addTask, blockOrder, blockRejected, claimTask, copyRecords, dropRecords, finishAttempt, holdOrder, latestReview, mergeRefusal,
  openDb, orderById, orderHistory, recordMergeFailure, recordResult, releaseOrder, reopenDelegated, retireTask, setNotStarted, settleLost,
  settleRejected, settleStopped,
} from "../../src/db.ts";
import { changeId } from "../../src/review.ts";
import { eventPrompt } from "../../src/prompt.ts";
import foremanTools from "../../src/foreman.ts";
import { referencesOf } from "../brief-layout.ts";

type Records = ReturnType<typeof records>;

const at = () => new Date().toISOString();
const pick = <T>(random: (n: number) => number, from: readonly T[]): T => from[random(from.length)]!;
const refusal = (asked: ReturnType<Records["ask"]>) => ("refused" in asked ? asked.refused : assert.fail(JSON.stringify(asked)));
const added = (asked: ReturnType<Records["ask"]>) => {
  assert.ok("n" in asked && asked.added, JSON.stringify(asked));
  return asked.n;
};
/** The request was met before, by task `n`. */
const isTask = (asked: ReturnType<Records["ask"]>, n: number) => {
  assert.ok("n" in asked, JSON.stringify(asked));
  assert.deepEqual([asked.n, asked.added], [n, false]);
};

test("retries: a qualifying reply replaces waiting and failed tasks atomically", async (t) => {
  const { db, orderId, eventId, all, paths } = station(t);
  const task = { role: "implementer", brief: "replacement", checks: [] };
  addTask(db, orderId, task);
  addTask(db, orderId, task);
  db.prepare("UPDATE tasks SET state = 'failed' WHERE order_id = ? AND n = 2").run(orderId);
  db.prepare("INSERT INTO queued_starts (order_id, n, event_id, queued_at) VALUES (?, 1, ?, ?)")
    .run(orderId, eventId, at());
  const reply = addInput(db, orderId, "continue", "say");
  const options = { reviewRole: reviewer, verifyRole: fixer, eventId: reply, replaces: [1, 2] };
  const snapshot = () => ["tasks", "queued_starts", "holds", "events", "task_replacements"].map((table) => all(`SELECT * FROM ${table}`));
  const before = snapshot();
  assert.throws(() => addReviewedTask(db, orderId, task, { ...options, replaces: [1, 99] }), /no task 99/);
  assert.deepEqual(snapshot(), before);
  assert.throws(() => addReviewedTask(db, orderId, task, { ...options, eventId }), /qualifying reply/);
  assert.deepEqual(snapshot(), before);
  const tools = new Map<string, (id: string, params: object) => Promise<{ content: { text: string }[] }>>();
  process.env.CHURN_FOREMAN = JSON.stringify({ state: paths.root, order: orderId, slug: "a", event: reply,
    wakePid: process.pid, roles: { implementer: { minutes: 1, checks: [] } }, review: reviewer,
    reviewRoles: [reviewer], verify: fixer, attempts: 2, workers: 1, merge: false });
  t.after(() => delete process.env.CHURN_FOREMAN);
  foremanTools({ registerTool: ({ name, execute }: any) => void tools.set(name, execute), on: () => {} });
  const result = await tools.get("add_task")!("call", { role: "implementer", brief: "replacement", replaces: [1, 2] });
  assert.match(result.content[0]!.text, /added task 3/);
  const reopened = openDb(paths.db);
  try {
    assert.deepEqual(addReviewedTask(reopened, orderId, task, { ...options, replaces: [2, 1] }),
      { n: 3, role: "implementer", added: false });
  } finally {
    reopened.close();
  }
  const after = snapshot();
  const replay = await tools.get("add_task")!("call", { role: "implementer", brief: "again", replaces: [2, 1] });
  assert.match(replay.content[0]!.text, /task 3 for the implementer.*none was added/);
  assert.deepEqual(snapshot(), after);
  assert.throws(() => addReviewedTask(db, orderId, task, { ...options, replaces: [1] }), /already retired/);
  const anotherReply = addInput(db, orderId, "again", "say");
  assert.throws(() => addReviewedTask(db, orderId, task, { ...options, eventId: anotherReply }), /already retired/);
  assert.deepEqual(all("SELECT n, retired_by, retired_reason FROM tasks WHERE retired_at IS NOT NULL ORDER BY n")
    .map((row) => [row.n, row.retired_by, row.retired_reason]),
    [[1, "foreman", "Replaced by task 3."], [2, "foreman", "Replaced by task 3."]]);
  assert.equal(all("SELECT * FROM queued_starts").length, 0);
  db.prepare("UPDATE tasks SET state = 'passed' WHERE order_id = ? AND n = 3").run(orderId);
  assert.ok("n" in addReviewedTask(db, orderId, { role: reviewer, brief: "review", checks: [] },
    { reviewRole: reviewer, verifyRole: fixer, eventId: reply }));
});

test("retries: a moved order retains its replacement replay", (t) => {
  const { db, orderId } = station(t);
  const destination = openDb(":memory:");
  t.after(() => destination.close());
  const task = { role: "implementer", brief: "replacement", checks: [] };
  addTask(db, orderId, task);
  addTask(db, orderId, task);
  const reply = addInput(db, orderId, "continue", "say");
  const options = { reviewRole: reviewer, verifyRole: fixer, eventId: reply, replaces: [1, 2] };
  assert.deepEqual(addReviewedTask(db, orderId, task, options), { n: 3, role: "implementer", added: true });
  blockOrder(db, orderId, "move");

  copyRecords(db, destination, [orderId], (path) => path);
  dropRecords(db, [orderId]);
  assert.equal(db.prepare("SELECT count(*) AS n FROM task_replacements").get()!.n, 0);
  const before = destination.prepare("SELECT * FROM tasks WHERE order_id = ? ORDER BY n").all(orderId);
  assert.deepEqual(addReviewedTask(destination, orderId, task, { ...options, replaces: [2, 1] }),
    { n: 3, role: "implementer", added: false });
  assert.deepEqual(destination.prepare("SELECT * FROM tasks WHERE order_id = ? ORDER BY n").all(orderId), before);
});

test("retries: replacement refusals leave tasks, queues, resumes and inputs untouched", async (t) => {
  const { db, orderId, eventId, all, paths, order } = station(t);
  const task = (role: string) => addTask(db, orderId, { role, brief: "b", checks: [] });
  task("implementer");
  task("other-reviewer");
  task("implementer");
  task("implementer");
  db.prepare("UPDATE tasks SET state = 'running' WHERE order_id = ? AND n = 3").run(orderId);
  db.prepare("UPDATE tasks SET state = 'passed' WHERE order_id = ? AND n = 4").run(orderId);
  db.prepare("INSERT INTO queued_starts (order_id, n, event_id, queued_at) VALUES (?, 1, ?, ?)")
    .run(orderId, eventId, at());
  db.prepare("INSERT INTO holds (order_id, held_by, at, released_at, resume) VALUES (?, 'owner', ?, ?, ?)")
    .run(orderId, at(), at(), JSON.stringify([{ n: 1, attemptId: "old", eventId, note: null }]));
  const reply = addInput(db, orderId, "continue", "say");
  const other = order("other");
  const otherReply = addInput(db, other.orderId, "continue", "say");
  const snapshot = () => ["tasks", "queued_starts", "holds", "events", "task_replacements"].map((table) => all(`SELECT * FROM ${table}`));
  const call = async (event: string, replaces: number[]) => {
    const tools = new Map<string, (id: string, params: object) => Promise<{ content: { text: string }[] }>>();
    process.env.CHURN_FOREMAN = JSON.stringify({ state: paths.root, order: orderId, slug: "a", event,
      wakePid: process.pid, roles: { implementer: { minutes: 1, checks: [] } }, review: reviewer,
      reviewRoles: [reviewer, "other-reviewer"], verify: fixer, attempts: 2, workers: 1, merge: false });
    foremanTools({ registerTool: ({ name, execute }: any) => void tools.set(name, execute), on: () => {} });
    return tools.get("add_task")!("call", { role: "implementer", brief: "replacement", replaces });
  };
  t.after(() => delete process.env.CHURN_FOREMAN);
  for (const [event, targets, message] of [
    [eventId, [1], /qualifying reply/], [otherReply, [1], /qualifying reply/],
    [reply, [1, 99], /no task 99/], [reply, [1, 2], /is a review/],
    [reply, [1, 3], /is running/], [reply, [1, 4], /is passed/],
    [reply, [1, 1], /distinct positive/], [reply, [], /distinct positive/],
  ] as const) {
    const before = snapshot();
    await assert.rejects(call(event, [...targets]), message);
    assert.deepEqual(snapshot(), before);
  }
  await call(reply, [1]);
  assert.equal(all("SELECT * FROM queued_starts").length, 0);
  assert.equal(all("SELECT resume FROM holds WHERE order_id = ?", orderId)[0]!.resume, "[]");
});

test("retries: an unreviewed foreman protects routed review roles when replacing", async (t) => {
  const { db, orderId, all, paths } = station(t);
  addTask(db, orderId, { role: "implementer", brief: "b", checks: [] });
  addTask(db, orderId, { role: "other-reviewer", brief: "b", checks: [] });
  const reply = addInput(db, orderId, "continue", "say");
  const tools = new Map<string, (id: string, params: object) => Promise<{ content: { text: string }[] }>>();
  process.env.CHURN_FOREMAN = JSON.stringify({ state: paths.root, order: orderId, slug: "a", event: reply,
    wakePid: process.pid, roles: { implementer: { minutes: 1, checks: [] } },
    reviewRoles: ["other-reviewer"], attempts: 2, workers: 1, merge: false });
  t.after(() => delete process.env.CHURN_FOREMAN);
  foremanTools({ registerTool: ({ name, execute }: any) => void tools.set(name, execute), on: () => {} });
  const snapshot = () => ["tasks", "queued_starts", "holds", "events", "task_replacements"].map((table) => all(`SELECT * FROM ${table}`));
  const before = snapshot();
  await assert.rejects(tools.get("add_task")!("call", { role: "implementer", brief: "b", replaces: [1, 2] }), /is a review/);
  assert.deepEqual(snapshot(), before);
  const result = await tools.get("add_task")!("call", { role: "implementer", brief: "b", replaces: [1] });
  assert.match(result.content[0]!.text, /added task 3/);
  assert.equal(all("SELECT retired_by FROM tasks WHERE order_id = ? AND n = 1", orderId)[0]!.retired_by, "foreman");
});

test("retries: a one-order feature replaces its failed tester-fixer only after review", (t) => {
  const { db, orderId, eventId, run, review, ask, all } = records(t, "whole");
  run("implementer");
  addTask(db, orderId, { role: fixer, brief: "early", checks: [] });
  db.prepare("UPDATE tasks SET state = 'failed' WHERE order_id = ? AND n = 2").run(orderId);
  let reply = addInput(db, orderId, "continue", "say");
  const options = () => ({ reviewRole: reviewer, verifyRole: fixer, eventId: reply, replaces: [2] });
  const task = { role: fixer, brief: "replacement", checks: [] };
  assert.match(refusal(addReviewedTask(db, orderId, task, options())), /works after the review/);
  review("approve");
  const failed = all("SELECT n FROM tasks WHERE order_id = ? AND role = ?", orderId, fixer)[0]!.n as number;
  isTask(ask(fixer, eventId), failed);
  const claim = (eventId: string) => claimTask(db, { orderId, n: failed, eventId, attempts: 2, workers: 100,
    starterPid: process.pid, minutes: { [fixer]: 1 }, lastRunDir: () => 0, runDir: () => "unused" });
  for (let i = 0; i < 2; i++) {
    const attempt = claim(addInput(db, orderId, "retry"));
    assert.ok("attemptId" in attempt);
    settleLost(db, attempt.attemptId);
  }
  const capEvent = addInput(db, orderId, "unmarked");
  assert.deepEqual(claim(capEvent), { refused: `task ${failed} has no attempts left` });
  reply = addInput(db, orderId, "continue", "say");
  const replacement = addReviewedTask(db, orderId, task, { ...options(), replaces: [failed] });
  assert.ok("n" in replacement && replacement.added);
  assert.match(mergeRefusal(db, orderId, "owner", true)!, /waiting/);
  db.prepare("UPDATE tasks SET state = 'failed' WHERE order_id = ? AND n = ?").run(orderId, replacement.n);
  assert.match(mergeRefusal(db, orderId, "owner", true)!, /failed/);
  db.prepare("UPDATE tasks SET state = 'passed' WHERE order_id = ? AND n = ?").run(orderId, replacement.n);
  assert.match(mergeRefusal(db, orderId, "owner", true)!, /tester-fixer has not passed/);
  db.prepare("UPDATE tasks SET state = 'failed' WHERE order_id = ? AND n = ?").run(orderId, replacement.n);
  const passing = claimTask(db, { orderId, n: replacement.n, eventId: reply, attempts: 2, workers: 100,
    starterPid: process.pid, minutes: { [fixer]: 1 }, lastRunDir: () => 0, runDir: () => "unused" });
  assert.ok("attemptId" in passing);
  recordResult(db, passing.attemptId, { result: "reported", outcome: "done", changedLines: 1, endedAt: at() });
  finishAttempt(db, passing.attemptId, true);
  assert.equal(mergeRefusal(db, orderId, "owner", true), undefined);
});

test("retries: a landing order cannot replace its protected tester-fixer", async (t) => {
  const { db, orderId, all, paths } = station(t, "landing");
  addTask(db, orderId, { role: fixer, brief: "land", checks: [] });
  const reply = addInput(db, orderId, "continue", "say");
  const before = ["tasks", "queued_starts", "holds", "events", "task_replacements"].map((table) => all(`SELECT * FROM ${table}`));
  const tools = new Map<string, (id: string, params: object) => Promise<unknown>>();
  process.env.CHURN_FOREMAN = JSON.stringify({ state: paths.root, order: orderId, slug: "a", event: reply,
    wakePid: process.pid, roles: { [fixer]: { minutes: 1, checks: [] } }, review: reviewer,
    reviewRoles: [reviewer], verify: fixer, attempts: 2, workers: 1, merge: false });
  t.after(() => delete process.env.CHURN_FOREMAN);
  foremanTools({ registerTool: ({ name, execute }: any) => void tools.set(name, execute), on: () => {} });
  await assert.rejects(tools.get("add_task")!("call", { role: fixer, brief: "replacement", replaces: [1] }), /lands a feature/);
  assert.deepEqual(["tasks", "queued_starts", "holds", "events", "task_replacements"].map((table) => all(`SELECT * FROM ${table}`)), before);
});

test("retries: a standalone check repair replaces every failed verifier", (t) => {
  const { db, orderId, mergeFails, ask } = records(t);
  mergeFails(failures.check);
  const task = { role: fixer, brief: "repair", checks: [] };
  addTask(db, orderId, task);
  addTask(db, orderId, task);
  db.prepare("UPDATE tasks SET state = 'failed' WHERE order_id = ?").run(orderId);
  const reply = addInput(db, orderId, "continue", "say");
  const options = { reviewRole: reviewer, verifyRole: fixer, eventId: reply, replaces: [1] };
  isTask(ask(fixer, reply), 1);
  assert.match(refusal(addReviewedTask(db, orderId, task, options)), /every unfinished/);
  db.prepare("UPDATE tasks SET state = 'waiting' WHERE order_id = ? AND n = 2").run(orderId);
  assert.match(refusal(addReviewedTask(db, orderId, task, { ...options, replaces: [1, 2] })), /every unfinished/);
  db.prepare("UPDATE tasks SET state = 'failed' WHERE order_id = ? AND n = 2").run(orderId);
  mergeFails(failures.conflict);
  assert.match(refusal(addReviewedTask(db, orderId, task, { ...options, replaces: [1, 2] })), /newest merge failed/);
  mergeFails(failures.check);
  blockOrder(db, orderId, "owner", { action: { kind: "merge", protectedPaths: [] } });
  const sendBack = addInput(db, orderId, "revise", "say");
  assert.match(refusal(addReviewedTask(db, orderId, task, { ...options, eventId: sendBack, replaces: [1, 2] })), /newest merge failed/);
  const delegated = addInput(db, orderId, "revise", { delegated: "grant" });
  db.prepare("UPDATE events SET payload = json_set(payload, '$.revisesAfter', 2) WHERE event_id = ?").run(delegated);
  assert.match(refusal(addReviewedTask(db, orderId, task, { ...options, eventId: delegated, replaces: [1, 2] })), /newest merge failed/);
  assert.equal(added(addReviewedTask(db, orderId, task, { ...options, replaces: [1, 2] })), 3);
});

test("retries: an unreviewed foreman replays a replacement after reopening", async (t) => {
  const { db, orderId, paths, all, eventId } = station(t);
  const task = { role: "implementer", brief: "b", checks: [] };
  addTask(db, orderId, task);
  addTask(db, orderId, task);
  db.prepare("INSERT INTO queued_starts (order_id, n, event_id, queued_at) VALUES (?, 1, ?, ?)")
    .run(orderId, eventId, at());
  db.prepare("INSERT INTO holds (order_id, held_by, at, released_at, resume) VALUES (?, 'owner', ?, ?, ?)")
    .run(orderId, at(), at(), JSON.stringify([{ n: 1, attemptId: "old", eventId, note: null }]));
  const reply = addInput(db, orderId, "continue", "say");
  process.env.CHURN_FOREMAN = JSON.stringify({ state: paths.root, order: orderId, slug: "a", event: reply,
    wakePid: process.pid, roles: { implementer: { minutes: 1, checks: [] } }, attempts: 2, workers: 1, merge: false });
  t.after(() => delete process.env.CHURN_FOREMAN);
  const tools = new Map<string, (id: string, params: object) => Promise<{ content: { text: string }[] }>>();
  foremanTools({ registerTool: ({ name, execute }: any) => void tools.set(name, execute), on: () => {} });
  const call = (replaces: number[]) => tools.get("add_task")!("call", { ...task, replaces });
  assert.match((await call([1, 2])).content[0]!.text, /added task 3/);
  const snapshot = () => ["tasks", "queued_starts", "holds", "events", "task_replacements"].map((table) => all(`SELECT * FROM ${table}`));
  const before = snapshot();
  assert.match((await call([2, 1])).content[0]!.text, /task 3 for the implementer.*none was added/);
  assert.deepEqual(snapshot(), before);
});

test("retries-01: a task gets its charged attempts, however many uncharged ones lie between them", (t) => {
  const { db, order, start, started } = project(t);
  const report = (id: string, result: string, outcome?: string) => {
    recordResult(db, id, { result, outcome, changedLines: 1, endedAt: at() });
    finishAttempt(db, id, false);
  };
  const charged: ((id: string) => unknown)[] = [
    (id) => report(id, "reported", "failed"),
    (id) => report(id, "no_report"),
    (id) => report(id, "over_minutes"),
    (id) => report(id, "over_diff", "done"),
    (id) => assert.equal(settleLost(db, id), true),
  ];
  const uncharged: ((id: string, orderId: string) => unknown)[] = [
    (id) => assert.equal(setNotStarted(db, id, "no terminal"), true),
    (id, orderId) => {
      holdOrder(db, orderId, "owner");
      assert.equal(settleStopped(db, id), true);
      releaseOrder(db, orderId);
    },
    ...(["no_report", "over_minutes", "lost"] as const).map((result) => (id: string) =>
      assert.ok(settleRejected(db, id, { result, endedAt: at(), rejection: { window: "session", resetsAt: at() } }))),
  ];
  let free = 0;
  forSeeds(40, (random, seed) => {
    const { orderId } = order(`s${seed}`);
    addTask(db, orderId, { role: "implementer", brief: "b", checks: [] });
    const attempts = 1 + random(3);
    // An unmarked input gives no attempt back.
    const next = () => addInput(db, orderId, "Go on.");
    for (let used = 0; used < attempts; ) {
      const id = started(orderId, next(), { attempts, fromQueue: true });
      if (random(2)) {
        pick(random, charged)(id);
        used++;
      } else {
        pick(random, uncharged)(id, orderId);
        free++;
      }
    }
    for (const fromQueue of [true, false]) {
      assert.deepEqual(start(orderId, next(), { attempts, fromQueue }), { refused: "task 1 has no attempts left" });
    }
  });
  assert.ok(free > 20, `${free} uncharged`);
});

test("retries-01: qualifying replies renew the same task's budget at the recorded attempt boundary", (t) => {
  const { db, order, start, started, settleAll } = project(t);
  for (const kind of ["say", "delegated", "send-back"] as const) {
    const { orderId, eventId } = order(kind);
    addTask(db, orderId, { role: "implementer", brief: "b", checks: [] });
    const first = started(orderId, eventId, { attempts: 1 });
    settleLost(db, first);
    const old = addInput(db, orderId, "unmarked");
    assert.deepEqual(start(orderId, old, { attempts: 1 }), { refused: "task 1 has no attempts left" });
    settleAll(orderId);
    let reply: string;
    if (kind === "delegated") {
      blockOrder(db, orderId, "stuck");
      reply = reopenDelegated(db, orderId, "continue", "grant")!;
    } else {
      if (kind === "send-back") blockOrder(db, orderId, "owner merge", { action: { kind: "merge", protectedPaths: [] } });
      reply = addInput(db, orderId, "continue", "say");
    }
    assert.equal(orderHistory(db, orderId).tasks[0]!.used, 0);
    const second = started(orderId, reply, { attempts: 1, fromQueue: true });
    db.prepare("UPDATE attempts SET started_at = '2026-01-01T00:00:00.000Z' WHERE attempt_id IN (?, ?)").run(first, second);
    db.prepare("UPDATE events SET created_at = '2026-01-01T00:00:00.000Z' WHERE event_id = ?").run(reply);
    settleLost(db, second);
    assert.equal(orderHistory(db, orderId).tasks[0]!.used, 1);
    for (const fromQueue of [false, true]) {
      assert.deepEqual(start(orderId, addInput(db, orderId, "unmarked"), { attempts: 1, fromQueue }),
        { refused: "task 1 has no attempts left" });
    }
  }
});

test("retries-01: unrelated and nonqualifying input does not renew a task's budget", (t) => {
  const { db, order, start, started, settleAll } = project(t);
  const { orderId, eventId } = order("budget");
  const other = order("other");
  addTask(db, orderId, { role: "implementer", brief: "b", checks: [] });
  settleLost(db, started(orderId, eventId, { attempts: 1 }));
  addInput(db, other.orderId, "continue", "say");
  const gate = addInput(db, orderId, "gate");
  db.prepare("UPDATE events SET payload = json_set(payload, '$.say', 1, '$.answer', 'revise') WHERE event_id = ?").run(gate);
  const retirement = addInput(db, orderId, "Task retired.");
  for (const event of [gate, retirement]) {
    assert.deepEqual(start(orderId, event, { attempts: 1 }), { refused: "task 1 has no attempts left" });
  }
  settleAll(orderId);
  const pending = addInput(db, orderId, "pending");
  blockOrder(db, orderId, "stuck");
  assert.equal(reopenDelegated(db, orderId, "continue", "grant"), null);
  assert.equal(orderHistory(db, orderId).tasks[0]!.used, 1);
  assert.deepEqual(start(orderId, pending, { attempts: 1, fromQueue: true }), { refused: "task 1 has no attempts left" });
});

test("retries-01: the foreman's attempts left agrees with immediate and queued claims", (t) => {
  const { db, order, start, started, settleAll } = project(t);
  for (const fromQueue of [false, true]) {
    const { orderId, eventId } = order(`prompt-${fromQueue}`);
    addTask(db, orderId, { role: "implementer", brief: "b", checks: [] });
    settleLost(db, started(orderId, eventId, { attempts: 1 }));
    const queuedEvent = addInput(db, orderId, "queued before reply");
    settleAll(orderId);
    const reply = addInput(db, orderId, "continue", "say");
    settleAll(orderId);
    const prompt = () => eventPrompt(orderHistory(db, orderId),
      { eventId: reply, kind: "input", payload: { text: "continue" } }, { roles: ["implementer"], attempts: 1 });
    assert.match(prompt(), /Task 1: implementer, failed, attempts left: 1/);
    // A queued claim can still carry the event from before the reply.
    const attempt = started(orderId, fromQueue ? queuedEvent : reply, { attempts: 1, fromQueue });
    settleLost(db, attempt);
    assert.match(prompt(), /Task 1: implementer, failed, attempts left: 0/);
    assert.deepEqual(start(orderId, addInput(db, orderId, "cap"), { attempts: 1, fromQueue }), { refused: "task 1 has no attempts left" });
  }
});

test("retries-01: legacy replies count ambiguous equal-time attempts", (t) => {
  const { db, order, started, settleAll } = project(t);
  const { orderId, eventId } = order("legacy-budget");
  addTask(db, orderId, { role: "implementer", brief: "b", checks: [] });
  const attempt = started(orderId, eventId);
  settleLost(db, attempt);
  settleAll(orderId);
  const reply = addInput(db, orderId, "continue", "say");
  const later = addInput(db, orderId, "later");
  db.prepare("UPDATE events SET payload = json_remove(payload, '$.budgetAfter'), created_at = ? WHERE event_id = ?")
    .run("2026-01-01T00:00:00.000Z", reply);
  const set = db.prepare("UPDATE attempts SET started_at = ?, event_id = ? WHERE attempt_id = ?");
  for (const [time, cause, used] of [
    ["2025-12-31T23:59:59.999Z", eventId, 0],
    ["2026-01-01T00:00:00.001Z", eventId, 1],
    ["2026-01-01T00:00:00.000Z", eventId, 1],
    ["2026-01-01T00:00:00.000Z", reply, 1],
    ["2026-01-01T00:00:00.000Z", later, 1],
    ["2026-01-01T00:00:00.000Z", null, 1],
  ] as const) {
    set.run(time, cause, attempt);
    assert.equal(orderHistory(db, orderId).tasks[0]!.used, used, `${time} ${cause}`);
  }
});

test("retries-01: a queued start takes the limit from `limits.attempts` of the factory", async (t) => {
  const { db, orderId, eventId, all, start, settleAll, wake } = station(t);
  addTask(db, orderId, { role: "implementer", brief: "b", checks: [] });
  const running = () => all("SELECT attempt_id FROM attempts WHERE result = 'running'").map((row) => row.attempt_id as string);
  /** Queues the task, as if any number of attempts were allowed, and wakes the order. */
  const queued = async (event: string) => {
    holdOrder(db, orderId, "owner");
    assert.deepEqual(start(orderId, event, { attempts: 99 }), { queued: true });
    releaseOrder(db, orderId);
    settleAll(orderId);
    await wake();
  };
  let event = eventId;
  // The factory allows two charged ones, and the first of these is not charged.
  for (const isCharged of [false, true, true]) {
    await queued(event);
    const [id, ...more] = running();
    assert.ok(id && !more.length, printed.join("\n"));
    if (isCharged) settleLost(db, id);
    else setNotStarted(db, id, "no terminal");
    event = addInput(db, orderId, "Go on.");
  }
  await queued(event);
  assert.deepEqual(running(), []);
  const { state, reason } = orderById(db, orderId);
  assert.deepEqual([state, reason], ["blocked", "task 1 has no attempts left"]);
});

test("retries-02: failed merges are taken up to the cap, which only the owner's input gives again", (t) => {
  const { db, order, all, settleAll } = project(t);
  let refused = 0;
  let resets = 0;
  forSeeds(60, (random, seed) => {
    const { orderId } = order(`s${seed}`);
    const cap = 1 + random(3);
    const failed = () => all("SELECT 1 FROM events WHERE order_id = ? AND kind = 'merge_failed'", orderId).length;
    let used = 0;
    for (let i = 0; i < 14; i++) {
      const what = random(6);
      if (what === 0) {
        addInput(db, orderId, "Go on.");
        if (used >= cap) resets++;
        used = 0;
      } else if (what === 1) {
        // The word of a grant is not the owner's.
        settleAll(orderId);
        blockOrder(db, orderId, "stuck");
        assert.ok(reopenDelegated(db, orderId, "Go on.", "grant"));
      } else {
        blockOrder(db, orderId, "stuck");
        const before = failed();
        const taken = recordMergeFailure(db, orderId, pick(random, Object.values(failures)), cap);
        assert.equal(taken, used < cap);
        assert.equal(failed(), before + Number(taken));
        assert.equal(orderById(db, orderId).state, taken ? "open" : "blocked");
        if (taken) used++;
        else refused++;
      }
    }
  });
  assert.ok(refused > 20 && resets > 10, `${refused} refused, ${resets} resets`);
});

const findings = "a.ts:1 says `mine`, not \"theirs\".\n\n```ts\nconst x = $HOME;\n```\n\n## b.ts\n  - $& and $1\tstay  as they are\n    * so does `~~~~`";

/** The file that a brief links for the one review of a one-order feature. */
const wholeReport = (brief: string) =>
  referencesOf(brief).find(({ path }) => path.endsWith("whole-review.md"))!.content.toString();

test("retries-03: every third rejection since the owner's last input blocks with its findings, and no other review does", (t) => {
  const { db, orderId, run, review, delegated } = records(t);
  let blocks = 0;
  forSeeds(12, (random, seed) => {
    addInput(db, orderId, "Go on.");
    let rejections = 0;
    for (let i = 0; i < 12; i++) {
      const what = random(8);
      const summary = `${findings} ${seed}.${i}`;
      if (what === 0) {
        addInput(db, orderId, "Go on.");
        rejections = 0;
      } else if (what === 1) {
        delegated();
      } else if (what === 2) {
        assert.equal(blockRejected(db, orderId, review("approve", summary)), undefined);
      } else if (what === 3) {
        // One that did not complete is no rejection.
        const ended = run(reviewer, { outcome: "changes_requested", passed: false });
        assert.equal(blockRejected(db, orderId, ended), undefined);
        db.prepare("UPDATE tasks SET state = 'passed'").run();
      } else {
        const reason = blockRejected(db, orderId, review("changes_requested", summary));
        const order = orderById(db, orderId);
        if (++rejections < 3) {
          assert.deepEqual([reason, order.state], [undefined, "open"]);
          continue;
        }
        assert.ok(reason?.endsWith(`\n\n${summary}`), reason);
        assert.deepEqual([order.state, order.reason], ["blocked", reason]);
        blocks++;
        addInput(db, orderId, "Go on.");
        rejections = 0;
      }
    }
  });
  assert.ok(blocks > 5, `${blocks} blocks`);
});

test("retries-03: the wake after the third rejection blocks the order and asks no model", async (t) => {
  const { db, orderId, review, settleAll, unsettled, wake } = station(t);
  for (const n of [1, 2]) review("changes_requested", `${n}`);
  settleAll(orderId);
  review("changes_requested", findings);
  await wake();
  const { state, reason } = orderById(db, orderId);
  assert.equal(state, "blocked");
  assert.ok(reason!.endsWith(`\n\n${findings}`), reason!);
  assert.deepEqual([unsettled(orderId), piRuns.length], [[], 0]);
});

test("retries-04: the first review of a one-order feature whose findings do not fit one task blocks it at once", async (t) => {
  const { db, orderId, worker, wake, unsettled } = station(t, "whole");
  await worker("implementer", "OUTCOME: done");
  await worker(reviewer, `${findings}\nOUTCOME: too_large`);
  assert.equal(latestReview(db, orderId)!.outcome, "too_large");
  assert.equal(orderById(db, orderId).state, "open");

  await wake();
  const { state, reason } = orderById(db, orderId);
  assert.equal(state, "blocked");
  assert.match(reason!, /^the review says that its findings do not fit one task\./);
  // The reviewer's words are followed by the lines of its finding records.
  assert.ok(reason!.includes(findings), reason!);
  assert.deepEqual([unsettled(orderId), piRuns.length], [[], 0]);
});

test("retries-04: a review of a one-order feature whose findings fit one task does not block it", (t) => {
  const { db, orderId, review } = records(t, "whole");
  assert.equal(blockRejected(db, orderId, review("changes_requested")), undefined);
  assert.equal(orderById(db, orderId).state, "open");
});

for (const outcome of ["approve", "changes_requested"]) {
  test(`retries-05: a review that reports ${outcome} of a one-order feature goes to one tester-fixer, and to no review`, (t) => {
    const { db, orderId, eventId, run, review, ask, mergeFails } = records(t, "whole");
    const merge = () => mergeRefusal(db, orderId, "owner", true);
    assert.match(refusal(ask(fixer, eventId)), /works after the review/);
    const done = run("implementer");
    assert.equal(merge(), "the change has no review");
    added(ask(reviewer, done));
    const reviewed = review(outcome);
    assert.equal(merge(), "the tester-fixer has not passed since the review");

    assert.match(refusal(ask(reviewer, reviewed)), /gets one review/);
    assert.match(refusal(ask("implementer", reviewed)), /only the tester-fixer works/);
    const n = added(ask(fixer, reviewed));
    isTask(ask(fixer, reviewed), n);
    const fixed = run(fixer);
    assert.equal(merge(), undefined);
    assert.match(refusal(ask(fixer, fixed)), /needs a failed merge or the owner's word/);
    assert.match(refusal(ask(reviewer, fixed)), /gets one review/);

    const failed = mergeFails(failures.check);
    assert.match(refusal(ask(reviewer, failed)), /gets one review/);
    added(ask(fixer, failed));
    run(fixer);
    // The owner may ask for another reading.
    added(ask(reviewer, addInput(db, orderId, "Review it again.")));
  });

  test(`retries-05: the tester-fixer of a one-order feature gets the report of a review that says ${outcome}`, async (t) => {
    const { worker } = station(t, "whole");
    await worker("implementer", "OUTCOME: done");
    await worker(reviewer, `${findings}\nOUTCOME: ${outcome}`);
    const { brief } = await worker(fixer, "OUTCOME: failed");
    assert.ok(wholeReport(brief).startsWith(`${findings}\n`), brief);
    assert.match(brief, outcome === "approve" ? /The reviewer approved the change\./ : /The reviewer found faults\./);
  });
}

test("retries-05: a one-order feature sent back at the merge stop gets one tester-fixer task and no review", (t) => {
  const { db, orderId, run, review, ask } = records(t, "whole");
  run("implementer");
  review("approve");
  run(fixer);
  assert.equal(mergeRefusal(db, orderId, "owner", true), undefined);
  blockOrder(db, orderId, "only the owner merges it", { action: { kind: "merge", protectedPaths: [] } });
  const back = addInput(db, orderId, "Rename it.");
  assert.match(mergeRefusal(db, orderId, "owner", true)!, /no task has revised it/);
  assert.match(refusal(ask(reviewer, back)), /gets one review/);
  assert.match(refusal(ask("implementer", back)), /only the tester-fixer works/);
  const n = added(ask(fixer, back));
  isTask(ask(fixer, back), n);

  const fixed = run(fixer);
  assert.equal(mergeRefusal(db, orderId, "owner", true), undefined);
  for (const role of [fixer, reviewer]) refusal(ask(role, fixed));
});

const verdicts: [kind: "standalone" | "whole", outcome: string, completes: boolean][] = [
  ["standalone", "approve", true],
  ["standalone", "changes_requested", true],
  ["standalone", "too_large", false],
  ["whole", "approve", true],
  ["whole", "changes_requested", true],
  ["whole", "too_large", true],
  ["standalone", "needs_input", false],
  ["standalone", "failed", false],
  ["standalone", "done", false],
];
for (const [kind, outcome, completes] of verdicts) {
  test(`retries-06: a review of a ${kind} order that reports ${outcome} ${completes ? "completes" : "does not complete"}`, async (t) => {
    const { db, orderId, all, worker } = station(t, kind);
    await worker("implementer", "OUTCOME: done");
    const head = worktree.head;
    const { id } = await worker(reviewer, `Read.\nOUTCOME: ${outcome}`);
    assert.deepEqual(
      latestReview(db, orderId),
      completes ? { attemptId: id, outcome, change: changeId(worktree.path, "main") } : undefined,
    );
    assert.equal(all("SELECT state FROM tasks WHERE role = ?", reviewer)[0]!.state, completes ? "passed" : "failed");
    // It commits nothing itself.
    assert.equal(worktree.head, head);
  });
}

test("retries-06: a review that ends without a report does not complete", async (t) => {
  const { db, orderId, worker } = station(t);
  await worker("implementer", "OUTCOME: done");
  await worker(reviewer, undefined);
  assert.equal(latestReview(db, orderId), undefined);
});

const disturbances: [what: string, disturb: () => void, why: RegExp][] = [
  ["a tracked file changed", () => worktree.modified.push("a.txt"), /the worktree has uncommitted changes/],
  ["a file was added", () => worktree.untracked.push("new.txt"), /the worktree has uncommitted changes/],
  ["a commit was made", () => (worktree.head = "e".repeat(40)), /HEAD moved during the review/],
];
for (const [what, disturb, why] of disturbances) {
  for (const outcome of ["approve", "changes_requested"]) {
    test(`retries-06: a review that reports ${outcome} does not complete if ${what} meanwhile`, async (t) => {
      const { db, orderId, all, worker } = station(t);
      await worker("implementer", "OUTCOME: done");
      const { id, code } = await worker(reviewer, `Read.\nOUTCOME: ${outcome}`, { during: disturb });
      assert.equal(latestReview(db, orderId), undefined);
      assert.equal(code, 1);
      assert.equal(all("SELECT state FROM tasks WHERE role = ?", reviewer)[0]!.state, "failed");
      const { payload } = all("SELECT payload FROM events WHERE event_id = ?", `ended:${id}`)[0]!;
      assert.match(JSON.parse(payload as string).error, why);
    });
  }
}

/** A change of one to three files, of which one may be binary. */
function someChange(random: (n: number) => number): FileChange[] {
  const line = () => pick(random, ["x", "  x", "-- x", "++ y", "", "@@ z", "diff --git a/b b/b", "é"]);
  const lines = (least: number) => Array.from({ length: least + random(3) }, line);
  return Array.from({ length: 1 + random(3) }, (_, i) => ({
    path: `f${i}.txt`,
    mode: "100644",
    blobs: [`a${random(1000)}`, `b${random(1000)}`],
    binary: i > 0 && random(4) === 0,
    hunks: Array.from({ length: 1 + random(2) }, (_, h) => ({ at: 1 + h * 50, neighbor: "n", removed: lines(0), added: lines(2) })),
    unended: random(4) === 0,
  }));
}

/** The same change after main moved: other lines around it, so other positions, and other blobs of its text files. */
const rebased = (random: (n: number) => number, change: FileChange[]): FileChange[] =>
  change.map((file) => (file.binary ? file : {
    ...file,
    blobs: [`c${random(1000)}`, `d${random(1000)}`],
    hunks: file.hunks.map((hunk) => ({ ...hunk, at: hunk.at + 1 + random(40), neighbor: `moved ${random(9)}` })),
  }));

/** Each edits the first file, which is text. */
const edits: Record<string, (file: FileChange) => void> = {
  "whitespace at the end of a line": ({ hunks }) => (hunks[0]!.added[0] += " "),
  "whitespace at the start of a line": ({ hunks }) => (hunks[0]!.added[0] = `\t${hunks[0]!.added[0]}`),
  "a CR": ({ hunks }) => (hunks[0]!.added[0] += "\r"),
  "one more line": ({ hunks }) => hunks[0]!.added.push("x"),
  "one line less": ({ hunks }) => hunks[0]!.added.pop(),
  "one more removed line": ({ hunks }) => hunks[0]!.removed.push("x"),
  "the newline at the end": (file) => (file.unended = !file.unended),
  "the mode": (file) => (file.mode = "100755"),
  "the path": (file) => (file.path = "renamed.txt"),
};

test("retries-07: the identity that is approved stays through a clean rebase, and changes with any edit", () => {
  const id = (change: FileChange[]) => {
    worktree.change = change;
    return changeId("/worktree", "main");
  };
  forSeeds(60, (random) => {
    const change = someChange(random);
    const approved = id(change);
    assert.notEqual(approved, "");
    const moved = rebased(random, change);
    assert.equal(id(moved), approved);
    for (const [what, edit] of Object.entries(edits)) {
      const edited = structuredClone(moved);
      edit(edited[0]!);
      assert.notEqual(id(edited), approved, what);
    }
    assert.notEqual(id([...moved, { ...moved[0]!, path: "more.txt" }]), approved, "one more file");
    const binary: FileChange = { path: "b.bin", mode: "100644", blobs: ["1", "2"], binary: true, hunks: [] };
    assert.notEqual(id([...moved, { ...binary, blobs: ["1", "3"] }]), id([...moved, binary]), "other binary contents");
  });
});

test("retries-08: a review is added exactly when there is a task and every task has passed or is retired", (t) => {
  const { db, order } = project(t);
  let allowed = 0;
  let refused = 0;
  forSeeds(120, (random, seed) => {
    const { orderId, eventId } = order(`s${seed}`);
    const tasks = Array.from({ length: random(4) }, () => pick(random, ["passed", "passed", "passed", "retired", "waiting", "running", "failed"]));
    for (const state of tasks) {
      const n = addTask(db, orderId, { role: "implementer", brief: "b", checks: [] });
      db.prepare("UPDATE tasks SET state = ?, retired_at = ? WHERE order_id = ? AND n = ?")
        .run(state === "retired" ? "failed" : state, state === "retired" ? "now" : null, orderId, n);
    }
    const may = tasks.length > 0 && tasks.every((state) => state === "passed" || state === "retired");
    const asked = addReviewedTask(db, orderId, { role: reviewer, brief: "b", checks: [] }, { reviewRole: reviewer, eventId });
    assert.equal("n" in asked, may, `[${tasks}]: ${JSON.stringify(asked)}`);
    if (may) allowed++;
    else refused++;
  });
  assert.ok(allowed > 20 && refused > 20, `${allowed} allowed, ${refused} refused`);
});

test("retries-08: a failed task holds up the review until the owner retires it", (t) => {
  const { db, orderId, run, ask } = records(t);
  run("implementer", { passed: false });
  const done = run("implementer");
  assert.match(refusal(ask(reviewer, done)), /^task 1 is failed/);
  const { event } = retireTask(db, orderId, 1, { by: "owner", reason: "superseded", reviewRoles: [reviewer] });
  added(ask(reviewer, event!));
});

const again: [what: string, ask: (made: Records) => string, repeats: boolean][] = [
  ["the end of that review", ({ all }) => all("SELECT event_id FROM events ORDER BY rowid DESC LIMIT 1")[0]!.event_id as string, false],
  ["a merge that failed a check", ({ mergeFails }) => mergeFails(failures.check), false],
  ["a merge that met a conflict", ({ mergeFails }) => mergeFails(failures.conflict), false],
  ["the word of a grant", ({ delegated }) => delegated(), false],
  ["an answer at the owner gate", ({ db, orderId }) => {
    const eventId = addInput(db, orderId, "merge");
    db.prepare("UPDATE events SET payload = json_set(payload, '$.answer', 'merge') WHERE event_id = ?").run(eventId);
    return eventId;
  }, false],
  ["the owner's input", ({ db, orderId }) => addInput(db, orderId, "Review it again."), true],
  ["a merge that found the approval stale", ({ mergeFails }) => mergeFails(failures.review), true],
];
for (const [what, event, repeats] of again) {
  test(`retries-08: ${what} ${repeats ? "repeats" : "does not repeat"} a review that read the newest task`, (t) => {
    const made = records(t);
    const { run, review, ask } = made;
    run("implementer");
    review("approve");
    const eventId = event(made);
    if (repeats) {
      const n = added(ask(reviewer, eventId));
      isTask(ask(reviewer, eventId), n);
    } else {
      assert.match(refusal(ask(reviewer, eventId)), /already read the newest task/);
      // A task that it did not read needs no such event.
      run("implementer");
      added(ask(reviewer, eventId));
    }
  });
}

test("retries-09: a review that asks for changes leads to one fix task, whichever role is asked for and however it ends", (t) => {
  const { run, review, ask, eventId } = records(t);
  run("implementer");
  const first = review("changes_requested");
  const fix = added(ask("implementer", first));
  for (const role of ["implementer", "planner"]) isTask(ask(role, first), fix);
  run("implementer", { passed: false });
  isTask(ask("implementer", first), fix);

  // Another review has a fix of its own, and the first one keeps its own.
  const second = review("changes_requested");
  const other = added(ask("planner", second));
  assert.ok(other > fix);
  isTask(ask("implementer", second), other);
  isTask(ask("implementer", first), fix);
  // The limit is that of a rejection's event.
  assert.notEqual(added(ask("implementer", eventId)), added(ask("implementer", eventId)));
});

test("retries-09: an owner who sends the change back gets one fix task for it", (t) => {
  const { db, orderId, run, review, ask } = records(t);
  run("implementer");
  review("approve");
  blockOrder(db, orderId, "only the owner merges it", { action: { kind: "merge", protectedPaths: [] } });
  const back = addInput(db, orderId, "Rename it.");
  const fix = added(ask("implementer", back));
  for (const role of ["implementer", "planner"]) isTask(ask(role, back), fix);
  run("implementer");
  isTask(ask("implementer", back), fix);
});

test("retries-10: a tester-fixer joins a standalone order only for a check that the newest merge failed", (t) => {
  const { db, orderId, eventId, run, review, ask, mergeFails } = records(t);
  const no = (event: string) => assert.match(refusal(ask(fixer, event)), /only fixes a check that the newest merge failed/);
  no(eventId);
  no(run("implementer"));
  no(review("changes_requested"));
  no(review("approve"));
  no(addInput(db, orderId, "Fix it."));
  no(mergeFails(failures.conflict));
  no(mergeFails(failures.review));

  const failed = mergeFails(failures.check);
  const n = added(ask(fixer, failed));
  isTask(ask(fixer, failed), n);
  // An event that is not of the failure, or not the owner's word on it, starts no other one.
  no(run(fixer));
  added(ask(fixer, addInput(db, orderId, "Try again.")));
  run(fixer);

  const conflict = mergeFails(failures.conflict);
  no(conflict);
  no(failed);
  no(addInput(db, orderId, "Try again."));
});

test("retries-10: a change that the owner sends back after a failed check gets no tester-fixer", (t) => {
  const { db, orderId, run, ask, mergeFails } = records(t);
  run("implementer");
  mergeFails(failures.check);
  blockOrder(db, orderId, "only the owner merges it", { action: { kind: "merge", protectedPaths: [] } });
  assert.match(refusal(ask(fixer, addInput(db, orderId, "Rename it."))), /only fixes a check/);
});

test("retries-11: only the tester-fixer works on the order that lands a feature, whatever the event", (t) => {
  const { db, orderId, eventId, run, ask, mergeFails, delegated } = records(t, "landing");
  const others = (event: string) => {
    for (const role of ["implementer", "planner", reviewer]) {
      assert.equal(refusal(ask(role, event)), "only the tester-fixer works on the order that lands a feature");
    }
  };
  others(eventId);
  const n = added(ask(fixer, eventId));
  isTask(ask(fixer, eventId), n);
  others(run(fixer));
  others(mergeFails(failures.check));
  others(delegated());
  others(addInput(db, orderId, "Go on."));
});

const landingEvents: [what: string, event: (made: Records) => string, more: boolean][] = [
  ["the end of its task", ({ run }) => run(fixer), false],
  ["the word of a grant", ({ delegated }) => delegated(), false],
  ...Object.entries(failures).map(([cause, failure]): [string, (made: Records) => string, boolean] =>
    [`a merge that failed with the cause ${cause}`, ({ mergeFails }) => mergeFails(failure), true]),
  ["the owner's input", ({ db, orderId }) => addInput(db, orderId, "Go on."), true],
  ["the owner who sends it back", ({ db, orderId }) => {
    blockOrder(db, orderId, "only the owner merges it", { action: { kind: "merge", protectedPaths: [] } });
    return addInput(db, orderId, "Rename it.");
  }, true],
];
for (const [what, event, more] of landingEvents) {
  test(`retries-11: ${what} gives a landing order ${more ? "another" : "no other"} tester-fixer task`, (t) => {
    const made = records(t, "landing");
    made.run(fixer);
    const asked = made.ask(fixer, event(made));
    if (more) added(asked);
    else assert.match(refusal(asked), /needs a failed merge or the owner's word/);
  });
}

test("retries-12: each fix of a standalone order, and its retry, reads the findings of its own review word for word", async (t) => {
  const { worker } = station(t);
  await worker("implementer", "OUTCOME: done");
  for (const round of [1, 2]) {
    const own = `${findings}\nround ${round}`;
    await worker(reviewer, `${own}\nOUTCOME: changes_requested`);
    const first = await worker("implementer", "OUTCOME: failed");
    const retry = await worker("implementer", "OUTCOME: done", { retry: 1 + 2 * round });
    for (const { brief } of [first, retry]) {
      assert.ok(brief.includes(`Its findings:\n\n${own}\n`), brief);
      assert.ok(!brief.includes(`round ${3 - round}`), brief);
    }
  }
  // An approval leaves no findings to fix.
  await worker(reviewer, `${findings}\nOUTCOME: approve`);
  const { brief } = await worker("implementer", "OUTCOME: done");
  assert.doesNotMatch(brief, /Its findings/);
});

test("retries-12: the tester-fixer of a one-order feature, and its retry, reads the findings word for word", async (t) => {
  const { worker } = station(t, "whole");
  await worker("implementer", "OUTCOME: done");
  await worker(reviewer, `${findings}\nOUTCOME: changes_requested`);
  for (const retry of [undefined, 3]) {
    const { brief } = await worker(fixer, "OUTCOME: failed", { retry });
    assert.ok(wholeReport(brief).startsWith(`${findings}\n`), brief);
  }
});

test("retries-12: the tester-fixer of a standalone order reads the open findings, and the rest of the review in a file", async (t) => {
  const { db, orderId, settleAll, mergeFails, worker } = station(t);
  const finding = (id: string, text: string, state = "open") =>
    ({ id, file: "a.ts", startLine: 1, endLine: 2, kind: "missing-test", required: true, text, state });
  const review = (...records: object[]) =>
    worker(reviewer, `${findings}\n\`\`\`json\n${JSON.stringify({ findings: records })}\n\`\`\`\nOUTCOME: changes_requested`);
  await worker("implementer", "OUTCOME: done");
  await review(finding("F1", "No first test."), finding("F2", "No second test."));
  await worker("implementer", "OUTCOME: done");
  await review(finding("F1", "No first test.", "fixed"), finding("F2", "No second test."));
  settleAll(orderId);
  mergeFails(failures.check);

  const { brief } = await worker(fixer, "OUTCOME: failed");
  const [report, ...others] = referencesOf(brief);
  assert.deepEqual(others, []);
  const open = "required [missing-test] a.ts:1-2 F2: No second test.";
  assert.ok(brief.includes("## Findings to fix\n\nThe review asked for changes. Its open findings:\n\n" +
    `${open}\n\nThe whole report is in the file \`${report!.path}\`.\n`), brief);
  assert.doesNotMatch(brief, /No first test\./);
  assert.ok(!brief.includes(findings), brief);
  assert.equal(report!.content.toString(), `${findings}\n\nfixed [missing-test] a.ts:1-2 F1: No first test.\n${open}`);

  // A review without records is its own findings, so it stays in the brief.
  db.exec("UPDATE attempts SET findings = NULL");
  const retry = await worker(fixer, "OUTCOME: failed", { retry: 5 });
  assert.ok(retry.brief.includes(`The review asked for changes. Its findings:\n\n${findings}\n`), retry.brief);
  assert.deepEqual(referencesOf(retry.brief), []);
});

test("retries-12: a tester-fixer starts without the log of a failed check that is gone, and is told so", async (t) => {
  const { dir, mergeFails, orderId, settleAll, worker } = station(t);
  await worker("implementer", "OUTCOME: done");
  settleAll(orderId);
  const logPath = join(dir, "unit.log");
  writeFileSync(logPath, "MISSING-FILE\n");
  mergeFails({ cause: "check", commit: "c", checks: [{ name: "unit", logPath }] });

  const { brief } = await worker(fixer, "OUTCOME: failed");
  assert.deepEqual(referencesOf(brief).map(({ content }) => content.toString()), ["MISSING-FILE\n"]);
  rmSync(logPath);
  // `worker` checks that the attempt got its terminal.
  const retry = await worker(fixer, "OUTCOME: failed", { retry: 2 });
  assert.ok(retry.brief.includes(
    "### The merge failed the check `unit` on the commit `c` rebased onto main. Its log no longer exists.\n"), retry.brief);
  assert.doesNotMatch(retry.brief, /Whole log:|MISSING-FILE/);
  assert.ok(!retry.brief.includes(logPath), retry.brief);
  assert.deepEqual(referencesOf(retry.brief), []);
});
