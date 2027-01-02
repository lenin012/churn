// Each tool's rule, on the extension itself, with no pi and no model.
import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import {
  addInput, addMerge, addTask, blockIfIdle, blockOrder, blockRejected, claimTask, createOrder, finishAttempt,
  type MergeFailure, mergeRefusal, mergeUnderWay, nextEvent, openDb, orderById, queuedCandidates, queuedStart,
  recordDecision, recordMergeFailure, recordResult, rosterRows, setBaseCommit, setHeadCommit, settleEvent, wasDecided,
} from "../../src/db.ts";
import foreman, { type ForemanContext } from "../../src/foreman.ts";

const state = mkdtempSync(join(tmpdir(), "churn-tools-"));
after(() => rmSync(state, { recursive: true, force: true }));
const db = openDb(join(state, "churn.sqlite"));

function orderFor(slug: string) {
  return createOrder(db, { factory: "t", repo: "/repo", slug, title: slug, goal: "g", direct: true, definitionHash: "h" }).orderId;
}

/** The tools of one run about this order and event. */
function tools(order: string, event: string, changed: Partial<ForemanContext> = {}) {
  const context: ForemanContext = {
    state,
    order,
    slug: order.split("/")[1]!,
    event,
    wakePid: process.pid,
    repo: "/repo",
    run: "run",
    roles: { implementer: { minutes: 5, checks: ["unit"] } },
    attempts: 2,
    workers: 2,
    merge: false,
    ...changed,
  };
  process.env.CHURN_FOREMAN = JSON.stringify(context);
  const found: Record<string, (args: object) => Promise<string>> = {};
  foreman({
    registerTool: (tool) => (found[tool.name] = async (args) => (await tool.execute("c", args)).content[0]!.text),
    on: () => {},
  });
  return found as Record<"add_task" | "start_attempt" | "block" | "merge" | "feedback", (args: object) => Promise<string>>;
}

const set = (sql: string, ...values: string[]) => db.prepare(sql).run(...values);
const rosterOrder = (order: string) => rosterRows(db).find((row: any) => row.order_id === order) as any;
const replyNext = (order: string) =>
  `Put your answer or direction in a file, then run \`churn say ${order} --text-file <file>\``;

test("add_task takes only a role that may have a task", async () => {
  const order = orderFor("add");
  const { add_task } = tools(order, "e-add");
  assert.match(await add_task({ role: "foreman", brief: "b" }), /^refused: "foreman" is not a role/);
  assert.match(await add_task({ role: "nobody", brief: "b" }), /^refused: "nobody" is not a role/);
  assert.equal(await add_task({ role: "implementer", brief: "b" }), "added task 1 for the implementer");
  assert.equal(await add_task({ role: "implementer", brief: "b" }), "added task 2 for the implementer");
  assert.equal(db.prepare("SELECT checks FROM tasks WHERE task_id = ?").get(`${order}#1`)!.checks, '["unit"]');
});

test("start_attempt says why it refuses", async () => {
  const order = orderFor("start");
  await tools(order, "e0").add_task({ role: "implementer", brief: "b" });
  await tools(order, "e0").add_task({ role: "implementer", brief: "b" });
  const refusal = (event: string, task: number, changed: Partial<ForemanContext> = {}) =>
    tools(order, event, changed).start_attempt({ task });

  assert.equal(await refusal("e1", 9), "refused: there is no task 9");
  assert.equal(await refusal("e1", 1, { roles: {} }), 'refused: the factory has no role "implementer" any more');
  assert.equal(
    await refusal("e1", 1, { workers: 0 }),
    "task 1 waits for a free worker and starts by itself when one ends. Stop now.",
  );
  const already = "refused: task 1 already waits for a free worker and starts by itself. Stop now.";
  assert.equal(await refusal("e1", 1, { workers: 0 }), already);
  assert.equal(await refusal("e1", 2, { workers: 0 }), already);
  assert.equal(await refusal("e2", 1), already);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM attempts WHERE order_id = ?").get(order)!.n, 0);
  set("DELETE FROM queued_starts WHERE order_id = ?", order);
  assert.equal(await refusal("e1", 1), "attempt start/implementer/1 starts when you stop");
  assert.equal(await refusal("e1", 2), "refused: this event has already started an attempt");
  assert.equal(await refusal("e2", 2), "refused: task 1 is running, and only one task of a work order runs at a time");

  set("UPDATE tasks SET state = 'passed' WHERE task_id = ?", `${order}#1`);
  assert.equal(await refusal("e2", 1), "refused: task 1 is passed");
  set("UPDATE tasks SET state = 'failed' WHERE task_id = ?", `${order}#1`);
  assert.equal(await refusal("e2", 1, { attempts: 1 }), "refused: task 1 has no attempts left");
  set("UPDATE orders SET state = 'blocked' WHERE order_id = ?", order);
  assert.equal(await refusal("e2", 1), "refused: the work order is blocked");
});

