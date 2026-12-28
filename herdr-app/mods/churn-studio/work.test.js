import assert from "node:assert/strict";
import { test } from "node:test";
import {
  asSentence, quietLine, stepChoice, afterOf, atStation, checksOf, currentStation, explain, featureOf, groupOf, hiddenLine, recordedStations, shownLine,
  stagesOf, stationCounts, totalLine, workGroups, workList,
  markRuns,
} from "./work.js";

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

test("station counts keep now apart from recorded", () => {
  const projects = [project(
    [order("app/a", { tasks: [task("implementer", "running")] }), order("app/b", { state: "merged", tasks: [task("implementer")] })],
    { requests: [{ request: "r1", state: "asked" }, { request: "r2", state: "handed_in" }] },
  )];
  const counts = stationCounts(projects);
  assert.deepEqual(counts.build, { now: 1, recorded: 2 });
  assert.deepEqual(counts.request, { now: 1, recorded: 2 });
  assert.deepEqual(counts.gate, { now: 0, recorded: 1 });
});

test("a discarded request is history, not work now", () => {
  const asked = { request: "r1", state: "asked" };
  const discarded = { request: "r2", state: "discarded" };
  assert.equal(currentStation(discarded), null);
  const count = (requests) => stationCounts([project([], { requests })]).request;
  assert.deepEqual(count([asked, discarded]), { now: 1, recorded: 2 });
  assert.deepEqual(count([asked]), { now: 1, recorded: 1 });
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

const at = (day) => `2026-01-0${day}T00:00:00Z`;
const blockedOrder = order("app/limit", {
  state: "blocked", title: "Rate-limit the receiver", slug: "limit", updatedAt: at(2), tasks: [task("tester-fixer", "failed")],
});
const listed = () => {
  const merged = Array.from({ length: 5 }, (_, i) => order(`app/m${i}`, { state: "merged", updatedAt: at(i + 1) }));
  const projects = [project(
    [
      blockedOrder,
      order("app/test", { slug: "flaky", title: "Fix a test", updatedAt: at(3), tasks: [task("tester-fixer", "running")] }),
      order("app/build", { slug: "queue", title: "Show the depth", updatedAt: at(4), tasks: [task("implementer", "running")] }),
      ...merged,
    ],
    { requests: [{ request: "r-001", state: "running", text: "Time each attempt.\nMore.", updatedAt: at(1) }] },
  )];
  const needs = [{ key: "n", kind: "order", repo: "/work/app", id: "app/limit", what: "Rate-limit the receiver", record: blockedOrder }];
  return { projects, needs };
};
const names = (list, group) => list.groups.find((g) => g.group === group).rows.map((row) => row.name);
const group = (list, name) => list.groups.find((g) => g.group === name);

test("the work list shows the newest completed orders, and the rest on request", () => {
  const { projects, needs } = listed();
  const list = workList(projects, needs);
  assert.deepEqual(names(list, "Completed"), ["app/m4", "app/m3", "app/m2"]);
  assert.equal(group(list, "Completed").count, 5);
  assert.equal(group(list, "Completed").left, 2);
  assert.equal(group(workList(projects, needs, { expanded: true }), "Completed").left, 0);
  assert.deepEqual(names(workList(projects, needs, { sort: "oldest" }), "Completed"), ["app/m2", "app/m3", "app/m4"]);
  assert.deepEqual(names(list, "In progress"), ["queue", "flaky", "REQ-001"]);
  assert.equal(totalLine(list), "9 orders");
});

test("a station filter lists the open work there now and counts what it hides", () => {
  const { projects, needs } = listed();
  const list = workList(projects, needs, { station: "test" });
  assert.deepEqual(names(list, "Needs you"), ["limit"]);
  assert.deepEqual(names(list, "In progress"), ["flaky"]);
  assert.deepEqual(names(list, "Completed"), []);
  assert.equal(shownLine(list), "2 of 4 open orders");
  assert.deepEqual(names(workList(projects, needs, { station: "request" }), "In progress"), ["REQ-001"]);
  assert.deepEqual(atStation(workList(projects, needs), "test").map((row) => [row.name, row.group]),
    [["limit", "Needs you"], ["flaky", "In progress"]]);
});

test("the text filter reads names and titles", () => {
  const { projects, needs } = listed();
  assert.deepEqual(names(workList(projects, needs, { query: " RATE " }), "Needs you"), ["limit"]);
  const list = workList(projects, needs, { query: "queue" });
  assert.deepEqual(names(list, "In progress"), ["queue"]);
  assert.equal(totalLine(list), "1 of 9 orders");
  assert.equal(group(workList(projects, needs, { query: "app/m" }), "Completed").left, 0);
});

test("counts are worded for one and for many", () => {
  assert.equal(hiddenLine(1), "1 order at other stations is hidden by this filter.");
  assert.equal(hiddenLine(7), "7 orders at other stations are hidden by this filter.");
  assert.equal(shownLine({ open: { shown: 1, all: 1 } }), "1 of 1 open order");
  assert.equal(totalLine({ found: 1, total: 1 }), "1 order");
});

test("a waiting order names what it comes after", () => {
  assert.equal(afterOf(order("app/a")), "");
  assert.equal(afterOf(order("app/a", { waitsFor: [{ slug: "first" }] })), "After first");
  assert.equal(afterOf(order("app/a", { waitsFor: [{ slug: "first" }, { slug: "next" }] })), "After first +1");
});

test("the line under \"Nothing needs you\" counts the work in progress", () => {
  const rest = " The factory will ask when a decision is yours.";
  assert.equal(quietLine(0), `Nothing is in progress.${rest}`);
  assert.equal(quietLine(1), `1 order is in progress.${rest}`);
  assert.equal(quietLine(4), `4 orders are in progress.${rest}`);
});

test("a reason reads as a sentence, and the arrow keys go around a list", () => {
  assert.equal(asSentence("the check failed"), "The check failed.");
  assert.equal(asSentence("Merge them?"), "Merge them?");
  const choices = [["a", "A"], ["b", "B"]];
  assert.equal(stepChoice(choices, "a", 1), "b");
  assert.equal(stepChoice(choices, "a", -1), "b");
  assert.equal(stepChoice(choices, "b", 1), "a");
});

test("bold and code are split into runs, and an unclosed mark or a glob shows as typed", () => {
  const run = (text, bold = false, code = false) => ({ text, bold, code });
  assert.deepEqual(markRuns("Run **`churn check` now** or `a ** b`."), [
    run("Run "), run("churn check", true, true), run(" now", true), run(" or "), run("a ** b", false, true), run("."),
  ]);
  for (const plain of ["**open", "a `tick", "2 ** 3 ** 4", "packages/** and test/**/*.js"]) {
    assert.deepEqual(markRuns(plain), [run(plain)]);
  }
});
