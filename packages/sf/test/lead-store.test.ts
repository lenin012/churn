// What a lead's order of the queue is stored in (ADR 0037), and how a queued start obeys it.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import {
  addInput, addTask, blockOrder, claimAttempt, claimLeadRun, claimTask, createOrder, createRequest, endLeadRun, handIn,
  heldForLead, leadRuns, longestQueued, migrations, openDb, passLeadRun, queueDigest, releasedOrders, setLeadWaits, setMerged, setNotStarted,
  settleEvent, waitsFor,
} from "../src/db.ts";
import { cli, HOME, makeRepo, PROJECT_STATE_DIR, repo, root, SF_STATE_DIR, sf, until } from "./env.ts";
import { fakeModel, withoutPi } from "./fake.ts";
import { foremanFactory } from "./foreman-factory.ts";

const files = foremanFactory();
// The check waits while this file exists, which holds the only worker.
const hold = join(root, "hold");
files[".factory/factory.yaml"] = files[".factory/factory.yaml"]!
  .replace("attempts: 2\n", "attempts: 2\n    workers: 1\n")
  .replace('fixed: { run: "', `fixed: { run: "while test -e ${hold}; do sleep 0.1; done; `);
makeRepo(files);
const model = await fakeModel(SF_STATE_DIR!, HOME!);

function withDb<T>(run: (db: ReturnType<typeof openDb>) => T): T {
  const db = openDb(join(PROJECT_STATE_DIR, "sf.sqlite"));
  try {
    return run(db);
  } finally {
    db.close();
  }
}

const create = (slug: string, dependsOn?: string[]) =>
  withDb((db) =>
    createOrder(db, { factory: "t", repo, slug, title: slug, goal: "g", direct: true, definitionHash: "h", dependsOn }),
  ).orderId;

const settleAll = () => withDb((db) => db.exec("UPDATE events SET settled_at = created_at WHERE settled_at IS NULL"));

const count = (sql: string, orderId: string) => withDb((db) => db.prepare(sql).all(orderId).length);
const attemptsOf = (orderId: string) => count("SELECT 1 FROM attempts WHERE order_id = ?", orderId);
const queuedOf = (orderId: string) => count("SELECT 1 FROM queued_starts WHERE order_id = ?", orderId);
const waking = (orderId: string) => spawnSync("pgrep", ["-f", `main.ts wake-run ${orderId}$`]).status === 0;

/** `sf wake-run`, without blocking this process, which serves the model. */
async function wake(orderId: string) {
  const child = spawn(process.execPath, [cli, "wake-run",orderId], { cwd: repo });
  let output = "";
  for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", (text) => (output += text));
  const status = await new Promise((done) => child.on("close", done));
  assert.equal(status, 0, output);
}

/** Until the order's only attempt has ended and the foreman is done with its events. */
const settled = (orderId: string) =>
  until(
    // The order of the reads matters: an attempt's end changes its task and adds its event in one step.
    () =>
      attemptsOf(orderId) === 1 &&
      count("SELECT 1 FROM tasks WHERE order_id = ? AND state = 'running'", orderId) === 0 &&
      count("SELECT 1 FROM events WHERE order_id = ? AND settled_at IS NULL", orderId) === 0 &&
      !waking(orderId),
    `${orderId} to settle`,
  );

