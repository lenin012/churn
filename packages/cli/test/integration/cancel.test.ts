// What `cancelOrder` removes and keeps, and `churn cancel`. A cancelled order is never revived.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { statePaths } from "@churn/journal";
import {
  addMerge, addReviewedTask, addTask, blockOrder, cancelOrder, cancelTargets, claimAttempt, claimLeadRun, claimTask,
  createOrder, createRequest, type Db, handIn, holdOrder, openDb, orderById, orderHistory, pendingStops, queueDigest,
  queuedCandidates, recordTables, releasedOrders, rosterRows, setLeadWaits, setMerged, settleStopped, unhandledOrders,
} from "../../src/db.ts";
import { reconcile } from "../../src/reconcile.ts";
import { roster } from "../../src/roster.ts";
import {
  hc, HOME, makeRepo, PROJECT_STATE_DIR, processes, repo, root, CHURN_STATE_DIR, churn, TEST_LIMIT_MS, terminals, until,
} from "../env.ts";
import { type Call, fakeModel } from "../fake.ts";
import { foremanFactory } from "../foreman-factory.ts";
import { exited, waking } from "../wait-state.ts";

makeRepo(foremanFactory());
const model = await fakeModel(CHURN_STATE_DIR!, HOME!);

function withDb<T>(run: (db: Db) => T): T {
  const db = openDb(join(PROJECT_STATE_DIR, "churn.sqlite"));
  try {
    return run(db);
  } finally {
    db.close();
  }
}

/** A new order that is then cancelled, with its first event unsettled. */
const cancelled = (slug: string) =>
  withDb((db) => {
    const made = createOrder(db, {
      factory: "t", repo, slug, title: slug, goal: "g", direct: true, definitionHash: "h",
    });
    db.prepare("UPDATE orders SET state = 'cancelled' WHERE order_id = ?").run(made.orderId);
    return made;
  });

const rows = (sql: string) => withDb((db) => db.prepare(sql).all().map((row) => ({ ...row })));
const work = () => [rows("SELECT * FROM tasks"), rows("SELECT * FROM attempts")];

test("a cancelled order is not blocked", () => {
  const { orderId } = cancelled("cancel-block");
  const state = () => [withDb((db) => orderById(db, orderId)), rows("SELECT * FROM outbox")];
  const before = state();

  assert.equal(withDb((db) => blockOrder(db, orderId, "stuck")), false);
  assert.deepEqual(state(), before);
});

test("a cancelled order takes no task and no attempt", () => {
  const { orderId } = cancelled("cancel-work");
  const before = work();
  const task = { role: "implementer", brief: "b", checks: [] };
  const refused = { message: `work order ${orderId} is cancelled` };

  assert.throws(() => withDb((db) => addTask(db, orderId, task)), refused);
  assert.throws(
    () => withDb((db) => addReviewedTask(db, orderId, task, { reviewRole: "reviewer", eventId: "e" })),
    refused,
  );
  assert.throws(
    () =>
      withDb((db) =>
        claimAttempt(db, {
          factory: "t", repo, slug: "cancel-work", title: "t", goal: "g", definitionHash: "h", role: "implementer",
          checks: [], eventId: "new", minutes: 1, lastRunDir: 0, runDir: (id) => join(root, id),
        }),
      ),
    refused,
  );
  assert.deepEqual(work(), before);
});

test("a wake settles a cancelled order's events without asking the foreman", () => {
  const { orderId } = cancelled("cancel-wake");

  const result = churn(["wake-run", orderId]);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(rows("SELECT 1 FROM events WHERE order_id = 't/cancel-wake' AND settled_at IS NULL"), []);
  assert.equal(model.prompts["cancel-wake"], undefined);
  assert.deepEqual(rows("SELECT 1 FROM attempts WHERE order_id = 't/cancel-wake'"), []);
});

