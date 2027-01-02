// The rules orders-31 to orders-45 of docs/rules-catalogue.md: what a feature becomes, what the foreman may do and when it
// is asked, how an order blocks and reopens, how an attempt ends, and who may act on a repository and its records.
import { docsLane, draftedFeature, draftedOrder, factoryFile, foremanCalls, laned, textFile, yaml } from "./lanes-01-13-fixtures.ts";
import {
  checkEnvs, churn, failingPi, fittingFeature, granted, laneless, openPi, routes, signIn, toolNames,
} from "./orders-31-45-fixtures.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { test, type TestContext } from "node:test";
import { statePaths } from "@churn/journal";
import type { OrderDraft } from "../../src/draft.ts";

const { exitCode, live, newPid, printed, project } = await import("./project.ts");
const { foreman } = await import("./landing-16-30-fixtures.ts");
const { AdmissionError, assertAttemptAdmitted } = await import("../../src/admission.ts");
const { check } = await import("../../src/check.ts");
const {
  curateAnswer, curateDiscard, curateHandIn, curateNew, curateRun, handInDraft,
} = await import("../../src/curate.ts");
const {
  addInput, addMerge, addTask, blockFacts, blockIfIdle, blockOrder, cancelOrder, claimAttempt, claimRun, createOrder,
  createRequest, finishAttempt, holdOrder, joinLine, nextEvent, openDb, orderById, outboxAfter, recheckClaim, recordDecision,
  recordMergeFailure, recordResult, recordsOf, releaseOrder, removeMerge, requestById, retireTask, setMerged, setNotStarted,
  setPreTurn, setRunner, setTerminal, settleLost, settleNotStarted, settleStopped, storeTakenDefaults,
} = await import("../../src/db.ts");
const { beginLaunch } = await import("../../src/delegated-spend.ts");
const { act, DelegationError, liveGrant, pauseGrant, resumeGrant, revokeGrant } = await import("../../src/delegation.ts");
const { leadRun } = await import("../../src/lead-run.ts");
const { merge, mergeRun } = await import("../../src/merge.ts");
const { moveState } = await import("../../src/move.ts");
const { cancel, hold, order, release, retire, say } = await import("../../src/order.ts");
const { runPi, spawnPi } = await import("../../src/pi.ts");
const { loadFactory, start } = await import("../../src/start.ts");
const { wake, wakeRun } = await import("../../src/wake.ts");

type Project = ReturnType<typeof project>;
type Laned = ReturnType<typeof laned>;

const at = () => new Date().toISOString();
const none = { lanes: null };
/** `t/a` in a factory without lanes. */
const plain = (t: TestContext, factory: object = {}) => laned(t, { ...none, ...factory }, { lane: null });

// orders-31

/** What the hand-in of a feature with slices of these kinds makes in the lane, or on the top-level route. */
async function handedFeature(t: TestContext, lane: string | undefined, kinds: string[]) {
  const l = lane === undefined ? plain(t) : laned(t, { lanes: routes() });
  if (lane === undefined) writeFileSync(join(l.repo, factoryFile), laneless());
  const requestId = draftedFeature(l.db, l.repo, kinds);
  const orders = await handInDraft(l.paths, l.db, requestId, { lane, by: "owner_hand_in", wake: () => undefined });
  const count = (table: string) => l.all(`SELECT * FROM ${table}`).length;
  const last = orders.at(-1)!.orderId;
  return {
    titles: orders.map(({ orderId }) => orderById(l.db, orderId).title),
    whole: count("one_order_features"),
    slices: count("feature_slices"),
    lands: l.all("SELECT landing_order_id AS id FROM features").map(({ id }) => id === last),
    /** The task that the last order has, and that starts by itself once those it waits for have merged. */
    queued: l.all("SELECT role FROM queued_starts JOIN tasks USING (order_id, n) WHERE order_id = ?", last).map(({ role }) => role),
    waitsFor: l.waits(last).length,
  };
}

const spikes = [["spike", "feat"], ["feat", "spike"]];
for (const lane of [undefined, "whole"]) {
  const route = lane ? "a lane" : "the top-level route";
  test(`orders-31 on ${route} that reviews and verifies, a feature without a spike is one order`, async (t) => {
    assert.deepEqual(await handedFeature(t, lane, ["feat", "fix"]), {
      titles: ["Say more"], whole: 1, slices: 0, lands: [], queued: [], waitsFor: 0,
    });
  });

  test(`orders-31 on ${route} that reviews and verifies, a feature with a spike is its slices and an order that lands them`, async (t) => {
    for (const kinds of spikes) {
      assert.deepEqual(await handedFeature(t, lane, kinds), {
        titles: ["Slice 0", "Slice 1", "Land Say more"], whole: 0, slices: 2, lands: [true], queued: ["tester-fixer"], waitsFor: 2,
      });
    }
  });
}

for (const [lane, what] of [["docs", "no verify stage"], ["unreviewed", "no review stage"], ["ui", "an owner gate"]] as const) {
  test(`orders-31 on a route with ${what}, a feature is an order for each slice alone, with a spike or without`, async (t) => {
    for (const kinds of [["feat", "fix"], ...spikes]) {
      assert.deepEqual(await handedFeature(t, lane, kinds), {
        titles: ["Slice 0", "Slice 1"], whole: 0, slices: 0, lands: [], queued: [], waitsFor: 1,
      });
    }
  });
}

// orders-32

test("orders-32 the foreman has a merge tool with the merge policy auto, and none with manual", async (t) => {
  const others = ["add_task", "start_attempt", "block"];
  for (const [policy, tools] of [["auto", [...others, "merge", "feedback"]], ["manual", [...others, "feedback"]]] as const) {
    const l = plain(t, { policy });
    const given: string[][] = [];
    foreman.acts = (names) => void given.push(names);
    await l.wake();
    // What pi lets the model call, and what the extension offers.
    assert.deepEqual(given, [tools], policy);
    assert.deepEqual(toolNames(l.asked[0]!.context), tools, policy);
  }
});

// orders-33