// First, because a task that a later test leaves running would hold the only worker.
test("a queued start of an order that was made to wait happens after the merge", { skip: withoutPi, timeout: 120_000 }, async () => {
  const start = (slug: string) => {
    const brief = `Do it.\n\nstub:\nwrite fixed yes\nwrite ${slug} yes\nsay Did it.\\nOUTCOME: done`;
    model.scripts[slug] = (prompt) =>
      prompt.includes("a new work order")
        ? [["add_task", { role: "implementer", brief }], ["start_attempt", { task: 1 }]]
        : [];
    return create(slug);
  };
  writeFileSync(hold, "");
  let base: string;
  let held: string;
  try {
    base = start("base");
    await wake(base);
    // A slug of its own: `waking` also sees the wakes of the test files that run beside this one.
    held = start("made-to-wait");
    await wake(held);
    assert.equal(queuedOf(held), 1);
    setWaits(repo, [[held, [base]]]);
  } finally {
    rmSync(hold);
  }
  await settled(base);
  assert.equal(waking(held), false);
  assert.deepEqual([attemptsOf(held), queuedOf(held)], [0, 1]);

  const merged = sf(["merge", base]);
  assert.equal(merged.status, 0, merged.stderr);
  await until(() => spawnSync("pgrep", ["-f", `main.ts merge-run ${base}$`]).status !== 0, "the merge of base");
  await settled(held);
  assert.deepEqual([attemptsOf(held), queuedOf(held)], [1, 0]);
});

test("sf roster shows the reason of a wait", () => {
  const first = create("first");
  create("waiter", [first]);
  const reasons = () => {
    const result = sf(["roster", "--json"]);
    assert.equal(result.status, 0, result.stderr);
    const waiter = JSON.parse(result.stdout).repos[0].orders.find((o: { slug: string }) => o.slug === "waiter");
    return waiter.waitsFor.map((wait: { reason: string | null }) => wait.reason);
  };

  // `sf roster` wakes orders with an unhandled event, and these wakes would outlive the test.
  settleAll();
  assert.deepEqual(reasons(), [null]);
  withDb((db) => db.prepare("UPDATE order_dependencies SET reason = 'Both change the roster.'").run());
  assert.deepEqual(reasons(), ["Both change the roster."]);
});

const make = (repo: string, slug: string, extra: Partial<Parameters<typeof createOrder>[1]> = {}) =>
  withDb((db) =>
    createOrder(db, { factory: "t", repo, slug, title: slug, goal: "g", direct: true, definitionHash: "h", ...extra }),
  ).orderId;

/** Gives the order an attempt, as `sf start` does, and returns its id. */
const attempt = (repo: string, slug: string) =>
  withDb((db) => {
    const claimed = claimAttempt(db, {
      factory: "t", repo, slug, title: slug, goal: "g", definitionHash: "h", role: "implementer", checks: [],
      minutes: 1, lastRunDir: 0, runDir: (id) => join(root, id),
    });
    assert.ok("attemptId" in claimed);
    return claimed.attemptId;
  });

const setWaits = (repo: string, waits: [order: string, waitsFor: string[], reason?: string][]) =>
  withDb((db) =>
    setLeadWaits(db, repo, waits.map(([order, waitsFor, reason = "why"]) => ({ order, waitsFor, reason }))),
  );

const rows = () =>
  withDb((db) =>
    db.prepare("SELECT order_id, depends_on, reason FROM order_dependencies ORDER BY order_id, depends_on").all(),
  );

const waitsOf = (orderId: string) => withDb((db) => waitsFor(db, orderId).map((wait) => [wait.order, wait.reason]));

test("the digest holds the unfinished orders of a repository, oldest first", () => {
  const goal = `  ${"x".repeat(400)}  `;
  const first = make("/digest", "d-first", { goal, kind: "fix", need: "Need it.", files: ["a.ts", "b.ts"] });
  const second = make("/digest", "d-second", { goal, dependsOn: [first] });
  const merged = make("/digest", "d-merged");
  make("/elsewhere", "d-other");
  const third = make("/digest", "d-third", { dependsOn: [merged] });
  attempt("/digest", "d-first");
  const notStarted = attempt("/digest", "d-second");
  withDb((db) => {
    setNotStarted(db, notStarted, "no agent");
    setMerged(db, merged, "c");
    blockOrder(db, third, "stuck");
  });

  assert.deepEqual(withDb((db) => queueDigest(db, "/digest")), [
    {
      id: first, title: "d-first", state: "open", kind: "fix", need: "Need it.", files: ["a.ts", "b.ts"],
      started: true, released: false, waits: [],
    },
    {
      id: second, title: "d-second", state: "open", kind: null, need: "x".repeat(300), files: [],
      started: false, released: false, waits: [{ order: first, reason: null }],
    },
    { id: third, title: "d-third", state: "blocked", kind: null, need: "g", files: [], started: false, released: false, waits: [] },
  ]);
});