test("merge exists only when the policy lets the foreman merge, and says why it refuses", async () => {
  const order = orderFor("merge");
  assert.equal(tools(order, "e").merge, undefined);
  const { merge, add_task } = tools(order, "e", { merge: true });
  const task = (state: string) => set("UPDATE tasks SET state = ? WHERE order_id = ?", state, order);

  assert.equal(await merge({}), "refused: the work order has no task");
  await add_task({ role: "implementer", brief: "b" });
  assert.equal(await merge({}), "refused: task 1 is waiting");
  task("running");
  assert.equal(await merge({}), "refused: task 1 is running");
  task("failed");
  assert.equal(await merge({}), "refused: task 1 is failed");
  task("passed");
  assert.equal(await merge({}), "the merge starts when you stop");
  set("UPDATE orders SET state = 'blocked' WHERE order_id = ?", order);
  assert.equal(await merge({}), "refused: the work order is blocked");
});

test("with a review stage, a merge needs an approval that no task has run since", async () => {
  const order = orderFor("reviewed");
  const { merge } = tools(order, "e", { merge: true, review: "reviewer" });
  /** With `head`, the attempt started at the commit "base" and ended at that one. */
  const run = (role: string, outcome: string, change?: string, head?: string) => {
    const claimed = claimTask(db, {
      orderId: order,
      n: addTask(db, order, { role, brief: "b", checks: [] }),
      eventId: `${order} ${Math.random()}`,
      starterPid: process.pid,
      attempts: 2,
      workers: 9,
      minutes: { [role]: 5 },
      lastRunDir: () => 0,
      runDir: (id) => join(state, id),
    });
    assert.ok("attemptId" in claimed);
    if (head) {
      setBaseCommit(db, claimed.attemptId, "base");
      setHeadCommit(db, claimed.attemptId, head);
    }
    recordResult(db, claimed.attemptId, { result: "reported", outcome, changedLines: 0, endedAt: "at" });
    finishAttempt(db, claimed.attemptId, true, undefined, change);
  };
  const refusedBoth = async (reason: string) => {
    assert.equal(await merge({}), `refused: ${reason}`);
    for (const by of ["owner", "foreman"] as const) {
      assert.equal(addMerge(db, order, by, () => assert.fail("a merge process started"), { review: true }), reason);
    }
  };

  run("implementer", "done");
  await refusedBoth("the change has no review");
  // Without the definition, as the roster asks, and in a factory with no review stage, nothing changes.
  assert.equal(mergeRefusal(db, order, "owner"), undefined);
  run("reviewer", "changes_requested", "c1");
  await refusedBoth("the latest review asked for changes");
  run("reviewer", "approve", "c1");
  assert.equal(await merge({}), "the merge starts when you stop");
  assert.equal(mergeRefusal(db, order, "owner", true), undefined);
  run("implementer", "done", undefined, "base");
  assert.equal(mergeRefusal(db, order, "owner", true), undefined);
  run("implementer", "done", undefined, "changed");
  await refusedBoth("a task ran after the latest review");
  // A later repair that changes nothing does not bring back the approval that an earlier one ended.
  run("implementer", "done", undefined, "base");
  await refusedBoth("a task ran after the latest review");
});

test("a landing order needs no review approval", () => {
  const order = orderFor("landing");
  addTask(db, order, { role: "verifier", brief: "b", checks: [] });
  set("UPDATE tasks SET state = 'passed' WHERE order_id = ?", order);
  assert.equal(mergeRefusal(db, order, "owner", true), "the change has no review");
  set(`INSERT INTO requests (request_id, repo, text, state, runner_pid, created_at, updated_at)
    VALUES ('r', '/repo', 't', 'handed_in', 1, 'at', 'at')`);
  set(`INSERT INTO features (request_id, repo, title, target, brief, created_at, landing_order_id)
    VALUES ('r', '/repo', 't', 'feature', '{}', 'at', ?)`, order);
  for (const by of ["owner", "foreman"] as const) assert.equal(mergeRefusal(db, order, by, true), undefined);
  assert.equal(blockIfIdle(db, order, "idle", true), false);
});