/** A tool of the foreman acted on the event, or tried to. */
const decide = ({ db }: Laned, eventId: string, isError = false) =>
  recordDecision(db, { eventId, model: null, tool: "add_task", args: "{}", result: "done", isError });

const decisions: [what: string, asked: number, decides: (l: Laned, eventId: string) => void][] = [
  ["no decision", 1, () => {}],
  ["a tool call that failed", 1, (l, eventId) => decide(l, eventId, true)],
  ["a tool call", 0, decide],
  ["an attempt that it started", 0, (l, eventId) => {
    addTask(l.db, l.orderId, { role: "implementer", brief: "b", checks: [] });
    l.pass(l.started(l.orderId, eventId));
    l.db.prepare("UPDATE events SET settled_at = ? WHERE event_id != ?").run(at(), eventId);
  }],
  ["a start that it queued", 0, (l, eventId) => {
    addTask(l.db, l.orderId, { role: "implementer", brief: "b", checks: [] });
    holdOrder(l.db, l.orderId, "owner");
    assert.deepEqual(l.start(l.orderId, eventId), { queued: true });
    releaseOrder(l.db, l.orderId);
  }],
];
for (const [what, asked, decides] of decisions) {
  test(`orders-33 an event with ${what} is ${asked ? "asked" : "never asked again"}`, async (t) => {
    const l = plain(t);
    const { eventId } = nextEvent(l.db, l.orderId)!;
    decides(l, eventId);
    await l.wake();
    assert.equal(l.asked.length, asked);
    assert.deepEqual(l.unsettled(l.orderId), []);
  });
}

test("orders-33 a failed run blocks the order, and its events wait unasked for the owner's reply", async (t) => {
  const l = plain(t);
  const { eventId } = nextEvent(l.db, l.orderId)!;
  const second = addInput(l.db, l.orderId, "And this.");
  // It acted before it failed, which decides nothing.
  failingPi("the model broke", () => decide(l, eventId));
  await l.wake();
  const { state, reason } = orderById(l.db, l.orderId);
  assert.deepEqual([state, reason, blockFacts(l.db, l.orderId).cause], ["blocked", "foreman failed: the model broke", "foreman_run"]);
  assert.deepEqual(l.unsettled(l.orderId), [eventId, second]);

  for (let i = 0; i < 2; i++) {
    await l.wake();
    assert.deepEqual([l.asked.length, l.unsettled(l.orderId)], [0, [eventId, second]]);
    assert.equal(orderById(l.db, l.orderId).state, "blocked");
  }

  const reply = addInput(l.db, l.orderId, "It is repaired.");
  const events: string[] = [];
  foreman.acts = (_, event) => void events.push(event);
  await l.wake();
  assert.deepEqual(events, [eventId, second, reply]);
  assert.deepEqual(l.unsettled(l.orderId), []);
});

test("orders-33 a wake of an order that is blocked for another reason does ask about its events", async (t) => {
  const l = plain(t);
  blockOrder(l.db, l.orderId, "stuck");
  await l.wake();
  assert.deepEqual([l.asked.length, l.unsettled(l.orderId)], [1, []]);
});

// orders-34

/** The order `t/a`, with a task that passed unless `task` is false, and with every event settled. */
function finished(t: TestContext, { task = true } = {}) {
  const made = project(t);
  const { orderId } = made.order("a");
  if (task) made.pass(made.direct("a"));
  made.settleAll(orderId);
  return { ...made, orderId, state: () => orderById(made.db, orderId).state };
}
type Finished = ReturnType<typeof finished>;
const failTask = ({ db, direct }: Project) => finishAttempt(db, direct("a", "planner"), false);

const idle: [what: string, needs: { review?: boolean; gate?: boolean; task?: boolean }, reach: (p: Finished) => void][] = [
  ["has no task", { task: false }, () => {}],
  ["has a waiting task", {}, ({ db, orderId }) => void addTask(db, orderId, { role: "planner", brief: "b", checks: [] })],
  ["has a failed task", {}, failTask],
  ["has a failed merge as its newest event", {}, ({ db, orderId }) =>
    assert.equal(recordMergeFailure(db, orderId, { cause: "conflict", files: ["a.txt"] }, 9), true)],
  ["lacks the review that it needs", { review: true }, () => {}],
  ["lacks the owner's approval that it needs", { gate: true }, () => {}],
  ["has a revision of the owner's open", {}, ({ db, orderId }) => {
    blockOrder(db, orderId, "only the owner merges it", { action: { kind: "merge", protectedPaths: [] } });
    addInput(db, orderId, "Rename it.");
  }],
];
for (const [what, { review, gate, task }, reach] of idle) {
  test(`orders-34 an open order with nothing under way that ${what} is blocked with the reason`, (t) => {
    const p = finished(t, { task });
    reach(p);
    p.settleAll(p.orderId);
    assert.equal(p.state(), "open");
    assert.equal(blockIfIdle(p.db, p.orderId, "nothing was done", review, gate), true);
    const { state, reason } = orderById(p.db, p.orderId);
    assert.deepEqual([state, reason], ["blocked", "nothing was done"]);
  });
}

test("orders-34 an open order whose tasks are all settled and that lacks nothing stays open", (t) => {
  const stays = (p: Finished, review = false) => {
    p.settleAll(p.orderId);
    assert.equal(blockIfIdle(p.db, p.orderId, "nothing was done", review), false);
    assert.equal(p.state(), "open");
  };
  stays(finished(t));

  const approved = finished(t);
  const id = approved.direct("a", "reviewer");
  recordResult(approved.db, id, { result: "reported", outcome: "approve", changedLines: 0, endedAt: at() });
  finishAttempt(approved.db, id, true, undefined, "change");
  stays(approved, true);

  // A retired task is settled, though it failed.
  const retired = project(t);
  const { orderId } = retired.order("a");
  failTask(retired);
  retired.pass(retired.direct("a"));
  retireTask(retired.db, orderId, 1, { by: "owner", reason: "superseded", reviewRoles: [] });
  stays({ ...retired, orderId, state: () => orderById(retired.db, orderId).state });
});