test("the lead's waits replace its earlier ones, and leave the slice waits", () => {
  const a = make("/replace", "r-a");
  const b = make("/replace", "r-b");
  const slice = make("/replace", "r-slice", { dependsOn: [a] });
  const c = make("/replace", "r-c");

  setWaits("/replace", [[slice, [a, b], "one"], [c, [a], "one"]]);
  assert.deepEqual(waitsOf(slice), [[a, null], [b, "one"]]);
  assert.deepEqual(waitsOf(c), [[a, "one"]]);

  setWaits("/replace", [[slice, [c], "two"]]);
  assert.deepEqual(waitsOf(slice), [[a, null], [c, "two"]]);
  assert.deepEqual(waitsOf(c), []);
});

test("a lead wait whose dependency has merged is kept", () => {
  const a = make("/kept", "k-a");
  const b = make("/kept", "k-b");
  setWaits("/kept", [[b, [a]]]);
  withDb((db) => setMerged(db, a, "c"));
  setWaits("/kept", [[b, []]]);
  assert.ok(rows().some((row) => row.order_id === b && row.depends_on === a));
});

test("the entry of a released order is ignored", () => {
  const a = make("/released", "o-a");
  const b = make("/released", "o-b");
  withDb((db) => db.prepare("UPDATE orders SET owner_released = 1 WHERE order_id = ?").run(b));
  setWaits("/released", [[b, [a, "t/unknown"]]]);
  assert.deepEqual(waitsOf(b), []);
});

test("a wait of an outside order on a slice is a wait on the order that lands its feature", () => {
  const [a, b, landing] = withDb((db) => {
    const requestId = createRequest(db, { repo: "/redirect", text: "x" });
    db.prepare("UPDATE requests SET state = 'drafted' WHERE request_id = ?").run(requestId);
    const slice = (id: string) =>
      ({ id, title: id, slug: `rd-${id}`, goal: "g", after: [], kind: "fix", need: "n", files: [] });
    const brief = { need: "n", decisions: { follows: [], needs_adr: null }, assumptions: [], slices: [], settled: [] };
    const made = { title: "Land f", slug: "rd-land", goal: "g", brief: "b", role: "implementer", checks: [], files: [] };
    return handIn(
      db, requestId, { id: "t", hash: "h" }, () => [slice("s1"), slice("s2")],
      () => ({ title: "f", target: "sf/rd", brief, landing: made }),
    ).map((order) => order.orderId);
  }) as [string, string, string];
  const outside = make("/redirect", "rd-outside");

  setWaits("/redirect", [[outside, [a, b]], [b, [a]]]);
  assert.deepEqual(waitsOf(outside), [[landing, "why"]]);
  assert.deepEqual(waitsOf(b), [[a, "why"]]);
  assert.deepEqual(waitsOf(landing), [[a, null], [b, null]]);

  assert.throws(() => setWaits("/redirect", [[a, [outside]], [outside, [b]]]), /cycle/);
});

