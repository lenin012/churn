import assert from "node:assert/strict";
import { test } from "node:test";
import { checksOf, currentStation, explain, featureOf, groupOf, recordedStations, stagesOf, stationCounts, workGroups } from "./work.js";

const task = (role, state = "passed", attempts = []) => ({ role, state, attempts });
const order = (id, fields = {}) => ({
  order: id,
  state: "open",
  reason: null,
  hold: null,
  mergeable: false,
  merge: null,
  mergeFailure: null,
  foreman: null,
  linePlace: null,
  updatedAt: "2026-01-01T00:00:00Z",
  tasks: [],
  ...fields,
});
const project = (orders, fields = {}) => ({ repo: "/work/app", orders, requests: [], features: [], ...fields });
const shown = (groups, name) => groups.find((g) => g.group === name);
const ids = (groups, name) => shown(groups, name).entries.map((e) => e.order.order);

test("a direct order has no plan, and an order with no task is nowhere", () => {
  const direct = order("app/direct", { tasks: [task("implementer", "running"), task("reviewer", "waiting")] });
  assert.deepEqual(recordedStations(direct), ["build", "review"]);
  assert.equal(currentStation(direct), "build");
  assert.equal(groupOf(direct), "In progress");
  assert.equal(explain(direct), "The implementer is working.");
  const fresh = order("app/fresh");
  assert.equal(currentStation(fresh), null);
  assert.deepEqual(recordedStations(fresh), []);
  assert.equal(explain(fresh), "Handed in, no task yet.");
});

test("a one-order feature shows each station once", () => {
  const one = order("app/one", {
    tasks: [task("planner"), task("implementer"), task("implementer"), task("reviewer"), task("tester-fixer", "waiting")],
  });
  assert.deepEqual(recordedStations(one), ["plan", "build", "review", "test"]);
  assert.equal(currentStation(one), "test");
  assert.equal(explain(one), "The tester-fixer has not started.");
});

test("a sliced feature names its orders and lists none twice", () => {
  const orders = [order("app/landing"), order("app/s1", { state: "merged" })];
  const sliced = project(orders, {
    features: [{ title: "Pause", order: "app/landing", slices: [{ order: "app/s1" }] }],
  });
  assert.equal(featureOf(orders[0], sliced), "Pause");
  assert.equal(featureOf(orders[1], sliced), "Pause");
  assert.equal(featureOf(order("app/other"), sliced), null);
  const keys = workGroups([sliced, sliced]).flatMap((g) => g.entries.map((e) => e.key));
  assert.equal(keys.length, 2);
});

test("a retry is at the running task, not the old failure", () => {
  const retried = order("app/retry", { tasks: [task("reviewer", "failed"), task("implementer", "running")] });
  assert.equal(currentStation(retried), "build");
  const passed = order("app/fixed", { tasks: [task("implementer", "failed"), task("implementer"), task("reviewer", "waiting")] });
  assert.equal(currentStation(passed), "review");
  assert.equal(currentStation(order("app/failed", { tasks: [task("reviewer", "failed")] })), "review");
});

test("blocked, held and waiting orders say why", () => {
  const blocked = order("app/blocked", { state: "blocked", reason: "Which port\nmore", ownerAction: { kind: "reply" } });
  assert.equal(groupOf(blocked), "Needs you");
  assert.equal(explain(blocked), "Blocked: Which port.");
  const held = order("app/held", { state: "blocked", hold: { by: "owner", until: null } });
  assert.equal(groupOf(held), "Waiting");
  assert.equal(explain(held), "Held by owner.");
  const waits = order("app/waits", { waitsFor: [{ slug: "first", title: "The first" }], tasks: [task("implementer", "waiting")] });
  assert.equal(groupOf(waits), "Waiting");
  assert.equal(explain(waits), "Waits for The first.");
});

test("a merge that waits or checks is at the gate", () => {
  for (const [doing, text] of [["waiting", "Waits its turn to merge."], ["checking", "The checks for the merge are running."]]) {
    const merging = order("app/merge", { mergeable: true, linePlace: 1, merge: { doing }, tasks: [task("reviewer")] });
    assert.equal(currentStation(merging), "gate");
    assert.equal(groupOf(merging), "In progress");
    assert.equal(explain(merging), text);
    assert.deepEqual(recordedStations(merging), ["review", "gate"]);
  }
});

