import assert from "node:assert/strict";
import { test } from "node:test";
import {
  lineOf, type LineMember, type LineOrder, type LineRepo, type LineRequest, needsOf,
} from "../src/dashboard-line.ts";

const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 10, minute)).toISOString();

type Task = LineOrder["tasks"][number];
const task = (role: string, state: Task["state"], ...attempts: [result: string, minute: number][]): Task => (
  { role, state, attempts: attempts.map(([result, minute]) => ({ result, startedAt: at(minute) })) }
);

const order = (id: string, fields: Partial<LineOrder> = {}): LineOrder => ({
  order: id, slug: id, title: `The ${id}`, state: "open", reason: null, ownerAction: null, hold: null, mergeable: false,
  merge: null, mergeFailure: null, foreman: null, tasks: [], ...fields,
});

const repo = (...orders: LineOrder[]): LineRepo[] => [{ repo: "/r", name: "r", orders }];

const request = (id: string, fields: Partial<LineRequest> = {}): LineRequest => ({
  request: id, repo: "/r", name: "r", text: `Words of ${id}\nmore`, state: "running", updatedAt: at(9), entries: [], ...fields,
});

const member = (orderId: string, featureId: string | null = null, landing = 0): LineMember => (
  { orderId, repo: "/r", featureId, featureTitle: featureId && `Feature ${featureId}`, landing }
);

const line = (orders: LineOrder[], groups = orders.map((o) => [member(o.order)])) => lineOf(repo(...orders), [], groups);
const stations = (fields: Partial<LineOrder>) => line([order("a", fields)])[0]!.stations;

test("blocked orders come before ready ones, and each has its command", () => {
  const blocked = (id: string, kind: "merge" | "reply" | "fix", reason = "why") =>
    order(id, { state: "blocked", ownerAction: { kind }, reason });
  const needs = needsOf(repo(
    order("ready", { mergeable: true }),
    blocked("merge", "merge"),
    blocked("reply", "reply"),
    blocked("fix", "fix", "Run `sf say x --text-file <file>`, then `sf merge fix`, not `ls`."),
    blocked("bare", "fix", "broken"),
  ), []);
  assert.deepEqual(needs.map((need) => [need.id, need.ask, need.command]), [
    ["merge", "Merge", "sf merge merge"],
    ["reply", "Reply", "sf say reply --text-file <file>"],
    ["fix", "Fix", "sf merge fix"],
    ["bare", "Fix", "sf say bare --text-file <file>"],
    ["ready", "Merge", "sf merge ready"],
  ]);
});

test("asked and drafted requests need the owner", () => {
  const needs = needsOf([], [
    request("q", { state: "asked", entries: [{ kind: "questions", questions: [{ question: "Which?" }, { question: "Why?" }] }] }),
    request("d", { state: "drafted", entries: [{ kind: "feature", feature: { title: "The draft" } }] }),
    request("running"),
    request("done", { state: "handed_in" }),
  ]);
  assert.deepEqual(needs.map(({ id, title, reason, command }) => [id, title, reason, command]), [
    ["q", "Words of q", "1. Which?\n2. Why?", "sf curate answer q --text-file <file>"],
    ["d", "The draft", "Words of d", "sf curate hand-in d"],
  ]);
});

test("held, merging, deciding and unfixed orders are not ready", () => {
  const needs = needsOf(repo(
    order("held", { mergeable: true, hold: {} }),
    order("held-block", { state: "blocked", hold: {} }),
    order("merging", { mergeable: true, merge: { doing: "waiting" } }),
    order("merging-block", { state: "blocked", merge: { doing: "checking" } }),
    order("deciding", { mergeable: true, foreman: {} }),
    order("unfixed", {
      mergeable: true,
      mergeFailure: { at: at(5) },
      tasks: [task("implementer", "passed", ["reported", 1], ["not_started", 6])],
    }),
    order("fixed", {
      mergeable: true,
      mergeFailure: { at: at(5) },
      tasks: [task("implementer", "passed", ["reported", 6])],
    }),
  ), []);
  assert.deepEqual(needs.map((need) => need.id), ["fixed"]);
});