test("a refused set of waits changes nothing", () => {
  const a = make("/refused", "f-a");
  const b = make("/refused", "f-b");
  const slice = make("/refused", "f-slice", { dependsOn: [a] });
  const merged = make("/refused", "f-merged");
  const running = make("/refused", "f-running");
  const other = make("/elsewhere", "f-other");
  attempt("/refused", "f-running");
  withDb((db) => setMerged(db, merged, "c"));
  setWaits("/refused", [[b, [a]]]);
  const before = rows();

  const refusals: [Parameters<typeof setWaits>[1], RegExp][] = [
    [[[a, [b]], [b, [a]]], /cycle/],
    [[[a, [slice]]], /cycle/],
    [[[a, [a]]], /cycle/],
    [[["t/unknown", []]], /not an unfinished work order/],
    [[[a, ["t/unknown"]]], /not an unfinished work order/],
    [[[merged, []]], /not an unfinished work order/],
    [[[a, [merged]]], /not an unfinished work order/],
    [[[other, []]], /not an unfinished work order/],
    [[[a, [other]]], /not an unfinished work order/],
    [[[running, [a]]], /has started/],
  ];
  for (const [waits, message] of refusals) {
    assert.throws(() => setWaits("/refused", waits), message);
    assert.deepEqual(rows(), before);
  }
  setWaits("/refused", [[running, []], [b, [a]]]);
  assert.deepEqual(rows(), before);
});

test("sf roster shows the reason the lead gave", () => {
  const a = create("lead-a");
  const b = create("lead-b");
  setWaits(repo, [[b, [a], "Both change one file."]]);
  // `sf roster` wakes orders with an unhandled event, and these wakes would outlive the test.
  settleAll();
  const result = sf(["roster", "--json"]);
  assert.equal(result.status, 0, result.stderr);
  const order = JSON.parse(result.stdout).repos[0].orders.find((o: { order: string }) => o.order === b);
  assert.deepEqual(order.waitsFor.map((wait: { reason: string }) => wait.reason), ["Both change one file."]);
});

test("an order made without kind, need and files stores NULLs", () => {
  const orderId = create("bare");
  const row = withDb((db) => db.prepare("SELECT kind, need, files, owner_released FROM orders WHERE order_id = ?").get(orderId));
  assert.deepEqual({ ...row }, { kind: null, need: null, files: null, owner_released: 0 });
});

/** Asks to start task 1 of the order, as the foreman and a wake of a queued start do. */
const claim = (orderId: string, extra: { workers?: number; fromQueue?: boolean } = {}) =>
  withDb((db) =>
    claimTask(db, {
      orderId, n: 1, eventId: `e:${orderId}`, starterPid: process.pid, attempts: 2, workers: 100,
      minutes: { implementer: 1 }, lastRunDir: () => 0, runDir: (id) => join(root, id), ...extra,
    }),
  );

/** An order with one waiting task. */
function makeTask(repo: string, slug: string, dependsOn?: string[]) {
  const orderId = make(repo, slug, { dependsOn });
  withDb((db) => addTask(db, orderId, { role: "implementer", brief: "b", checks: [] }));
  return orderId;
}

const merge = (orderId: string) => withDb((db) => setMerged(db, orderId, "c"));

const settleEvents = (orderId: string) =>
  withDb((db) => {
    for (const row of db.prepare("SELECT event_id FROM events WHERE order_id = ?").all(orderId)) {
      settleEvent(db, row.event_id as string);
    }
  });

const released = (orderId: string, options?: { whileBusy: boolean }) =>
  withDb((db) => releasedOrders(db, options).some((order) => order.orderId === orderId));

test("the start of a waiting order is queued although a worker is free", () => {
  const dependency = make("/claim", "c-dependency");
  const waiter = makeTask("/claim", "c-waiter", [dependency]);

  assert.deepEqual(claim(waiter), { queued: true });
  assert.deepEqual(claim(waiter, { fromQueue: true }), { queued: true });
  assert.equal(attemptsOf(waiter), 0);

  merge(dependency);
  assert.ok("attemptId" in claim(waiter, { fromQueue: true }));
});

test("the longest queued leaves out a waiting order", () => {
  const dependency = make("/longest", "l-dependency");
  const waiter = makeTask("/longest", "l-waiter", [dependency]);
  const next = makeTask("/longest", "l-next");
  assert.deepEqual(claim(waiter), { queued: true });
  assert.deepEqual(claim(next, { workers: 0 }), { queued: true });

  assert.deepEqual(withDb((db) => longestQueued(db, 1)), [{ orderId: next, slug: "l-next" }]);
});