test("orders-34 an open order with an event newer than its failed merge stays open", (t) => {
  const newer: ((p: Finished) => void)[] = [
    (p) => p.pass(p.direct("a")),
    ({ db, orderId }) => void addInput(db, orderId, "Go on."),
  ];
  for (const add of newer) {
    const p = finished(t);
    assert.equal(recordMergeFailure(p.db, p.orderId, { cause: "conflict", files: ["a.txt"] }, 9), true);
    add(p);
    const kinds = p.all("SELECT kind FROM events WHERE order_id = ? ORDER BY rowid", p.orderId).map(({ kind }) => kind);
    assert.ok(kinds.includes("merge_failed") && kinds.at(-1) !== "merge_failed", kinds.join(", "));
    p.settleAll(p.orderId);
    assert.equal(blockIfIdle(p.db, p.orderId, "nothing was done"), false);
    assert.equal(p.state(), "open");
  }
});

test("orders-34 an order is not blocked while it is held, or an event, a queued start or a task is under way", (t) => {
  const { db, withTask, start, started, settleAll, unsettled } = project(t);
  const { orderId, eventId } = withTask("a");
  const stays = () => {
    assert.equal(blockIfIdle(db, orderId, "nothing was done"), false);
    assert.equal(orderById(db, orderId).state, "open");
  };
  assert.deepEqual(unsettled(orderId), [eventId]);
  stays();
  settleAll(orderId);
  holdOrder(db, orderId, "owner");
  stays();
  assert.deepEqual(start(orderId, eventId), { queued: true });
  releaseOrder(db, orderId);
  stays();
  const id = started(orderId, eventId, { fromQueue: true });
  stays();
  finishAttempt(db, id, false);
  settleAll(orderId);
  assert.equal(blockIfIdle(db, orderId, "nothing was done"), true);
});

test("orders-34 an order that is not open stays as it is", (t) => {
  const { db, order, settleAll } = project(t);
  const ends = {
    blocked: (id: string) => void blockOrder(db, id, "stuck"),
    merged: (id: string) => void setMerged(db, id, "c"),
    cancelled: (id: string) => void cancelOrder(db, id),
  };
  for (const [state, end] of Object.entries(ends)) {
    const { orderId } = order(state);
    end(orderId);
    settleAll(orderId);
    const before = orderById(db, orderId);
    assert.equal(blockIfIdle(db, orderId, "nothing was done"), false);
    assert.deepEqual(orderById(db, orderId), before);
    assert.equal(before.state, state);
  }
});

// orders-35: the refusals at the owner's merge are proved in test/unit/owner-revision.test.ts.

test("orders-35 the owner's input reopens an order that is blocked for any other reason, and is its next event", (t) => {
  const { db, order, direct, settleAll, unsettled } = project(t);
  const blocks: ((orderId: string, slug: string) => unknown)[] = [
    (orderId) => blockOrder(db, orderId, "stuck"),
    (orderId) => blockOrder(db, orderId, "a fault", { action: { kind: "fix" } }),
    (orderId) => blockOrder(db, orderId, "foreman failed", { action: { kind: "fix" } }, "foreman_run"),
    (_, slug) => settleNotStarted(db, direct(slug), "no sign-in"),
  ];
  for (const [i, block] of blocks.entries()) {
    const slug = `s${i}`;
    const { orderId } = order(slug);
    block(orderId, slug);
    settleAll(orderId);
    assert.equal(orderById(db, orderId).state, "blocked");
    // Also a blank one, which only the owner's merge refuses.
    const eventId = addInput(db, orderId, i ? "Go on." : " ");
    const { state, reason } = orderById(db, orderId);
    assert.deepEqual([state, reason, unsettled(orderId)], ["open", null, [eventId]]);
    const names = outboxAfter(db, 0).events.filter(({ data }) => data.id === orderId).map(({ name }) => name);
    assert.equal(names.at(-1), "order.reopened");
  }
});

test("orders-35 at an owner gate only a valid answer reopens the order, and any other input changes nothing", async (t) => {
  for (const answer of ["ship", "redo"]) {
    const l = laned(t, {}, { lane: "ui" });
    l.reviewed();
    await l.wake();
    const code = l.code()!;
    assert.equal(orderById(l.db, l.orderId).state, "blocked");
    const before = l.rows();
    for (const text of ["Go on.", " ", answer, `${answer} 000000`, `maybe ${code}`]) {
      assert.throws(() => addInput(l.db, l.orderId, text), /waits at its owner gate, and nothing was recorded/, text);
      assert.deepEqual(l.rows(), before);
    }
    const eventId = addInput(l.db, l.orderId, `${answer} ${code}\nMove the button.`);
    assert.deepEqual([orderById(l.db, l.orderId).state, l.unsettled(l.orderId)], ["open", [eventId]]);
  }
});

test("orders-35 a merged or cancelled order is not reopened", (t) => {
  const { db, order, all } = project(t);
  const merged = order("merged").orderId;
  const cancelled = order("cancelled").orderId;
  setMerged(db, merged, "c");
  cancelOrder(db, cancelled);
  for (const [orderId, state] of [[merged, "merged"], [cancelled, "cancelled"]] as const) {
    const before = all("SELECT * FROM events");
    assert.throws(() => addInput(db, orderId, "Go on."), new RegExp(`is ${state}`));
    assert.deepEqual([orderById(db, orderId).state, all("SELECT * FROM events")], [state, before]);
  }
});

// orders-36