test("with a review stage, asking an event again adds one review and one fix", async () => {
  const order = orderFor("replay");
  const roles = Object.fromEntries(["implementer", "spiker", "reviewer"].map((role) => [role, { minutes: 5, checks: [] }]));
  const on = (event: string) => tools(order, event, { roles, review: "reviewer", workers: 9 });
  const add = (event: string, role: string) => on(event).add_task({ role, brief: "b" });
  const count = () => db.prepare("SELECT COUNT(*) AS n FROM tasks WHERE order_id = ?").get(order)!.n;
  /** Runs a waiting task to its end, and returns the event of that end. */
  const run = async (task: number, outcome: string, change?: string) => {
    const said = await on(`${order} start ${task}`).start_attempt({ task });
    const id = /^attempt (\S+) starts/.exec(said)![1]!;
    recordResult(db, id, { result: "reported", outcome, changedLines: 0, endedAt: "at" });
    finishAttempt(db, id, true, undefined, change);
    return `ended:${id}`;
  };

  assert.equal(await add("e0", "reviewer"), "refused: the work order has no task to review");
  await add("e0", "implementer");
  assert.equal(await add("e0", "reviewer"), "refused: task 1 is waiting, and a review needs every task to have passed");
  const implemented = await run(1, "done");
  assert.equal(await add(implemented, "reviewer"), "added task 2 for the reviewer");
  assert.equal(await add(implemented, "reviewer"), "task 2 for the reviewer was already added for this; none was added");

  const rejected = await run(2, "changes_requested", "c1");
  const covered = "refused: the latest review already read the newest task; add another review after another task";
  assert.equal(await add(rejected, "reviewer"), covered);
  assert.equal(await add(rejected, "spiker"), "added task 3 for the spiker");
  for (const role of ["spiker", "implementer"]) {
    assert.equal(await add(rejected, role), "task 3 for the spiker was already added for this; none was added");
  }
  assert.equal(count(), 3);

  const fixed = await run(3, "done");
  assert.equal(await add(fixed, "reviewer"), "added task 4 for the reviewer");
  const approved = await run(4, "approve", "c2");
  assert.equal(await add(approved, "reviewer"), covered);

  // The owner, or a merge that found the approval stale, may ask for another reading. A failed check may not.
  const failedMerge = (cause: string) => {
    recordMergeFailure(db, order, { cause } as MergeFailure, 9);
    return db.prepare("SELECT event_id FROM events WHERE order_id = ? ORDER BY rowid DESC LIMIT 1").get(order)!
      .event_id as string;
  };
  assert.equal(await add(failedMerge("conflict"), "reviewer"), covered);
  assert.equal(await add(failedMerge("review"), "reviewer"), "added task 5 for the reviewer");
  await run(5, "approve", "c2");
  assert.equal(await add(addInput(db, order, "read it again"), "reviewer"), "added task 6 for the reviewer");
  assert.equal(count(), 6);
});

/** The tools of a factory with a review stage and a verify stage, and what the tests of its tester-fixer share. */
function verified(slug: string) {
  const order = orderFor(slug);
  const roles = Object.fromEntries(
    ["implementer", "spiker", "reviewer", "verifier"].map((role) => [role, { minutes: 5, checks: [] }]),
  );
  const add = (event: string, role: string) =>
    tools(order, event, { roles, review: "reviewer", verify: "verifier" }).add_task({ role, brief: "b" });
  const failedMerge = (cause: string) => {
    recordMergeFailure(db, order, { cause } as MergeFailure, 9);
    return db.prepare("SELECT event_id FROM events WHERE order_id = ? ORDER BY rowid DESC LIMIT 1").get(order)!
      .event_id as string;
  };
  const pass = () => set("UPDATE tasks SET state = 'passed' WHERE order_id = ?", order);
  const count = () => db.prepare("SELECT COUNT(*) AS n FROM tasks WHERE order_id = ?").get(order)!.n;
  return { order, add, failedMerge, pass, count };
}