test("a queued order is released once its dependency has merged, and only when asked to while a task runs", () => {
  const dependency = make("/queued", "q-dependency");
  const waiter = makeTask("/queued", "q-waiter", [dependency]);
  assert.deepEqual(claim(waiter), { queued: true });
  settleEvents(waiter);
  attempt("/queued", "q-running");

  assert.equal(released(waiter), false);
  merge(dependency);
  assert.equal(released(waiter), true);
  assert.equal(released(waiter, { whileBusy: false }), false);
  withDb((db) => db.prepare("UPDATE tasks SET state = 'passed' WHERE state = 'running'").run());
  assert.equal(released(waiter, { whileBusy: false }), true);
});

test("an order with a settled and an unsettled event is released once its dependency has merged", () => {
  const dependency = make("/reply", "p-dependency");
  const waiter = make("/reply", "p-waiter", { dependsOn: [dependency] });
  settleEvents(waiter);
  withDb((db) => addInput(db, waiter, "Go on."));

  assert.equal(released(waiter), false);
  merge(dependency);
  assert.equal(released(waiter), true);
});

test("a file at schema version 9 keeps its waits, with no reason", () => {
  const path = join(root, "nine.sqlite");
  const old = new DatabaseSync(path);
  for (const migration of migrations.slice(0, 9)) old.exec(migration);
  old.exec(`CREATE TABLE schema_version (version INTEGER NOT NULL); INSERT INTO schema_version VALUES (9);
    INSERT INTO orders (order_id, factory, repo, slug, title, goal, state, branch, definition_hash, created_at, updated_at)
      VALUES ('t/a', 't', '/repo', 'a', 'a', 'g', 'open', 'sf/a', 'h', 'at', 'at'),
        ('t/b', 't', '/repo', 'b', 'b', 'g', 'open', 'sf/b', 'h', 'at', 'at');
    INSERT INTO order_dependencies VALUES ('t/b', 't/a');`);
  old.close();

  const db = openDb(path);
  assert.deepEqual(waitsFor(db, "t/b"), [{ order: "t/a", slug: "a", title: "a", state: "open", reason: null }]);
  db.close();
});

const runsOf = (repo: string) =>
  withDb((db) => leadRuns(db).filter((run) => run.repo === repo).map((run) => run.pid).sort((a, b) => a - b));

test("a claimed lead run takes the held orders of every process in its repository", () => {
  make("/claim-run", "cr-a", { leadPid: 1 });
  make("/claim-run", "cr-b", { leadPid: 2 });
  const free = make("/claim-run", "cr-free");
  make("/claim-run-other", "cr-other", { leadPid: 3 });

  assert.equal(withDb((db) => claimLeadRun(db, "/claim-run", 4)), true);
  assert.deepEqual(runsOf("/claim-run"), [4]);
  assert.deepEqual(runsOf("/claim-run-other"), [3]);
  assert.equal(withDb((db) => heldForLead(db, free)), false);
  assert.equal(withDb((db) => claimLeadRun(db, "/claim-nothing", 4)), false);
});

test("a lead run that is started again also takes the unstarted orders that the lead made wait", () => {
  const dependency = make("/again", "ag-dependency");
  const merged = make("/again", "ag-merged");
  const waiter = make("/again", "ag-waiter");
  const slice = make("/again", "ag-slice", { dependsOn: [dependency] });
  const free = make("/again", "ag-free");
  const done = make("/again", "ag-done");
  const otherDependency = make("/again-other", "ag-other-dependency");
  const other = make("/again-other", "ag-other");
  setWaits("/again", [[waiter, [dependency]], [done, [merged]]]);
  setWaits("/again-other", [[other, [otherDependency]]]);
  merge(merged);
  const held = () =>
    [dependency, waiter, slice, free, done, other].filter((id) => withDb((db) => heldForLead(db, id)));

  assert.equal(withDb((db) => claimLeadRun(db, "/again", 4)), false);
  assert.equal(withDb((db) => claimLeadRun(db, "/again", 4, { again: true })), true);
  assert.deepEqual(held(), [waiter]);
});