const lateEnds: [result: string, ends: (p: Project, id: string, orderId: string) => void][] = [
  ["lost", ({ db }, id) => assert.equal(settleLost(db, id), true)],
  ["not_started", ({ db }, id) => assert.equal(setNotStarted(db, id, "no terminal"), true)],
  ["stopped", ({ db }, id, orderId) => {
    holdOrder(db, orderId, "owner");
    assert.equal(settleStopped(db, id), true);
  }],
];
/** Reports as the wrapper does. */
const reports = ({ db }: Project, id: string) => {
  const taken = recordResult(db, id, { result: "reported", outcome: "done", summary: "Did it.", changedLines: 1, endedAt: at() });
  finishAttempt(db, id, true);
  return taken;
};
for (const [result, ends] of lateEnds) {
  test(`orders-36 an attempt that ended as ${result} keeps that when its wrapper reports late`, (t) => {
    const p = project(t);
    const { orderId, eventId } = p.withTask("a");
    const id = p.started(orderId, eventId);
    ends(p, id, orderId);
    const records = () => ["orders", "tasks", "attempts", "events", "outbox"].map((table) => p.all(`SELECT * FROM ${table}`));
    const before = records();
    assert.equal(reports(p, id), false);
    assert.deepEqual(records(), before);
    assert.deepEqual(p.all("SELECT result FROM attempts"), [{ result }]);
  });
}

test("orders-36 the report of an attempt that has not ended is taken", (t) => {
  const p = project(t);
  const { orderId, eventId } = p.withTask("a");
  const id = p.started(orderId, eventId);
  assert.equal(reports(p, id), true);
  assert.deepEqual(p.all("SELECT result, outcome FROM attempts"), [{ result: "reported", outcome: "done" }]);
  assert.deepEqual(p.all("SELECT state FROM tasks"), [{ state: "passed" }]);
  assert.ok(p.unsettled(orderId).includes(`ended:${id}`));
});

// orders-37

/** The attempt was not charged: a task that may have one attempt gets another. */
function uncharged(p: Pick<Project, "db" | "started" | "all">, orderId: string, id: string) {
  assert.deepEqual(p.all("SELECT result FROM attempts WHERE attempt_id = ?", id), [{ result: "not_started" }]);
  p.started(orderId, addInput(p.db, orderId, "Go on."), { attempts: 1, fromQueue: true });
}

test("orders-37 an attempt whose agent never began a turn blocks its order for the owner, and is not charged", async (t) => {
  // Its wrapper says so, or was lost and had left word.
  for (const lost of [false, true]) {
    const p = project(t);
    const { orderId, eventId } = p.withTask("a");
    const id = p.started(orderId, eventId);
    p.settleAll(orderId);
    if (lost) {
      setTerminal(p.db, id, "t1");
      setPreTurn(p.db, id, "it waited at a prompt");
      assert.deepEqual(await p.reconciled(), []);
    } else {
      assert.deepEqual(settleNotStarted(p.db, id, "it waited at a prompt"), { newlyBlocked: p.repo });
    }
    const { state, reason } = orderById(p.db, orderId);
    assert.deepEqual([state, reason], ["blocked", "it waited at a prompt"]);
    assert.equal(blockFacts(p.db, orderId).cause, "not_started");
    assert.deepEqual([p.unsettled(orderId), p.queued()], [[], []]);
    uncharged(p, orderId, id);
  }
});

test("orders-37 an attempt that is lost after a turn began is charged, and goes to the foreman", async (t) => {
  const p = project(t);
  const { orderId, eventId } = p.withTask("a");
  const id = p.started(orderId, eventId);
  p.settleAll(orderId);
  setTerminal(p.db, id, "t1");
  setPreTurn(p.db, id, "it waited at a prompt");
  setPreTurn(p.db, id, null);
  assert.deepEqual(await p.reconciled(), [`wake-run ${orderId}`]);
  assert.deepEqual([orderById(p.db, orderId).state, p.unsettled(orderId)], ["open", [`ended:${id}`]]);
  assert.deepEqual(p.all("SELECT result FROM attempts"), [{ result: "lost" }]);
  assert.deepEqual(p.start(orderId, `ended:${id}`, { attempts: 1 }), { refused: "task 1 has no attempts left" });
});

test("orders-37 an attempt that a wake cannot launch blocks its order, and is not charged", async (t) => {
  const l = plain(t);
  addTask(l.db, l.orderId, { role: "implementer", brief: "b", checks: ["gone"] });
  foremanCalls(["start_attempt", { task: 1 }]);
  await l.wake();
  const { state, reason } = orderById(l.db, l.orderId);
  assert.equal(state, "blocked");
  assert.match(reason!, /check "gone" of this task is no longer declared/);
  assert.equal(blockFacts(l.db, l.orderId).cause, "not_started");
  const [attempt, ...more] = l.all("SELECT attempt_id FROM attempts");
  assert.deepEqual(more, []);
  uncharged(l, l.orderId, attempt!.attempt_id as string);
});

test("orders-37 an attempt that the allowance puts back before its launch is queued again, and its order stays open", (t) => {
  for (const level of ["hold", "open"] as const) {
    const p = project(t);
    const { orderId, eventId } = p.withTask("a");
    const id = p.started(orderId, eventId);
    p.settleAll(orderId);
    const why = recheckClaim(p.db, id, { key: "personal", level, reason: "the allowance is used up" });
    assert.equal(orderById(p.db, orderId).state, "open");
    if (level === "open") {
      assert.deepEqual([why, p.queued(), p.all("SELECT result FROM attempts")], [undefined, [], [{ result: "running" }]]);
      continue;
    }
    assert.deepEqual([why, p.queued()], ["the allowance is used up", [`${orderId}#1`]]);
    p.db.prepare("DELETE FROM queued_starts").run();
    uncharged(p, orderId, id);
  }
});

// orders-38

test("orders-38 a check may not run `churn full-check`, and anyone else may", async (t) => {
  const l = laned(t, { ...none, checks: { unit: {} } }, { lane: null, change: { "src/a.txt": "a" } });
  l.work(["unit"]);
  await l.merge();
  assert.deepEqual(l.checks(), ["unit"]);
  // The mark that a check has, from the environment of a real one.
  const mark = checkEnvs.at(-1)!.CHURN_CHECK;
  assert.ok(mark);
  for (const args of [["full-check", "main"], ["full-check-run", "run"]]) {
    l.git.ran = [];
    printed.length = 0;
    process.env.CHURN_CHECK = mark;
    try {
      assert.equal(await churn(t, l.repo, ...args), 1);
    } finally {
      delete process.env.CHURN_CHECK;
    }
    assert.deepEqual([printed, l.git.ran], [["a check may not run `churn full-check`"], []]);
  }
  assert.equal(await churn(t, l.repo, "full-check", "main"), 0, printed.join("\n"));
  assert.deepEqual(l.checks(), ["unit"]);
});