/** A database of its own, so that one test's orders are not among another's. */
function store(name: string) {
  const db = openDb(join(root, `${name}.sqlite`));
  const make = (slug: string, extra: Partial<Parameters<typeof createOrder>[1]> = {}) =>
    createOrder(db, { factory: "t", repo, slug, title: slug, goal: "g", direct: true, definitionHash: "h", ...extra });
  const claim = (orderId: string, eventId: string, workers = 9) =>
    claimTask(db, {
      orderId, n: 1, eventId, starterPid: process.pid, attempts: 1, workers,
      minutes: { implementer: 1 }, lastRunDir: () => 0, runDir: (id) => join(root, id),
    });
  const withTask = (slug: string, extra: Parameters<typeof make>[1] = {}) => {
    const made = make(slug, extra);
    addTask(db, made.orderId, { role: "implementer", brief: "b", checks: [] });
    return made;
  };
  const run = (orderId: string, eventId: string) => {
    const claimed = claim(orderId, eventId);
    assert.ok("attemptId" in claimed, JSON.stringify(claimed));
    return claimed.attemptId;
  };
  const all = (sql: string, ...values: string[]) => db.prepare(sql).all(...values).map((row) => ({ ...row }));
  return { db, make, withTask, claim, run, all };
}

const ids = (orders: { orderId: string }[]) => orders.map((order) => order.orderId);
const leadWait = (order: string, ...waitsFor: string[]) => ({ order, waitsFor, reason: "why" });

test("cancelling an unstarted order removes its own records, and no wake selects it", () => {
  const { db, make, withTask, claim, all } = store("unstarted");
  const other = make("other").orderId;
  const queued = withTask("queued");
  const held = withTask("held");
  const waiting = withTask("waiting", { dependsOn: [other] });
  assert.deepEqual(claim(queued.orderId, queued.eventId, 0), { queued: true });
  assert.deepEqual(claim(held.orderId, held.eventId, 0), { queued: true });
  holdOrder(db, held.orderId, "ann", other);
  assert.deepEqual(claim(waiting.orderId, waiting.eventId), { queued: true });

  for (const { orderId } of [queued, held, waiting]) {
    const result = cancelOrder(db, orderId);
    assert.deepEqual([result.stopped, result.woken, result.waiting], [[], [], []]);
    assert.deepEqual(
      all("SELECT state, reason, owner_action FROM orders WHERE order_id = ?", orderId),
      [{ state: "cancelled", reason: null, owner_action: null }],
    );
    for (const table of ["queued_starts", "holds", "order_dependencies"]) {
      assert.deepEqual(all(`SELECT * FROM ${table} WHERE order_id = ?`, orderId), [], table);
    }
    for (const selected of [releasedOrders(db), unhandledOrders(db), queuedCandidates(db)]) {
      assert.ok(!ids(selected).includes(orderId));
    }
  }
  db.close();
});

for (const first of ["cancel", "hold"] as const) {
  test(`a running attempt that a ${first} stopped first is returned, and settles without a trace of work to come`, () => {
    const { db, withTask, run, all } = store(`running-${first}`);
    const { orderId, eventId } = withTask("a");
    const id = run(orderId, eventId);
    if (first === "hold") holdOrder(db, orderId, "ann");

    assert.deepEqual(cancelOrder(db, orderId).stopped, [id]);
    assert.deepEqual(all("SELECT result, stopped_by FROM attempts"), [{ result: "stopped", stopped_by: first }]);
    assert.deepEqual(pendingStops(db).map((stop) => stop.attemptId), [id]);
    assert.equal(settleStopped(db, id), true);
    assert.equal(orderHistory(db, orderId).tasks[0]!.used, 0);
    assert.deepEqual(all("SELECT * FROM events WHERE kind = 'attempt_ended' AND event_id = ?", `ended:${id}`), []);
    assert.deepEqual(all("SELECT * FROM queued_starts"), []);
    assert.deepEqual(all("SELECT * FROM holds"), []);
    db.close();
  });
}

test("a cancel wakes the order that only the lead made wait, and says nothing of a blocked one", () => {
  const { db, make, all } = store("woken");
  const target = make("target").orderId;
  const open = make("open").orderId;
  const blocked = make("blocked").orderId;
  setLeadWaits(db, repo, [leadWait(open, target), leadWait(blocked, target)]);
  blockOrder(db, blocked, "stuck");
  db.prepare("UPDATE orders SET updated_at = 'before'").run();

  const result = cancelOrder(db, target);
  assert.deepEqual(result.woken, [{ orderId: open, slug: "open" }]);
  assert.deepEqual(result.waiting, []);
  assert.deepEqual(all("SELECT * FROM order_dependencies"), []);
  assert.notEqual(all("SELECT updated_at FROM orders WHERE order_id = ?", open)[0]!.updated_at, "before");
  db.close();
});