test("the end of a failed lead run drops the lead's waits and returns the freed orders", () => {
  const dependency = make("/failed", "fl-dependency");
  const waiter = make("/failed", "fl-waiter", { leadPid: 1 });
  const queuedOrder = makeTask("/failed", "fl-queued");
  const slice = make("/failed", "fl-slice", { dependsOn: [dependency] });
  setWaits("/failed", [[waiter, [dependency]], [queuedOrder, [dependency]], [slice, [waiter]]]);
  assert.deepEqual(claim(queuedOrder), { queued: true });
  settleEvents(queuedOrder);
  const before = rows();

  assert.deepEqual(withDb((db) => endLeadRun(db, "/failed", 2, { failed: true })), []);
  assert.deepEqual(rows(), before);

  const woken = withDb((db) => endLeadRun(db, "/failed", 1, { failed: true })).map((order) => order.orderId);
  assert.deepEqual(woken.sort(), [dependency, waiter, queuedOrder].sort());
  assert.deepEqual([waitsOf(waiter), waitsOf(queuedOrder), waitsOf(slice)], [[], [], [[dependency, null]]]);
});

test("blocking an order says whether it was open", () => {
  const open = make("/block", "bl-open");
  const merged = make("/block", "bl-merged");
  merge(merged);

  assert.equal(withDb((db) => blockOrder(db, open, "stuck")), true);
  assert.equal(withDb((db) => blockOrder(db, open, "stuck")), false);
  assert.equal(withDb((db) => blockOrder(db, merged, "stuck")), false);
});

test("passing a lead run leaves the orders that another process holds", () => {
  make("/pass", "ps-a", { leadPid: 1 });
  make("/pass", "ps-b", { leadPid: 2 });
  withDb((db) => passLeadRun(db, "/pass", 1, 3));
  assert.deepEqual(runsOf("/pass"), [2, 3]);
});

test("the end of a lead run releases its orders and returns those to wake", () => {
  const other = make("/end", "en-other", { leadPid: 2 });
  const older = make("/end", "en-older");
  setWaits("/end", [[older, [other]]]);
  setWaits("/end", [[older, []]]);
  const independent = make("/end", "en-independent", { leadPid: 1 });
  const waiting = make("/end", "en-waiting", { leadPid: 1, dependsOn: [independent] });
  const blocked = make("/end", "en-blocked", { leadPid: 1 });
  withDb((db) => blockOrder(db, blocked, "stuck"));
  const held = () => [other, independent, waiting, blocked].map((id) => withDb((db) => heldForLead(db, id)));

  assert.deepEqual(withDb((db) => endLeadRun(db, "/end", 3)), []);
  assert.deepEqual(held(), [true, true, true, true]);

  const woken = withDb((db) => endLeadRun(db, "/end", 1)).map((order) => order.orderId);
  assert.deepEqual(woken.sort(), [independent, older].sort());
  assert.deepEqual(held(), [true, false, false, false]);
  assert.deepEqual(withDb((db) => endLeadRun(db, "/end", 1)), []);
});

test("a held order is not released when its dependency has merged", () => {
  const dependency = make("/held", "h-dependency");
  const waiter = make("/held", "h-waiter", { dependsOn: [dependency], leadPid: 1 });
  merge(dependency);
  assert.equal(released(waiter), false);
  withDb((db) => endLeadRun(db, "/held", 1));
  assert.equal(released(waiter), true);
});

test("sf wake-run leaves a held order alone", { skip: withoutPi, timeout: 120_000 }, async () => {
  const orderId = make(repo, "held-wake", { leadPid: process.pid });
  await wake(orderId);
  assert.equal(model.prompts["held-wake"], undefined);
  assert.equal(count("SELECT 1 FROM events WHERE order_id = ? AND settled_at IS NULL", orderId), 1);
});