const already = (n: number) => `task ${n} for the verifier was already added for this; none was added`;

test("a tester-fixer fixes only a check that the newest merge failed", async () => {
  const { order, add, failedMerge, pass, count } = verified("fixer");
  const refused = "refused: the verifier only fixes a check that the newest merge failed";

  assert.equal(await add(nextEvent(db, order)!.eventId, "verifier"), refused);
  const older = failedMerge("check");
  const failed = failedMerge("check");
  assert.equal(await add(older, "verifier"), refused);
  assert.equal(await add("ended:x", "verifier"), refused);
  assert.equal(await add(failed, "verifier"), "added task 1 for the verifier");
  assert.equal(await add(failed, "verifier"), already(1));
  set("UPDATE tasks SET state = 'failed' WHERE order_id = ?", order);
  assert.equal(await add("ended:x", "verifier"), already(1));
  pass();
  assert.equal(await add(addInput(db, order, "fix it again"), "verifier"), "added task 2 for the verifier");
  pass();

  const conflicted = failedMerge("conflict");
  assert.equal(await add(conflicted, "verifier"), refused);
  assert.equal(await add(addInput(db, order, "fix it"), "verifier"), refused);
  // Conflict recovery is as before.
  assert.equal(await add(conflicted, "implementer"), "added task 3 for the implementer");
  assert.equal(count(), 3);
});

test("on the order that lands a feature, only the tester-fixer works", async () => {
  const { order, add, failedMerge, pass, count } = verified("fixer-landing");
  set(`INSERT INTO requests (request_id, repo, text, state, runner_pid, created_at, updated_at)
    VALUES ('fixer', '/repo', 't', 'handed_in', 1, 'at', 'at')`);
  set(`INSERT INTO features (request_id, repo, title, target, brief, created_at, landing_order_id)
    VALUES ('fixer', '/repo', 't', 'fixer-feature', '{}', 'at', ?)`, order);
  addTask(db, order, { role: "verifier", brief: "b", checks: [] });

  for (const role of ["implementer", "spiker", "reviewer"]) {
    assert.equal(await add("e", role), "refused: only the verifier works on the order that lands a feature");
  }
  assert.equal(await add("e", "verifier"), already(1));
  pass();
  assert.equal(await add("ended:x", "verifier"), "refused: another verifier task needs a failed merge or the owner's word");

  const failed = failedMerge("conflict");
  assert.equal(await add(failed, "verifier"), "added task 2 for the verifier");
  assert.equal(await add(failed, "verifier"), already(2));
  pass();
  assert.equal(await add(addInput(db, order, "again"), "verifier"), "added task 3 for the verifier");
  assert.equal(count(), 3);
});

test("a second merge is refused while the first lives, and a killed one leaves its row", async () => {
  const order = orderFor("twice");
  await tools(order, "e").add_task({ role: "implementer", brief: "b" });
  set("UPDATE tasks SET state = 'passed' WHERE order_id = ?", order);

  let child!: ChildProcess;
  let starts = 0;
  const start = () => {
    starts++;
    child = spawn("sleep", ["30"]);
    return child.pid;
  };
  const row = () => db.prepare("SELECT pid, asked_by FROM merges WHERE order_id = ?").get(order);

  try {
    assert.equal(addMerge(db, order, "owner", start), undefined);
    assert.equal(addMerge(db, order, "owner", start), "a merge is already under way");
    assert.equal(addMerge(db, order, "foreman", start), "a merge is already under way. Stop now.");
    set("UPDATE orders SET state = 'merged' WHERE order_id = ?", order);
    assert.equal(addMerge(db, order, "owner", start, { leftover: true }), "a merge is already under way");
    assert.equal(starts, 1);
    set("UPDATE orders SET state = 'open' WHERE order_id = ?", order);

    const first = child.pid!;
    const exited = once(child, "exit");
    child.kill("SIGKILL");
    await exited;
    assert.deepEqual({ ...row() }, { pid: first, asked_by: "owner" });
    assert.equal(mergeRefusal(db, order, "owner"), undefined);
    assert.equal(addMerge(db, order, "foreman", start), undefined);
    assert.equal(starts, 2);
    assert.deepEqual({ ...row() }, { pid: child.pid, asked_by: "foreman" });
  } finally {
    child?.kill("SIGKILL");
  }
});