test("a cancel says every cause that still keeps an order waiting", () => {
  const { db, make, all } = store("waits");
  const target = make("target").orderId;
  const other = make("other").orderId;
  const required = make("required", { dependsOn: [target] }).orderId;
  const held = make("held").orderId;
  holdOrder(db, held, "ann", target);
  const both = make("both", { dependsOn: [target, other] }).orderId;
  holdOrder(db, both, "ann", other);
  const led = make("led").orderId;
  setLeadWaits(db, repo, [leadWait(led, target)]);
  claimLeadRun(db, repo, process.pid, { again: true });

  const { woken, waiting } = cancelOrder(db, target);
  assert.deepEqual(woken, []);
  const of = (orderId: string) => waiting.filter((wait) => wait.order === orderId);

  assert.equal(of(required).length, 1);
  assert.match(of(required)[0]!.why, /cancelled.*`churn release` does not lift this.*replacement or replanning/);
  assert.equal(of(required)[0]!.next, `replan the dependent work: run \`churn cancel ${required}\` and hand in the replacement`);
  assert.deepEqual(of(held).map((wait) => wait.next), [`churn release ${held}`]);
  assert.ok(of(held)[0]!.why.includes(`until ${target} merges, which is cancelled`));
  assert.deepEqual(
    of(both).map((wait) => wait.next),
    [`replan the dependent work: run \`churn cancel ${both}\` and hand in the replacement`, null, `churn release ${both}`],
  );
  assert.ok(of(both)[1]!.why.includes(`${other}, which is open`));
  assert.deepEqual(of(led), [{ order: led, why: "it waits for a run of the lead", next: null }]);
  // The required waits and the holds stay.
  assert.equal(all("SELECT * FROM order_dependencies").length, 3);
  assert.equal(all("SELECT * FROM holds").length, 2);
  db.close();
});

test("a digest from before the cancel cannot make anything wait for the cancelled order", () => {
  const { db, make, all } = store("stale");
  const target = make("target").orderId;
  const waiter = make("waiter").orderId;
  assert.ok(queueDigest(db, repo).some((order) => order.id === target));
  cancelOrder(db, target);

  assert.throws(() => setLeadWaits(db, repo, [leadWait(waiter, target)]), /cannot wait for/);
  assert.throws(() => setLeadWaits(db, repo, [leadWait(target, waiter)]), /is not an unfinished work order/);
  assert.deepEqual(all("SELECT * FROM order_dependencies"), []);
  db.close();
});

test("a refused cancel changes nothing", () => {
  const { db, make } = store("refused");
  const merged = make("merged").orderId;
  setMerged(db, merged, "c");
  const gone = make("gone").orderId;
  cancelOrder(db, gone);
  const live = make("live").orderId;
  // `leftover` records a merge of an order that has no task.
  assert.equal(addMerge(db, live, "owner", () => process.pid, { leftover: true }), undefined);
  const dead = make("dead").orderId;
  assert.equal(addMerge(db, dead, "owner", () => spawnSync("true").pid, { leftover: true }), undefined);
  const requestId = createRequest(db, { repo, text: "x" });
  db.prepare("UPDATE requests SET state = 'drafted' WHERE request_id = ?").run(requestId);
  const draft = { id: "s1", title: "s1", slug: "s1", goal: "g", after: [], kind: "fix", need: "n", files: [] };
  const brief = { need: "n", decisions: { follows: [], needs_adr: null }, assumptions: [], slices: [], settled: [] };
  const made = { title: "Land f", slug: "land", goal: "g", brief: "b", role: "implementer", checks: [], files: [] };
  const [slice, landing] = handIn(
    db, requestId, { id: "t", hash: "h" }, () => [draft], () => ({ title: "f", target: "churn/f", brief, landing: made }),
  ).map((order) => order.orderId);
  const records = () => recordTables.map(([table]) => [table, db.prepare(`SELECT * FROM ${table}`).all()]);
  const before = records();

  for (const [orderId, refusal] of [
    [merged, /is merged/],
    [gone, /is cancelled/],
    [live, /has a merge that has not ended/],
    [dead, /has a merge that has not ended/],
    [slice!, /is part of a feature, whose cancel must be confirmed/],
    [landing!, /is part of a feature, whose cancel must be confirmed/],
  ] as const) {
    assert.throws(() => cancelOrder(db, orderId), refusal);
    assert.deepEqual(records(), before);
  }
  db.close();
});