// orders-39

test("orders-39 the foreman adds a task only for a role that may have one", async (t) => {
  const l = plain(t);
  const refused = ["foreman", "curator", "nobody", "toString"];
  const answers = foremanCalls(
    ...refused.map((role): [string, object] => ["add_task", { role, brief: "b" }]),
    ["add_task", { role: "implementer", brief: "b" }],
  );
  await l.wake();
  for (const [i, role] of refused.entries()) {
    assert.ok(answers[i]!.startsWith(`refused: "${role}" is not a role that may have a task; the roles are: `), answers[i]);
  }
  assert.equal(answers.at(-1), "added task 1 for the implementer");
  assert.deepEqual(l.all("SELECT role FROM tasks"), [{ role: "implementer" }]);
});

test("orders-39 the first task of a lane's order is at the entry stage, and a later one may be at another", async (t) => {
  const l = laned(t);
  const write = { role: "spiker", brief: "b", stage: "write" };
  const first = foremanCalls(["add_task", write], ["add_task", { role: "planner", brief: "b" }]);
  await l.wake();
  assert.deepEqual(first, [
    'refused: the first task of lane "docs" is at its entry stage "plan"', "added task 1 for the planner",
  ]);
  addInput(l.db, l.orderId, "Go on.");
  const second = foremanCalls(["add_task", write]);
  await l.wake();
  assert.deepEqual(second, ["added task 2 for the spiker"]);
  assert.deepEqual(l.all("SELECT stage FROM tasks ORDER BY n"), [{ stage: "plan" }, { stage: "write" }]);
});

// orders-40

test("orders-40 a run of pi is killed when it passes its time limit, and not before", async (t) => {
  const { dir } = project(t);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const tick = (ms: number) => t.mock.timers.tick(ms);
  const run = (limitMs: number) => spawnPi([], { cwd: join(dir, "cwd"), runs: join(dir, "runs"), env: {}, limitMs });

  const late = openPi("Not done.");
  const failed = assert.rejects(run(120_000), /pi was ended by SIGKILL; a run has 2 minutes/);
  await late.begun;
  tick(119_999);
  assert.deepEqual(late.signals, []);
  tick(1);
  assert.deepEqual(late.signals, ["SIGKILL"]);
  await failed;

  const inTime = openPi("Done.");
  const passed = run(120_000);
  await inTime.begun;
  tick(119_999);
  inTime.ends();
  assert.equal((await passed).content[0].text, "Done.");
  tick(120_000);
  assert.deepEqual(inTime.signals, []);
});

test("orders-40 the foreman has 3 minutes", async (t) => {
  const l = plain(t);
  await l.wake();
  const { context } = l.asked[0]!;
  const { definition } = await loadFactory(l.repo);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const run = () => runPi(definition.roles[definition.foreman]!, context, l.paths, "Decide.");

  const late = openPi("Not done.");
  const failed = assert.rejects(run(), /a run has 3 minutes/);
  await late.begun;
  t.mock.timers.tick(179_999);
  assert.deepEqual(late.signals, []);
  t.mock.timers.tick(1);
  assert.deepEqual(late.signals, ["SIGKILL"]);
  await failed;

  const inTime = openPi("I added a task.");
  const said = run();
  await inTime.begun;
  t.mock.timers.tick(179_999);
  inTime.ends();
  assert.equal(await said, "I added a task.");
  assert.deepEqual(inTime.signals, []);
});

// orders-41

const oldHome = { lanes: { docs: docsLane({ checks: { links: { run: "links-old" }, extra: {} } }) } };
const newHome = { lanes: { docs: docsLane({ checks: { links: { run: "links-new" }, extra: {} } }) } };
const recordAt = (runDir: string) => JSON.parse(readFileSync(join(runDir, "attempt.json"), "utf8"));

test("orders-41 an order keeps the home commit that was approved when it was made, and a new one gets the new commit", async (t) => {
  const l = laned(t, oldHome, { home: true });
  const make = async (slug: string) => {
    await order({ title: slug, goalFile: textFile(l.dir, "Do it."), repo: l.repo, slug, direct: true, lane: "docs" });
    const requestId = draftedOrder(l.db, l.repo);
    const [handed] = await handInDraft(l.paths, l.db, requestId, { lane: "docs", wake: () => undefined });
    return [`t/${slug}`, handed!.orderId];
  };
  const pins = (ids: string[]) => ids.map((id) => orderById(l.db, id).homeCommit);
  const first = l.git.at("home");
  const early = await make("early");
  assert.deepEqual(pins(early), [first, first]);
  const second = l.approveHome(newHome);
  assert.notEqual(second, first);
  const late = await make("late");
  assert.deepEqual([pins(early), pins(late)], [[first, first], [second, second]]);
});

test("orders-41 a start, its retry and their named checks use the order's home commit after another is approved", async (t) => {
  const l = laned(t, oldHome, { home: true });
  const pin = l.git.at("home");
  l.work([], "planner");
  assert.notEqual(l.approveHome(newHome), pin);

  const uses = async () => {
    const runDir = l.newestRun();
    const { homeCommit, checks } = recordAt(runDir);
    assert.deepEqual([homeCommit, checks.map(({ run }: { run: string }) => run)], [pin, ["links-old"]]);
    l.git.ran = [];
    Object.assign(process.env, { CHURN_ATTEMPT: runDir, CHURN_CHECK_ENV: "{}" });
    try {
      assert.equal(await exitCode(() => check("links")), 0, printed.join("\n"));
    } finally {
      for (const name of ["CHURN_ATTEMPT", "CHURN_CHECK_ENV"]) delete process.env[name];
    }
    assert.deepEqual(l.checks(), ["links-old"]);
    return l.all("SELECT attempt_id FROM attempts ORDER BY rowid DESC LIMIT 1")[0]!.attempt_id as string;
  };
  foremanCalls(["add_task", { role: "spiker", brief: "b", stage: "write" }], ["start_attempt", { task: 2 }]);
  await l.wake();
  const id = await uses();
  recordResult(l.db, id, { result: "reported", outcome: "failed", changedLines: 0, endedAt: at() });
  finishAttempt(l.db, id, false);

  foremanCalls(["start_attempt", { task: 2 }]);
  await l.wake();
  assert.notEqual(await uses(), id);
  assert.deepEqual(l.all("SELECT DISTINCT home_commit FROM attempts"), [{ home_commit: pin }]);
});