test("a merge whose pid now has another start time is not under way", async () => {
  const order = orderFor("reused");
  await tools(order, "e").add_task({ role: "implementer", brief: "b" });
  set("UPDATE tasks SET state = 'passed' WHERE order_id = ?", order);
  const child = spawn("sleep", ["30"]);

  try {
    assert.equal(addMerge(db, order, "owner", () => child.pid), undefined);
    assert.equal(mergeUnderWay(db, order)?.by, "owner");
    set("UPDATE merges SET started = 'Thu Jan  1 00:00:00 1970' WHERE order_id = ?", order);
    assert.equal(mergeUnderWay(db, order), undefined);
    assert.equal(mergeRefusal(db, order, "owner"), undefined);
    set("UPDATE merges SET started = NULL WHERE order_id = ?", order);
    assert.equal(mergeUnderWay(db, order)?.by, "owner");
  } finally {
    child.kill("SIGKILL");
  }
});

const queuedRows =(order: string) =>
  db.prepare("SELECT n, note, event_id FROM queued_starts WHERE order_id = ?").all(order).map((row) => ({ ...row }));

test("every other refusal wins over queueing", async () => {
  const order = orderFor("spent");
  const { add_task, start_attempt } = tools(order, "e-spent", { workers: 0, attempts: 0 });
  await add_task({ role: "implementer", brief: "b" });
  assert.equal(await start_attempt({ task: 1 }), "refused: task 1 has no attempts left");
  assert.deepEqual(queuedRows(order), []);
});

test("a queued order is not idle, its event is decided, and blocking it drops the start", async () => {
  const order = orderFor("queued");
  const { eventId } = nextEvent(db, order)!;
  const { add_task, start_attempt } = tools(order, eventId, { workers: 0 });
  await add_task({ role: "implementer", brief: "b" });
  assert.equal(wasDecided(db, eventId), false);
  await start_attempt({ task: 1, note: "n" });
  assert.deepEqual(queuedRows(order), [{ n: 1, note: "n", event_id: eventId }]);
  assert.equal(wasDecided(db, eventId), true);

  settleEvent(db, eventId);
  assert.equal(blockIfIdle(db, order, "idle"), false);
  assert.equal(orderById(db, order).state, "open");

  blockOrder(db, order, "why");
  assert.deepEqual(queuedRows(order), []);
});

test("a queued start keeps its event, and one that can no longer start is dropped", async () => {
  const cases = [
    { slug: "q-running", sql: "UPDATE tasks SET state = 'running' WHERE order_id = ?", state: "open" },
    { slug: "q-passed", sql: "UPDATE tasks SET state = 'passed' WHERE order_id = ?", state: "open" },
    { slug: "q-cancelled", sql: "UPDATE orders SET state = 'cancelled' WHERE order_id = ?", state: "cancelled" },
  ];
  // Other tests leave rows behind.
  set("DELETE FROM queued_starts");
  for (const { slug } of cases) {
    const order = orderFor(slug);
    const event = nextEvent(db, order)!;
    const { add_task, start_attempt } = tools(order, event.eventId, { workers: 0 });
    await add_task({ role: "implementer", brief: "b" });
    await start_attempt({ task: 1 });
    assert.deepEqual(queuedStart(db, order), { n: 1, note: undefined, event });
  }
  const waiting = () => queuedCandidates(db).map((order) => order.slug);
  assert.deepEqual(waiting(), ["q-running", "q-passed", "q-cancelled"]);

  for (const [i, { slug, sql, state }] of cases.entries()) {
    set(sql, `t/${slug}`);
    assert.deepEqual(waiting(), cases.slice(i + 1).map((c) => c.slug));
    assert.equal(queuedStart(db, `t/${slug}`), undefined);
    assert.deepEqual(queuedRows(`t/${slug}`), []);
    assert.equal(orderById(db, `t/${slug}`).state, state);
  }
});

const conflict: MergeFailure = { cause: "conflict", files: ["f"] };