/** A feature of two slices, the second after the first, and the order that lands it. */
function sliced(db: Db, name: string) {
  const requestId = createRequest(db, { repo, text: name });
  db.prepare("UPDATE requests SET state = 'drafted' WHERE request_id = ?").run(requestId);
  const drafts = ["s1", "s2"].map((id, i) => (
    { id, title: id, slug: `${name}-${id}`, goal: "g", after: i ? ["s1"] : [], kind: "fix", need: "n", files: [] }
  ));
  const brief = { need: "n", decisions: { follows: [], needs_adr: null }, assumptions: [], slices: [], settled: [] };
  const landing = { title: "Land", slug: `${name}-land`, goal: "g", brief: "b", role: "implementer", checks: [], files: [] };
  const [s1, s2, land] = handIn(
    db, requestId, { id: "t", hash: "h" }, () => drafts,
    () => ({ title: name, target: `churn-feature/${name}`, brief, landing }),
  ).map((order) => order.orderId);
  return { s1: s1!, s2: s2!, land: land! };
}

/** Makes an order a whole feature (ADR 0063). */
function oneOrder(db: Db, orderId: string) {
  const requestId = createRequest(db, { repo, text: orderId });
  db.prepare("UPDATE requests SET state = 'handed_in' WHERE request_id = ?").run(requestId);
  db.prepare("INSERT INTO one_order_features (order_id, request_id, reviewer, verifier) VALUES (?, ?, 'r', 'v')")
    .run(orderId, requestId);
}

const everything = (db: Db) => recordTables.map(([table]) => [table, db.prepare(`SELECT * FROM ${table}`).all()]);

test("a confirmed cancel takes the same orders through a slice and through the landing order", () => {
  const { db, all } = store("feature");
  for (const [name, through] of [["a", "s2"], ["b", "land"]] as const) {
    const feature = sliced(db, name);
    setMerged(db, feature.s1, "c");
    const kept = () => all("SELECT * FROM orders WHERE order_id = ?", feature.s1);
    const branches = () => all("SELECT order_id, branch FROM orders ORDER BY rowid");
    const before = [kept(), branches()];

    assert.deepEqual(cancelTargets(db, feature[through]).feature, { title: name });
    assert.deepEqual(cancelOrder(db, feature[through], { confirmed: true }).cancelled, [feature.s2, feature.land]);
    assert.deepEqual([kept(), branches()], before);
    for (const id of [feature.s2, feature.land]) assert.equal(orderById(db, id).state, "cancelled");
    const shown = roster(rosterRows(db)).repos[0]!.features as any[];
    assert.equal(shown.find((entry) => entry.order === feature.land).state, "cancelled");
  }
  db.close();
});

test("a one-order feature needs confirmation, and its stop is charged no retry", () => {
  const { db, withTask, run, all } = store("one-order");
  const { orderId, eventId } = withTask("whole");
  oneOrder(db, orderId);
  const id = run(orderId, eventId);
  assert.deepEqual(cancelTargets(db, orderId).feature, { title: "whole" });
  const before = everything(db);
  assert.throws(() => cancelOrder(db, orderId), /must be confirmed/);
  assert.deepEqual(everything(db), before);

  const result = cancelOrder(db, orderId, { confirmed: true });
  assert.deepEqual([result.stopped, result.cancelled], [[id], [orderId]]);
  assert.deepEqual(all("SELECT result, stopped_by FROM attempts"), [{ result: "stopped", stopped_by: "cancel" }]);
  assert.equal(settleStopped(db, id), true);
  assert.equal(orderHistory(db, orderId).tasks[0]!.used, 0);
  db.close();
});