test("a tester-fixer's own checks do not put it at the gate", () => {
  const checking = order("app/test", { linePlace: 1, tasks: [task("tester-fixer", "running")] });
  assert.equal(currentStation(checking), "test");
  assert.deepEqual(recordedStations(checking), ["test"]);
});

test("a failed merge waits at the gate until a worker starts", () => {
  const failed = order("app/conflict", {
    mergeFailure: { cause: "check", at: "2026-01-02T00:00:00Z" },
    mergeable: true,
    tasks: [task("implementer", "passed", [{ result: "reported", startedAt: "2026-01-01T00:00:00Z" }])],
  });
  assert.equal(currentStation(failed), "gate");
  assert.equal(groupOf(failed), "Waiting");
  assert.equal(explain(failed), "The merge stopped on a failed check, and no fix has started.");
  failed.tasks.push(task("tester-fixer", "running", [{ result: "running", startedAt: "2026-01-03T00:00:00Z" }]));
  assert.equal(currentStation(failed), "test");
  assert.deepEqual(recordedStations(failed), ["build", "test", "gate"]);
});

test("cancelled and long history stop at the limit", () => {
  const merged = Array.from({ length: 5 }, (_, i) =>
    order(`app/m${i}`, { state: "merged", updatedAt: `2026-01-0${i + 1}T00:00:00Z` }));
  const cancelled = order("app/no", { state: "cancelled" });
  const groups = workGroups([project([...merged, cancelled])], { limit: 2 });
  assert.deepEqual(ids(groups, "Completed"), ["app/m4", "app/m3"]);
  assert.equal(shown(groups, "Completed").left, 3);
  assert.deepEqual(ids(groups, "Cancelled"), ["app/no"]);
  assert.equal(currentStation(cancelled), null);
  assert.equal(explain(cancelled), "Cancelled.");
});

test("station counts keep now apart from recorded", () => {
  const projects = [project(
    [order("app/a", { tasks: [task("implementer", "running")] }), order("app/b", { state: "merged", tasks: [task("implementer")] })],
    { requests: [{ request: "r1", state: "asked" }, { request: "r2", state: "handed_in" }] },
  )];
  const counts = stationCounts(projects);
  assert.deepEqual(counts.build, { now: 1, recorded: 2 });
  assert.deepEqual(counts.request, { now: 1, recorded: 2 });
  assert.deepEqual(counts.gate, { now: 0, recorded: 1 });
  const build = workGroups(projects, { station: "build", limit: { Completed: 0, Cancelled: 20 } });
  assert.deepEqual(ids(build, "In progress"), ["app/a"]);
  assert.equal(shown(build, "Completed").left, 1);
});

test("a station filter keeps the orders with recorded work there, also settled ones", () => {
  const done = order("app/done", { state: "merged", tasks: [task("implementer"), task("reviewer")] });
  assert.deepEqual(ids(workGroups([project([done])], { station: "review" }), "Completed"), ["app/done"]);
  assert.deepEqual(ids(workGroups([project([done])], { station: "plan" }), "Completed"), []);
});

test("a refresh keeps the same keys", () => {
  const read = () => [project([order("app/a"), order("app/b")])];
  const keys = (projects) => workGroups(projects).flatMap((g) => g.entries.map((e) => e.key));
  assert.deepEqual(keys(read()), keys(read()));
  assert.deepEqual(keys(read()), ["/work/app\napp/a", "/work/app\napp/b"]);
});

test("the stage line marks what passed, what failed and what was not reached", () => {
  const blocked = order("app/blocked", {
    state: "blocked",
    tasks: [task("implementer", "passed", [{}, {}]), task("tester-fixer", "failed", [{}])],
  });
  assert.deepEqual(stagesOf(blocked).map((s) => `${s.station} ${s.state}: ${s.note}`), [
    "request done: Handed in",
    "plan none: No task",
    "build done: 2 attempts",
    "review none: No task",
    "test failed: Failed",
    "gate ahead: Not reached",
  ]);
});

test("each check is listed once, with its latest proof and how often it failed", () => {
  const proof = (name, passed, ranAt) => ({ name, passed, timedOut: false, ranAt });
  const checked = order("app/checked", {
    tasks: [
      { ...task("implementer"), proofs: [proof("test", true, "2026-01-02"), proof("lint", true, "2026-01-02")] },
      { ...task("tester-fixer"), proofs: [proof("test", false, "2026-01-03")] },
    ],
  });
  assert.deepEqual(checksOf(checked).map((c) => [c.name, c.ok, c.failures, c.runs]),
    [["test", false, 1, 2], ["lint", true, 0, 1]]);
});