test("orders-41 `churn start` uses the home commit of an order that is there, and the new one for a new order", async (t) => {
  const l = laned(t, oldHome, { home: true });
  const pin = l.git.at("home");
  const approved = l.approveHome(newHome);
  l.git.refs.set("churn/new", l.first);
  for (const [slug, commit, run] of [["a", pin, "links-old"], ["new", approved, "links-new"]] as const) {
    await start({ order: slug, role: "spiker", brief: textFile(l.dir, "Do it."), repo: l.repo, lane: "docs" });
    const [row] = l.all("SELECT run_dir, home_commit FROM attempts WHERE order_id = ?", `t/${slug}`);
    const { homeCommit, checks } = recordAt(row!.run_dir as string);
    assert.deepEqual([row!.home_commit, homeCommit, checks[0].run], [commit, commit, run]);
  }
});

// orders-42: which account a tree allows is proved in packages/definition/test/unit/user-config.test.ts.

/** `t/a` and two requests on an installation with a side, and the ways in which it does not admit their repository. */
function sided(t: TestContext) {
  const l = laned(t);
  const admitted = {
    side: "personal", accounts: { personal: { piSignInDir: signIn(l.dir) }, other: {} }, factories: [{ path: l.repo }],
    trees: [{ path: l.dir, accounts: ["personal"] }],
  };
  const admit = () => {
    writeFileSync(join(l.repo, factoryFile), yaml({}));
    l.configure(admitted);
  };
  admit();
  const unnamed = JSON.parse(yaml({}));
  delete unnamed["x-churn"].account;
  const withdrawals: [kind: string, withdraw: () => void][] = [
    ["unregistered", () => l.configure({ ...admitted, factories: [] })],
    ["outside_trees", () => l.configure({ ...admitted, trees: [] })],
    ["account_excluded", () => l.configure({ ...admitted, trees: [{ path: l.dir, accounts: ["other"] }] })],
    ["unknown_account", () => l.configure({ ...admitted, accounts: { other: {} }, trees: [{ path: l.dir, accounts: ["other"] }] })],
    ["no_account", () => writeFileSync(join(l.repo, factoryFile), JSON.stringify(unnamed))],
  ];
  return { ...l, admit, admitted, withdrawals };
}
const refusedAs = (kind: string) => (error: unknown) => error instanceof AdmissionError && error.refusal.kind === kind;

test("orders-42 every command on a repository that is not admitted is refused and writes nothing", async (t) => {
  const l = sided(t);
  const { orderId, repo } = l;
  const file = textFile(l.dir, "Go on.");
  addTask(l.db, orderId, { role: "planner", brief: "b", checks: [] });
  const drafted = draftedOrder(l.db, repo);
  const running = createRequest(l.db, { repo, text: "Say more." });
  const commands: Record<string, () => Promise<unknown>> = {
    say: () => say(orderId, file),
    hold: () => hold(orderId),
    release: () => release(orderId),
    cancel: () => cancel(orderId, { yes: true }),
    retire: () => retire(orderId, 1, "superseded"),
    wake: () => wake(orderId),
    wakeRun: () => wakeRun(orderId),
    merge: () => merge(orderId),
    mergeRun: () => mergeRun(orderId, "owner"),
    order: () => order({ title: "New", goalFile: file, repo, direct: true, lane: "docs" }),
    start: () => start({ order: "a", role: "planner", brief: file, repo }),
    leadRun: () => leadRun(repo),
    curateNew: () => curateNew({ textFile: file, repo }),
    curateAnswer: () => curateAnswer(drafted, file),
    curateHandIn: () => curateHandIn(drafted, { lane: "docs" }),
    curateDiscard: () => curateDiscard(drafted),
    curateRun: () => curateRun(running),
  };
  // SQLite's own files come and go with each connection.
  const files = () => readdirSync(join(l.dir, "state"), { recursive: true, encoding: "utf8" })
    .filter((path) => !basename(path).includes(".sqlite")).sort();
  const before = [l.rows(), files()];
  for (const [kind, withdraw] of l.withdrawals) {
    l.admit();
    withdraw();
    for (const [name, command] of Object.entries(commands)) {
      await assert.rejects(command(), refusedAs(kind), `${name}, ${kind}`);
      assert.deepEqual([l.rows(), files()], before, `${name}, ${kind}`);
    }
  }
  assert.deepEqual(l.asked, []);

  // The same commands work once it is admitted.
  l.admit();
  await hold(orderId);
  await release(orderId);
  await say(orderId, file);
  await curateHandIn(drafted, { lane: "docs" });
  assert.equal(requestById(l.db, drafted).state, "handed_in");
  assert.equal(l.unsettled(orderId).length, 2);
});

test("orders-42 without a side, a command acts on a repository that is not registered", async (t) => {
  const l = sided(t);
  l.configure({ factories: [], trees: [] });
  await hold(l.orderId);
  assert.equal(l.all("SELECT 1 FROM holds").length, 1);
});

test("orders-42 a running attempt may act only while its repository and its worktree are admitted", async (t) => {
  const l = sided(t);
  const attempt = { repo: l.repo, worktree: l.git.worktree, account: "personal" };
  await assertAttemptAdmitted(attempt);
  await assert.rejects(assertAttemptAdmitted({ ...attempt, worktree: "/elsewhere/repo.a" }), refusedAs("outside_trees"));
  for (const [kind, withdraw] of l.withdrawals) {
    l.admit();
    withdraw();
    await assert.rejects(assertAttemptAdmitted(attempt), refusedAs(kind), kind);
  }
});