test("a merge of any member, live or dead, refuses the whole cancel", () => {
  const { db } = store("feature-merging");
  const live = sliced(db, "live");
  assert.equal(addMerge(db, live.land, "owner", () => process.pid, { leftover: true }), undefined);
  const dead = sliced(db, "dead");
  setMerged(db, dead.s1, "c");
  db.prepare("INSERT INTO merges (order_id, pid, asked_at, doing, asked_by) VALUES (?, ?, 'a', 'waiting', 'owner')")
    .run(dead.s1, spawnSync("true").pid!);
  const before = everything(db);

  for (const [target, member] of [[live.s1, live.land], [dead.s2, dead.s1]] as const) {
    assert.throws(
      () => cancelOrder(db, target, { confirmed: true }),
      { message: `work order ${member} has a merge that has not ended` },
    );
    assert.deepEqual(everything(db), before);
  }
  db.close();
});

test("a merged slice is refused, and the message names the order that cancels the rest", () => {
  const { db } = store("merged-slice");
  const feature = sliced(db, "f");
  setMerged(db, feature.s1, "c");
  const refused = (next: string) => assert.throws(() => cancelOrder(db, feature.s1, { confirmed: true }), {
    message: `work order ${feature.s1} is merged; cancel the rest of its feature with \`churn cancel ${next}\``,
  });

  refused(feature.land);
  db.prepare("UPDATE orders SET state = 'cancelled' WHERE order_id = ?").run(feature.land);
  refused(feature.s2);
  db.prepare("UPDATE orders SET state = 'cancelled' WHERE order_id = ?").run(feature.s2);
  assert.throws(() => cancelOrder(db, feature.s1), { message: `work order ${feature.s1} is merged` });
  db.close();
});

test("a feature cancel wakes each outside waiter once, and says every cause that keeps one waiting", () => {
  const { db, make } = store("feature-waits");
  const { s1, s2, land } = sliced(db, "f");
  const led = make("led").orderId;
  setLeadWaits(db, repo, [leadWait(led, s1, s2)]);
  const required = make("required", { dependsOn: [s1, s2] }).orderId;
  const held = make("held").orderId;
  holdOrder(db, held, "ann", land);
  const whole = make("whole", { dependsOn: [s1] }).orderId;
  oneOrder(db, whole);

  const { woken, waiting } = cancelOrder(db, s1, { confirmed: true });
  assert.deepEqual(woken, [{ orderId: led, slug: "led" }]);
  assert.deepEqual(waiting.map((wait) => wait.order), [required, required, held, whole]);
  assert.ok(waiting[0]!.why.includes(s1) && waiting[1]!.why.includes(s2), JSON.stringify(waiting));
  assert.ok(waiting[2]!.why.includes(`until ${land} merges, which is cancelled and will never merge`));
  assert.equal(waiting[3]!.next, `replan the dependent work: run \`churn cancel ${whole} --yes\` and hand in the replacement`);
  db.close();
});

// `churn cancel`, on the project's own database.

const options = { timeout: TEST_LIMIT_MS };
const make = (slug: string, extra: Partial<Parameters<typeof createOrder>[1]> = {}) =>
  withDb((db) =>
    createOrder(db, { factory: "t", repo, slug, title: slug, goal: "g", direct: true, definitionHash: "h", ...extra }),
  );
const of = (table: "tasks" | "attempts" | "queued_starts", orderId: string) =>
  rows(`SELECT * FROM ${table} WHERE order_id = '${orderId}'`) as any[];
const unsettled = (orderId: string) => rows(`SELECT 1 FROM events WHERE order_id = '${orderId}' AND settled_at IS NULL`);
const stateOf = (orderId: string) => withDb((db) => orderById(db, orderId).state);

/** A brief whose stub worker does this and reports done. */
const stubBrief = (...lines: string[]) => `Do it.\n\nstub:\n${[...lines, "say Did it.\\nCOMMIT: test: write cancellation fixture\\nOUTCOME: done"].join("\n")}`;
const startOne = (brief: string): Call[] => [["add_task", { role: "implementer", brief }], ["start_attempt", { task: 1 }]];