test("roles map to stations, and any other role builds", () => {
  const found = stations({
    tasks: [task("spiker", "passed"), task("designer", "running"), task("reviewer", "passed"), task("tester-fixer", "waiting")],
  });
  assert.deepEqual(found, {
    request: { state: "done" },
    plan: { state: "done" },
    build: { state: "running", done: 0, of: 1 },
    review: { state: "done" },
    test: { state: "pending" },
    gate: { state: "pending" },
  });
});

test("a later success clears a failure, and a waiting step keeps a station open", () => {
  assert.deepEqual(stations({ tasks: [task("implementer", "failed"), task("implementer", "passed")] }).build,
    { state: "done", done: 1, of: 2 });
  assert.deepEqual(stations({ tasks: [task("implementer", "passed"), task("implementer", "failed")] }).build,
    { state: "failed", done: 1, of: 2 });
  assert.deepEqual(
    stations({ tasks: [task("implementer", "failed"), task("implementer", "passed"), task("implementer", "waiting")] }).build,
    { state: "pending", done: 1, of: 3 },
  );
  assert.equal(stations({ tasks: [task("planner", "failed"), task("spiker", "passed")] }).plan.state, "failed");
});

test("the gate shows the merge, or a failure that no worker has followed", () => {
  const failure = { mergeFailure: { at: at(5) } };
  assert.equal(stations({ merge: { doing: "checking" } }).gate.state, "running");
  assert.equal(stations({ merge: { doing: "waiting" } }).gate.state, "waiting");
  assert.equal(stations(failure).gate.state, "failed");
  assert.equal(stations({ ...failure, tasks: [task("implementer", "running", ["running", 6])] }).gate.state, "pending");
  assert.equal(stations({}).gate.state, "pending");
});

test("a one-order feature is one row", () => {
  const rows = line([order("a", { tasks: [task("implementer", "passed")] })], [[member("a", "f", 1)]]);
  assert.deepEqual(rows.map((row) => [row.id, row.kind, row.title, row.stations.build.state]),
    [["f", "feature", "Feature f", "done"]]);
});

test("slices share a row with their landing order, without the cancelled ones", () => {
  const group = [member("s1", "f"), member("s2", "f"), member("s3", "f"), member("land", "f", 1)];
  const passed = [task("implementer", "passed"), task("reviewer", "passed")];
  const orders = [
    order("s1", { state: "merged", tasks: passed }),
    order("s2"),
    order("s3", { state: "cancelled", tasks: [task("implementer", "failed")] }),
    order("land"),
  ];
  const [row, ...rest] = line(orders, [group]);
  assert.deepEqual(rest, []);
  assert.deepEqual(row!.stations.build, { state: "pending", done: 1, of: 1 });
  assert.equal(row!.stations.review.state, "pending");

  orders[1] = order("s2", { tasks: passed });
  const [done] = line(orders, [group]);
  assert.equal(done!.stations.build.state, "done");
  assert.equal(done!.stations.review.state, "done");
});

test("rows are sorted by tone, and a running request is on the line", () => {
  const orders = [
    order("waiting"),
    order("held", { hold: {} }),
    order("running", { tasks: [task("implementer", "running", ["not_started", 1], ["running", 3])] }),
    order("needed", { state: "blocked" }),
    order("merged", { state: "merged" }),
  ];
  const rows = lineOf(repo(...orders), [request("q")], orders.map((o) => [member(o.order)]));
  assert.deepEqual(rows.map((row) => [row.id, row.tone, row.since]), [
    ["needed", "attention", null],
    ["running", "running", at(3)],
    ["q", "running", at(9)],
    ["held", "held", null],
    ["waiting", "waiting", null],
  ]);
  assert.equal(rows[2]!.stations.request.state, "running");
});