test("orders-42 a reconcile settles a dead attempt of a repository that is not admitted, and wakes nothing for it", async (t) => {
  for (const admitted of [false, true]) {
    const l = sided(t);
    const id = l.direct("a", "planner");
    setTerminal(l.db, id, "t1");
    l.settleAll(l.orderId);
    if (!admitted) l.configure({ ...l.admitted, factories: [] });
    assert.deepEqual(await l.reconciled(), admitted ? [`wake-run ${l.orderId}`] : []);
    assert.deepEqual(l.all("SELECT result FROM attempts"), [{ result: "lost" }]);
    assert.deepEqual(l.unsettled(l.orderId), [`ended:${id}`]);
  }
});

// orders-43

type Granted = Awaited<ReturnType<typeof granted>>;
const scoped = (path: string) => ({ scope: { change: [], add: ["src/a.ts", path], leave: [] } });
const laneEdit: Partial<OrderDraft> = {
  lane_definition: {
    operation: "add", lane: "research", goal: "Answer questions.",
    stages: [{ id: "study", role: "builder", purpose: "Find the answer.", checks: [] }], new_roles: [], checks: [], approvals: [],
  },
};
const misfits: [what: string, why: RegExp, draft: (l: Granted) => string, options?: { lanes?: boolean; concurrent?: number }][] = [
  ["of the owner's own request", /a grant hands in external requests only/, (l) => l.drafted({}, "owner")],
  ["with an outcome that is no criterion", /Remove every outcome that is not one of the approved criteria/, (l) =>
    l.drafted({ outcome: [{ id: "o1", text: "An error has a name." }, { id: "o2", text: "It is faster." }] })],
  ["without the grant's criterion", /Add an outcome that is this approved criterion/, (l) => l.drafted({ outcome: [] })],
  ["with another proof than the criterion's", /is proved by inspect, not by test/, (l) =>
    l.drafted({ acceptance: [{ outcome: "o1", check: "inspect", where: "src/a.ts", shows: "the name" }] })],
  ["that changes a path outside the grant's", /docs\/a\.md is outside the grant's paths/, (l) => l.drafted(scoped("docs/a.md"))],
  ["that changes a path that the grant leaves out", /src\/keep\/a\.ts is outside the grant's paths/, (l) =>
    l.drafted(scoped("src/keep/a.ts"))],
  ["that changes a protected path inside the grant's", /src\/locked\/a\.ts is a protected path/, (l) =>
    l.drafted(scoped("src/locked/a.ts"))],
  ["that makes more orders than the grant allows at once", /makes 2 work orders, and the grant has room for 1/, (l) =>
    l.drafted(fittingFeature), { concurrent: 1 }],
  ["that makes more orders than other work of the grant leaves room for", /makes 2 work orders, and the grant has room for 1/, (l) => {
    l.link(l.orderId, "order");
    return l.drafted(fittingFeature);
  }],
  ["that rests on a taken default", /rests on a default that the owner has not seen/, (l) => {
    const requestId = l.drafted();
    storeTakenDefaults(l.db, requestId, [{} as Parameters<typeof storeTakenDefaults>[2][number]]);
    return requestId;
  }],
  ["of a lane definition", /changes a lane definition, which only the owner hands in/, (l) => l.drafted(laneEdit)],
  ["that fits, in a factory with lanes", /declares lanes, and a grant chooses none/, (l) => l.drafted(), { lanes: true }],
];
for (const [what, why, draft, options] of misfits) {
  test(`orders-43 a grant hands in no draft ${what}`, async (t) => {
    const l = await granted(t, options);
    const requestId = draft(l);
    await assert.rejects(l.handIn(requestId), (error) => {
      assert.ok(error instanceof DelegationError, String(error));
      assert.equal(error.code, "ineligible");
      assert.match(error.message, why);
      return true;
    });
    assert.deepEqual([l.made(), l.woken, requestById(l.db, requestId).state], [[], [], "drafted"]);
  });
}

test("orders-43 a grant hands in the draft of an external request that fits it, and its orders are the grant's", async (t) => {
  for (const [draft, count] of [[{}, 1], [fittingFeature, 2]] as const) {
    const l = await granted(t);
    const requestId = l.drafted(draft);
    const { orders } = await l.handIn(requestId);
    const ids = orders.map((made) => made.order);
    assert.equal(ids.length, count);
    assert.deepEqual([l.made(), l.woken, requestById(l.db, requestId).state], [ids, ids, "handed_in"]);
    const linked = l.all("SELECT subject_id AS id FROM delegated_work WHERE kind = 'order' AND grant_id = ? ORDER BY rowid", l.grantId);
    assert.deepEqual(linked.map(({ id }) => id), ids);
  }
});

// orders-44

const isCode = (code: string) => (error: unknown) => error instanceof DelegationError && error.code === code;
/** Submits new work under the grant at this time, and says whether that was done. */
function submits({ db, authority, grantId }: Granted, now?: Date) {
  let done = false;
  const operation = {
    id: randomUUID(), grantId, actor: "assistant", action: "submit", target: randomUUID(), revision: null, input: null,
  } as const;
  try {
    act(db, operation, authority, () => (done = true), now);
  } catch (error) {
    assert.ok(error instanceof DelegationError, String(error));
    return error.code;
  }
  return done;
}

const grantEnds: Record<string, (l: Granted) => void> = {
  paused: ({ db, authority, grantId }) => void pauseGrant(db, authority, "pause", grantId),
  revoked: ({ db, authority, grantId }) => void revokeGrant(db, authority, "revoke", grantId),
  expired: ({ db }) => void db.prepare("UPDATE grants SET expires_at = ?").run(new Date(Date.now() - 1000).toISOString()),
};
for (const [state, end] of Object.entries(grantEnds)) {
  test(`orders-44 a ${state} grant submits, hands in and launches nothing, and its order asks no foreman`, async (t) => {
    const l = await granted(t);
    l.link(l.orderId, "order");
    const requestId = l.drafted();
    const launch = () =>
      beginLaunch(l.db, { launchId: randomUUID(), subjectId: l.orderId, kind: "worker" }, l.authority, { bound: undefined });
    assert.equal(launch(), undefined);
    assert.equal(liveGrant(l.db, l.grantId, l.authority).state, "active");

    end(l);
    assert.equal(submits(l), state);
    assert.throws(launch, isCode(state));
    await assert.rejects(l.handIn(requestId), isCode(state));
    assert.deepEqual([l.made(), l.woken, requestById(l.db, requestId).state], [[], [], "drafted"]);
    await l.wake();
    assert.deepEqual([l.asked.length, orderById(l.db, l.orderId).state, blockFacts(l.db, l.orderId).cause], [0, "blocked", "grant"]);

    if (state !== "paused") return;
    resumeGrant(l.db, l.authority, "resume", l.grantId);
    assert.equal(launch(), undefined);
    assert.equal((await l.handIn(requestId)).orders.length, 1);
  });
}

test("orders-44 a live grant lets work start, and its order asks the foreman", async (t) => {
  const l = await granted(t);
  l.link(l.orderId, "order");
  assert.equal(submits(l), true);
  await l.wake();
  assert.equal(l.asked.length, 1);
});

test("orders-44 a grant whose expiry was seen stays expired when the clock goes back", async (t) => {
  const seen: ((l: Granted, now: Date) => void)[] = [
    ({ db, grantId, authority }, now) => assert.throws(() => liveGrant(db, grantId, authority, { now }), isCode("expired")),
    // The refusal rolls its own transaction back.
    (l, now) => assert.equal(submits(l, now), "expired"),
  ];
  for (const see of seen) {
    const l = await granted(t);
    const expiry = new Date(l.expiresAt);
    const before = new Date(expiry.getTime() - 1);
    assert.equal(submits(l, before), true);
    see(l, expiry);
    assert.equal(submits(l, before), "expired");
    assert.throws(() => liveGrant(l.db, l.grantId, l.authority, { now: before }), isCode("expired"));
  }
});

// orders-45

/** A repository whose blocked order `t/x` is in the shared database, beside a busy repository. */
function shared(t: TestContext) {
  const own = project(t);
  const { repo, dir } = own;
  const db = openDb(statePaths(process.env).db);
  t.after(() => db.close());
  const claim = (of: string, factory: string, slug: string) => {
    const claimed = claimAttempt(db, {
      factory, repo: of, slug, title: slug, goal: "g", definitionHash: "h", role: "implementer", checks: [], minutes: 1,
      lastRunDir: 0, runDir: (id) => join(dir, id),
    });
    assert.ok("attemptId" in claimed);
    return claimed.attemptId;
  };
  const { orderId } = createOrder(db, {
    factory: "t", repo, slug: "x", title: "x", goal: "g", direct: true, definitionHash: "h",
  });
  blockOrder(db, orderId, "stuck");
  claim("/other", "o", "busy");
  claimRun(db, { repo: "/other", source: "manual", commit: "c", start: newPid });
  const requestId = createRequest(db, { repo, text: "Say more." });
  const ended = newPid();
  setRunner(db, requestId, ended);
  live.delete(ended);
  const records = () => ["orders", "tasks", "attempts", "events", "requests", "merges", "test_line", "full_check_runs"]
    .map((table) => db.prepare(`SELECT * FROM ${table}`).all().map((row) => ({ ...row })));
  return { db, repo, orderId, requestId, claim, records, own };
}
type Shared = ReturnType<typeof shared>;

/** What keeps the records, why the move is refused, and what ends it. Each gives back how it ends. */
const keeps: [what: string, why: RegExp, begin: (s: Shared) => () => void][] = [
  ["an open order", /work order t\/x is open/, ({ db, orderId }) => {
    addInput(db, orderId, "Go on.");
    return () => void blockOrder(db, orderId, "stuck");
  }],
  ["a running task", /task t\/x#1 is running/, ({ db, repo, orderId, claim }) => {
    addInput(db, orderId, "Go on.");
    const id = claim(repo, "t", "x");
    blockOrder(db, orderId, "stuck");
    return () => finishAttempt(db, id, false);
  }],
  ...([["a merge", true], ["a merge that was killed", false]] as const).map(([what, lives]): typeof keeps[number] =>
    [what, /work order t\/x has a merge that has not ended/, ({ db, orderId }) => {
      const pid = newPid();
      assert.equal(addMerge(db, orderId, "owner", () => pid, { leftover: true }), undefined);
      if (!lives) live.delete(pid);
      return () => {
        live.delete(pid);
        removeMerge(db, orderId, pid);
      };
    }]),
  ["a turn in the test line", /work order t\/x is in the test line/, ({ db, repo, orderId }) => {
    const pid = newPid();
    joinLine(db, { orderId, repo, pid });
    return () => void live.delete(pid);
  }],
  ["a live full run", /a full run of c0ffee is under way/, ({ db, repo }) => {
    const pid = newPid();
    claimRun(db, { repo, source: "manual", commit: "c0ffee", start: () => pid });
    return () => void live.delete(pid);
  }],
  ["a curator run", /the curator is running on request/, ({ db, requestId }) => {
    const pid = newPid();
    setRunner(db, requestId, pid);
    return () => void live.delete(pid);
  }],
];
for (const [what, why, begin] of keeps) {
  test(`orders-45 a repository's records do not move while it has ${what}, and move once that has ended`, async (t) => {
    const s = shared(t);
    const end = begin(s);
    const before = s.records();
    await assert.rejects(moveState(s.repo), why);
    assert.deepEqual(s.records(), before);
    assert.deepEqual(recordsOf(s.own.db, s.repo), { orders: [], requests: [] });

    end();
    await moveState(s.repo);
    assert.deepEqual(recordsOf(s.db, s.repo), { orders: [], requests: [] });
    const { orders, requests } = recordsOf(s.own.db, s.repo);
    assert.deepEqual([orders.map(({ orderId }) => orderId), requests], [[s.orderId], [s.requestId]]);
    // What runs for another repository neither keeps these records nor goes with them.
    assert.equal(recordsOf(s.db, "/other").orders.length, 1);
  });
}