function textFile(name: string, text: string) {
  const path = join(root, name);
  writeFileSync(path, text);
  return path;
}

function cancel(orderId: string, slug: string, woken: string[] = [], ...flags: string[]) {
  const result = churn(["cancel", orderId, ...flags]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, `${JSON.stringify({ order: orderId, slug, woken, waiting: [] })}\n`);
}

test("--yes changes nothing in the cancel of a standalone order", () => {
  for (const [slug, ...flags] of [["cli-plain"], ["cli-yes", "--yes"]] as const) {
    const { orderId } = make(slug);
    cancel(orderId, slug, [], ...flags);
    assert.equal(stateOf(orderId), "cancelled");
  }
});

test("cancelling an unstarted order starts the order that the lead made wait for it", options, async () => {
  const { orderId: target } = make("cli-target");
  const { orderId: waiter } = make("cli-waiter");
  withDb((db) => setLeadWaits(db, repo, [leadWait(waiter, target)]));
  model.scripts["cli-waiter"] = (prompt) =>
    prompt.includes("a new work order") ? startOne(stubBrief("write fixed yes")) : [];

  cancel(target, "cli-target", [waiter]);
  await until(
    () =>
      of("tasks", waiter)[0]?.state === "passed" && unsettled(waiter).length === 0 && !waking(waiter),
    `${waiter} to pass`,
  );
  assert.deepEqual([stateOf(target), of("tasks", target), of("attempts", target)], ["cancelled", [], []]);
  assert.equal(model.prompts["cli-target"], undefined);
});

test("cancelling a running order ends its terminal, charges no retry, and nothing revives it", options, async () => {
  const gate = join(root, "cli-running.gate");
  model.scripts["cli-running"] = (prompt) =>
    prompt.includes("a new work order") ? startOne(stubBrief("write kept yes", `wait ${gate}`)) : [];
  const { orderId } = make("cli-running");
  assert.equal(churn(["wake", orderId]).status, 0);
  try {
    await until(
      () => existsSync(join(`${repo}.churn-cli-running`, "kept")) && !waking(orderId),
      "the worker to write its file",
    );
    // The wrapper and the agent, which leads its group.
    const pids = processes(of("attempts", orderId)[0].run_dir).map(Number);
    assert.equal(pids.length, 2);
    cancel(orderId, "cli-running");
    await exited(pids);
    await until(() => of("attempts", orderId)[0].ended_at, "the stop to settle");
    await until(
      async () =>
        (await terminals()).every((t) => t.labels["churn.order"] !== "cli-running" || t.state === "finished"),
      "the terminal to end",
    );
  } finally {
    writeFileSync(gate, "");
  }
  assert.deepEqual(of("attempts", orderId).map((a) => [a.result, a.stopped_by]), [["stopped", "cancel"]]);
  assert.equal(withDb((db) => orderHistory(db, orderId).tasks[0]!.used), 0);

  assert.equal(churn(["wake-run", orderId]).status, 0);
  const file = textFile("cli-running.txt", "# x\n");
  for (const args of [
    ["start", "implementer", "--brief", file, "--order", "cli-running"],
    ["say", orderId, "--text-file", file],
    ["hold", orderId],
    ["release", orderId],
  ]) {
    const refused = churn(args);
    assert.equal(refused.status, 1, args[0]);
    assert.match(refused.stderr, /is cancelled/, args[0]);
  }
  assert.equal(model.prompts["cli-running"]!.length, 1);
  assert.deepEqual([stateOf(orderId), of("attempts", orderId).length], ["cancelled", 1]);
});