test("after a failed merge the foreman may not merge until a later event", async () => {
  const order = orderFor("again");
  const { merge, add_task } = tools(order, "e", { merge: true });
  await add_task({ role: "implementer", brief: "b" });
  set("UPDATE tasks SET state = 'passed' WHERE order_id = ?", order);
  set("UPDATE orders SET state = 'blocked', reason = 'r' WHERE order_id = ?", order);
  assert.equal(mergeRefusal(db, order, "owner"), undefined);
  assert.equal(mergeRefusal(db, order, "foreman"), "the work order is blocked");

  assert.equal(recordMergeFailure(db, order, conflict, 2), true);
  assert.deepEqual([orderById(db, order).state, orderById(db, order).reason], ["open", null]);
  assert.equal(await merge({}), "refused: the merge failed, and only a later event allows another");
  assert.equal(mergeRefusal(db, order, "owner"), undefined);

  set("INSERT INTO events (event_id, order_id, kind, payload, created_at) VALUES ('ended:x', ?, 'attempt_ended', '{}', 'at')", order);
  assert.equal(await merge({}), "the merge starts when you stop");
});

test("failed merges are events up to the cap, which the owner's input resets", () => {
  const order = orderFor("cap");
  assert.equal(recordMergeFailure(db, order, conflict, 2), true);
  assert.equal(recordMergeFailure(db, order, conflict, 2), true);
  set("UPDATE orders SET state = 'blocked', reason = 'r' WHERE order_id = ?", order);
  assert.equal(recordMergeFailure(db, order, conflict, 2), false);
  assert.deepEqual([orderById(db, order).state, orderById(db, order).reason], ["blocked", "r"]);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM events WHERE order_id = ?").get(order)!.n, 3);

  addInput(db, order, "more");
  assert.equal(recordMergeFailure(db, order, conflict, 2), true);
});

test("block sets the reason, and no tool acts for a wake that has ended", async () => {
  const order = orderFor("block");
  assert.equal(await tools(order, "e").block({ reason: "why" }), "the work order is blocked");
  assert.deepEqual([orderById(db, order).state, orderById(db, order).reason], ["blocked", "why"]);
  assert.deepEqual(
    [rosterOrder(order).reason, rosterOrder(order).ownerAction],
    [`why. ${replyNext(order)}`, { kind: "reply" }],
  );

  const orphan = tools(order, "e", { wakePid: 2 ** 22 + 1 });
  for (const call of [orphan.block({ reason: "r" }), orphan.add_task({ role: "implementer", brief: "b" }), orphan.start_attempt({ task: 1 }), orphan.feedback({ text: "WISH: x" })]) {
    await assert.rejects(call, /the wake of this run has ended/);
  }
});

test("the third rejected review blocks with its findings whole, then the reply step", () => {
  const order = orderFor("rejected");
  const findings = "First finding.\nSecond finding.";
  const reject = () => {
    const claimed = claimTask(db, {
      orderId: order,
      n: addTask(db, order, { role: "reviewer", brief: "b", checks: [] }),
      eventId: `${order} ${Math.random()}`,
      starterPid: process.pid,
      attempts: 2,
      workers: 9,
      minutes: { reviewer: 5 },
      lastRunDir: () => 0,
      runDir: (id) => join(state, id),
    });
    assert.ok("attemptId" in claimed);
    recordResult(db, claimed.attemptId, {
      result: "reported", outcome: "changes_requested", summary: findings, changedLines: 0, endedAt: "at",
    });
    finishAttempt(db, claimed.attemptId, true, undefined, "c");
    return `ended:${claimed.attemptId}`;
  };

  for (let n = 0; n < 2; n++) assert.equal(blockRejected(db, order, reject()), undefined);
  const raw = `the review asked for changes 3 times. Its latest findings:\n\n${findings}`;
  assert.equal(blockRejected(db, order, reject()), raw);

  assert.equal(orderById(db, order).reason, raw);
  assert.deepEqual(rosterOrder(order).ownerAction, { kind: "reply" });
  assert.equal(rosterOrder(order).reason, `${raw}\n\n${replyNext(order)}`);
});

test("a failed call does not count as a decision on the event", () => {
  const order = orderFor("orphan");
  const { eventId } = nextEvent(db, order)!;
  const call = { eventId, model: null, tool: "block", args: "{}", result: "" };
  recordDecision(db, { ...call, isError: true });
  assert.equal(wasDecided(db, eventId), false);
  recordDecision(db, { ...call, isError: false });
  assert.equal(wasDecided(db, eventId), true);
});
