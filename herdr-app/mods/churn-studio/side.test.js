import assert from "node:assert/strict";
import { test } from "node:test";
import { attentionOf } from "./attention.js";
import { age, agentRows, machineGroups, moveIndex, neighbor, sidebarList, sidebarOrders, spaceNeeds } from "./side-model.js";

const task = (role, state, result, startedAt = "2026-12-28T10:00:00Z") =>
  ({ role, state, attempts: result ? [{ result, startedAt }] : [], proofs: [] });
const order = (id, more) => ({ order: `demo/${id}`, slug: id, state: "open", tasks: [], updatedAt: "2026-12-28T10:00:00Z", ...more });
const space = (id, machine = null, more = {}) => ({ id, machine, name: id, folder: "", ...more });

test("every order that needs the owner is listed first, and then those in progress", () => {
  const projects = [{
    repo: "/demo", name: "demo", label: "demo", requests: [],
    orders: [
      order("running", { tasks: [task("implementer", "running", "running")] }),
      order("waiting"),
      order("stuck", { state: "blocked", tasks: [task("tester-fixer", "failed", "failed")] }),
      order("stopped", { state: "blocked", tasks: [task("planner", "failed", "failed")] }),
    ],
  }];
  const rows = sidebarOrders(projects, attentionOf(projects, Date.parse("2026-12-28T11:00:00Z")));
  assert.deepEqual(rows.map((r) => [r.name, r.station, r.needs]), [
    ["stuck", "Test", true],
    ["stopped", "Plan", true],
    ["running", "Build", false],
  ]);
  assert.equal(rows[2].since, Date.parse("2026-12-28T10:00:00Z"));
  assert.equal(rows[0].since, null);
});

test("ages", () => {
  assert.deepEqual([0, 61_000, 3_600_000, 90_000_000].map(age), ["<1m", "1m", "1h", "1d"]);
});

test("workspaces are grouped by machine, this computer first", () => {
  const groups = machineGroups(
    [space("a"), space("b", "build-box")],
    [{ name: null, layout: "ready" }, { name: "build-box", layout: "ready" }, { name: "laptop", layout: "unavailable" }],
    [{ name: "vault", state: "needs_login" }],
  );
  assert.deepEqual(groups.map((g) => [g.name, g.status, g.spaces.map((s) => s.id)]), [
    [null, "", ["a"]],
    ["build-box", "Connected", ["b"]],
    ["laptop", "Offline", []],
    ["vault", "Needs login", []],
  ]);
});

test("a workspace counts what waits in its own project", () => {
  const projects = [{ repo: "/code/demo", name: "demo", needs: 3 }];
  assert.equal(spaceNeeds(space("s", null, { folder: "/code/demo/src" }), projects), 3);
  assert.equal(spaceNeeds(space("s"), projects, "/code/demo"), 3);
  assert.equal(spaceNeeds(space("s"), projects, "/code/other"), 0);
  assert.equal(spaceNeeds(space("s", "build-box", { folder: "/code/demo" }), projects), 0);
});

test("a workspace moves only among those of its machine", () => {
  const spaces = [space("a"), space("b"), space("c", "build-box")];
  assert.equal(moveIndex(spaces, "b", "a"), 1);
  assert.equal(moveIndex(spaces, "a", "c"), null);
  assert.equal(moveIndex(spaces, "a", "a"), null);
  assert.equal(neighbor(spaces, "a", 1).id, "b");
  assert.equal(neighbor(spaces, "b", 1), null);
  assert.equal(neighbor(spaces, "c", -1), null);
});

test("plain agents: the most urgent first, and a tab name only where two names are alike", () => {
  const agent = (status, key, where, tab, seq = 0) =>
    ({ status, program: { agent: true, key }, space_name: where, tab_name: tab, since: 0, seq });
  const rows = agentRows([
    agent("working", "claude", "website", "1"),
    agent("done", "codex", "api", "1"),
    agent("blocked", "claude", "website", "2"),
  ], 360_000);
  assert.deepEqual(rows.map((r) => [r.name, r.note]), [
    ["claude · website · 2", "Needs you"],
    ["codex · api", "Done"],
    ["claude · website · 1", "6m"],
  ]);
});

test("the list has the orders, then every agent that is not a worker of one of them", () => {
  const projects = [{
    repo: "/demo", name: "demo", label: "demo", requests: [],
    orders: [order("running", { tasks: [{ ...task("implementer", "running"), attempts: [{ result: "running", terminal: "t1" }] }] })],
  }];
  const agent = (address) => ({ address, status: "idle", app: "claude-code", space_name: address, tab_name: "1", seq: 0 });
  const found = sidebarList(sidebarOrders(projects, []), [agent("t1"), agent("t2")], 0);
  assert.deepEqual(found.orders.map((o) => o.name), ["running"]);
  assert.deepEqual(found.agents.map((row) => row.name), ["claude-code · t2"]);
});