for (const [name, calls] of [
  ["start", startOne(stubBrief("write fixed yes"))],
  ["block", [["block", { reason: "stuck" }]] as Call[]],
] as const) {
  test(`a cancel during a foreman decision outlasts its ${name} calls`, options, async () => {
    const slug = `cli-deciding-${name}`;
    const { orderId } = make(slug);
    model.scripts[slug] = () => {
      withDb((db) => cancelOrder(db, orderId));
      return [...calls];
    };

    // Not `wake-run`: `churn` waits for it, and this process must answer for the model meanwhile.
    assert.equal(churn(["wake", orderId]).status, 0);
    await until(() => model.prompts[slug] && !waking(orderId), "the wake to end");
    assert.equal(stateOf(orderId), "cancelled");
    for (const table of ["tasks", "attempts", "queued_starts"] as const) assert.deepEqual(of(table, orderId), [], table);
    assert.deepEqual(unsettled(orderId), []);
    assert.equal(model.prompts[slug]!.length, 1);
  });
}

test("a reconcile wakes a waiter whose wake after a cancel was lost", options, async () => {
  const { orderId: target } = make("cli-lost-target");
  const { orderId: waiter } = make("cli-lost-waiter");
  withDb((db) => setLeadWaits(db, repo, [leadWait(waiter, target)]));
  // The store alone, so that nothing is woken.
  withDb((db) => cancelOrder(db, target));

  const db = openDb(join(PROJECT_STATE_DIR, "churn.sqlite"));
  try {
    await reconcile(db, hc, statePaths(process.env, "t"), { unhandled: true });
  } finally {
    db.close();
  }
  await until(() => model.prompts["cli-lost-waiter"] && !waking(waiter), "the foreman to be asked");
});

test("a reconcile starts the queued start of a lead waiter with a settled event after a lost wake", options, async () => {
  const { orderId: target } = make("cli-queued-target");
  const { orderId: waiter, eventId } = make("cli-queued-waiter");
  withDb((db) => {
    addTask(db, waiter, { role: "implementer", brief: stubBrief("write fixed yes"), checks: [] });
    const claimed = claimTask(db, {
      orderId: waiter, n: 1, eventId, starterPid: process.pid, attempts: 1, workers: 0,
      minutes: { implementer: 1 }, lastRunDir: () => 0, runDir: (id) => join(root, id),
    });
    assert.deepEqual(claimed, { queued: true });
    db.prepare("UPDATE events SET settled_at = 'before' WHERE order_id = ?").run(waiter);
    setLeadWaits(db, repo, [leadWait(waiter, target)]);
    // The store alone, so that nothing is woken.
    cancelOrder(db, target);
  });
  assert.deepEqual(unsettled(waiter), []);

  const db = openDb(join(PROJECT_STATE_DIR, "churn.sqlite"));
  try {
    await reconcile(db, hc, statePaths(process.env, "t"), { unhandled: true });
  } finally {
    db.close();
  }
  await until(
    () => of("tasks", waiter)[0].state === "passed" && unsettled(waiter).length === 0 && !waking(waiter),
    `${waiter} to pass`,
  );
  assert.deepEqual([of("queued_starts", waiter), of("attempts", waiter).length], [[], 1]);
});

test("churn cancel says which orders still wait, and what each needs next", () => {
  const { orderId: target } = make("cli-named");
  const { orderId: required } = make("cli-required", { dependsOn: [target] });
  const { orderId: held } = make("cli-held");
  withDb((db) => holdOrder(db, held, "ann", target));

  const result = churn(["cancel", target]);
  assert.equal(result.status, 0, result.stderr);
  const { woken, waiting } = JSON.parse(result.stdout);
  assert.deepEqual(woken, []);
  assert.deepEqual(waiting.map((w: any) => [w.order, w.next]), [
    [required, `replan the dependent work: run \`churn cancel ${required}\` and hand in the replacement`],
    [held, `churn release ${held}`],
  ]);
  assert.match(waiting[0].why, /requires t\/cli-named, which is cancelled: `churn release` does not lift this/);
  assert.match(waiting[1].why, /until t\/cli-named merges, which is cancelled/);
});

test("churn cancel lists a feature and changes nothing, and with --yes cancels it", () => {
  const feature = withDb((db) => sliced(db, "cli-feature"));
  const attempt = withDb((db) => {
    addTask(db, feature.s1, { role: "implementer", brief: "b", checks: [] });
    const { event_id } = db.prepare("SELECT event_id FROM events WHERE order_id = ?").get(feature.s1)!;
    const claimed = claimTask(db, {
      orderId: feature.s1, n: 1, eventId: event_id as string, starterPid: process.pid, attempts: 1, workers: 9,
      minutes: { implementer: 1 }, lastRunDir: () => 0, runDir: (id) => join(root, id),
    });
    assert.ok("attemptId" in claimed, JSON.stringify(claimed));
    return claimed.attemptId;
  });
  const records = () => withDb(everything);
  const before = records();

  const preview = churn(["cancel", feature.s2]);
  assert.equal(preview.status, 0, preview.stderr);
  assert.match(preview.stdout, /Feature "cli-feature"\. Nothing has changed\./);
  for (const [id, slug] of [[feature.s1, "s1"], [feature.s2, "s2"], [feature.land, "land"]] as const) {
    assert.ok(preview.stdout.includes(`${id}  cli-feature-${slug}  open`), preview.stdout);
  }
  assert.ok(preview.stdout.includes(`churn cancel ${feature.s2} --yes`), preview.stdout);
  assert.deepEqual(records(), before);
  assert.equal(of("attempts", feature.s1)[0].result, "running");

  // The attempt never had a process, so it is settled here, and nothing later waits for it.
  const branch = "churn/cli-feature-s1";
  const worktree = join(root, "cli-feature-worktree");
  execFileSync("git", ["-C", repo, "worktree", "add", "-q", "-b", branch, worktree]);
  withDb((db) => {
    db.prepare("UPDATE attempts SET starter_pid = ? WHERE attempt_id = ?").run(spawnSync("true").pid!, attempt);
  });
  const result = churn(["cancel", feature.s2, "--yes"]);
  assert.equal(result.status, 0, result.stderr);
  const { cancelled, woken, waiting } = JSON.parse(result.stdout);
  assert.deepEqual([cancelled, woken, waiting], [[feature.s1, feature.s2, feature.land], [], []]);
  assert.ok(existsSync(worktree));
  execFileSync("git", ["-C", repo, "rev-parse", "--verify", "-q", `refs/heads/${branch}`]);
});

test("a reconcile wakes an outside waiter whose wake after a feature cancel was lost", options, async () => {
  const feature = withDb((db) => sliced(db, "cli-lost-feature"));
  const { orderId: waiter } = make("cli-lost-outside");
  withDb((db) => {
    setLeadWaits(db, repo, [leadWait(waiter, feature.s1)]);
    // The store alone, so that nothing is woken.
    cancelOrder(db, feature.s1, { confirmed: true });
  });

  const db = openDb(join(PROJECT_STATE_DIR, "churn.sqlite"));
  try {
    await reconcile(db, hc, statePaths(process.env, "t"), { unhandled: true });
  } finally {
    db.close();
  }
  await until(() => model.prompts["cli-lost-outside"] && !waking(waiter), "the foreman to be asked");
});

test("a refused churn cancel changes nothing", () => {
  const { orderId } = make("cli-refused");
  const { orderId: merged } = make("cli-refused-merged");
  const { orderId: merging } = make("cli-refused-merging");
  withDb((db) => {
    addTask(db, orderId, { role: "implementer", brief: "b", checks: [] });
    setMerged(db, merged, "c");
    db.prepare("INSERT INTO merges (order_id, pid, asked_at, doing, asked_by) VALUES (?, ?, 'a', 'waiting', 'owner')")
      .run(merging, process.pid);
  });
  const records = () => withDb((db) => recordTables.map(([table]) => [table, db.prepare(`SELECT * FROM ${table}`).all()]));
  const before = records();

  for (const [args, env] of [
    [["t/cli-unknown"]],
    [[orderId, "extra"]],
    [[orderId, "--until", merged]],
    [[orderId], { CHURN_WORKER: "1" }],
    [[merged]],
    [[merging]],
  ] as [string[], Record<string, string>?][]) {
    const result = churn(["cancel", ...args], env);
    assert.equal(result.status, 1, args.join(" "));
    assert.equal(result.stdout, "");
    assert.deepEqual(records(), before, args.join(" "));
  }
  // The merge is not real, so nothing may act on it later.
  withDb((db) => db.prepare("DELETE FROM merges WHERE order_id = ?").run(merging));
});
