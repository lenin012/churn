// The rules lanes-14 to lanes-18 and lanes-23 to lanes-25 of docs/rules-catalogue.md: the owner gate of a lane, and lane
// definitions from the curator to the last task. lanes-19 to lanes-22 are proved in packages/definition/test.
import { factoryFile, factoryYaml } from "./landing-16-30-fixtures.ts";
import { laned } from "./lanes-14-25-fixtures.ts";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { FeatureDraft, LaneDefinitionDraft, OrderDraft } from "../../src/draft.ts";

const {
  addTask, applyFullFailure, holdOrder, mergeRefusal, optInFullChecks, orderById, ordersInLane, releaseOrder, requestById,
  requestEntries, setMerged, setPeriodRequest,
} = await import("../../src/db.ts");
const { handInDraft } = await import("../../src/curate.ts");
const { withPreview } = await import("../../src/lane-authoring.ts");

type Laned = ReturnType<typeof laned>;
const actors = ["owner", "foreman"] as const;
const inGate = { lane: "ui" };

const refusal = ({ db, orderId }: Laned, by: (typeof actors)[number]) => mergeRefusal(db, orderId, by, true, { gate: true });
const merges = (commands: string[]) => commands.filter((command) => command.startsWith("merge-run"));

const noApproval = /the owner gate has no approval of the latest review/;
const notApproved: [what: string, reach: (l: Laned) => Promise<void>, foreman?: RegExp][] = [
  ["a gate that never opened", async (l) => {
    l.work([], "builder");
    l.review();
  }],
  // The order is blocked at its gate, which alone stops the foreman.
  ["a gate without an answer", (l) => l.toGate(), /the work order is blocked/],
  ["a negative answer", async (l) => {
    await l.toGate();
    l.answer("redo", "Move the button.");
  }],
  ["an affirmative answer to an earlier review", async (l) => {
    await l.toGate();
    l.answer("ship");
    l.review();
  }],
];

for (const [what, reach, foreman = noApproval] of notApproved) {
  test(`lanes-14 neither the owner nor the foreman merges after ${what}`, async (t) => {
    const l = laned(t, {}, inGate);
    await reach(l);
    assert.match(refusal(l, "owner")!, noApproval);
    assert.match(refusal(l, "foreman")!, foreman);
    for (const by of actors) assert.equal(l.ask(by), refusal(l, by));
    assert.deepEqual(l.all("SELECT * FROM merges"), []);
  });
}

test("lanes-14 the affirmative answer to the latest review lets either of them merge", async (t) => {
  for (const by of actors) {
    const l = laned(t, { checks: { test: {} } }, inGate);
    await l.toGate();
    l.answer("ship");
    for (const actor of actors) assert.equal(refusal(l, actor), undefined);
    await l.merge(by);
    l.landed(l.git.at("churn/a"));
  }
});

test("lanes-14 an attempt after the gate opened voids the answer, also one that commits nothing or comes after the ask", async (t) => {
  for (const by of actors) {
    for (const asked of [false, true]) {
      const l = laned(t, {}, inGate);
      await l.toGate();
      l.answer("ship");
      if (asked) assert.equal(l.ask(by), undefined);
      l.idle();
      if (asked) await l.run(by);
      else assert.match(l.ask(by)!, /a task ran after the owner gate opened/);
      assert.match(refusal(l, by)!, /a task ran after the owner gate opened/);
      assert.equal(orderById(l.db, l.orderId).state, "open");
      assert.equal(l.git.at("main"), l.first);
    }
  }
});

/** An approved order with a screenshot and its mockup, and with a commit on main that the merge must rebase onto. */
async function approvedWithEvidence(t: TestContext) {
  const l = laned(t, { checks: { test: {} } }, { ...inGate, main: { "mockup.png": "mock" } });
  const evidence = join(l.paths.order("a"), "evidence");
  const shot = join(evidence, "home.png");
  mkdirSync(evidence, { recursive: true });
  writeFileSync(shot, "shot");
  const items = [{ name: "Home", file: "home.png", reference: "mockup.png" }];
  writeFileSync(join(evidence, "manifest.json"), JSON.stringify({ items }));
  await l.toGate();
  l.answer("ship");
  const reviewed = l.git.at("churn/a");
  l.git.commit("main", { "other.txt": "other" });
  return { ...l, shot, reviewed };
}

test("lanes-15 a clean rebase of what was approved lands, for the owner and for the foreman", async (t) => {
  for (const by of actors) {
    const l = await approvedWithEvidence(t);
    await l.merge(by);
    const head = l.git.at("churn/a");
    assert.notEqual(head, l.reviewed);
    assert.equal(l.git.rebases, 1);
    l.landed(head);
  }
});

type Approved = Awaited<ReturnType<typeof approvedWithEvidence>>;
const otherEvidence = "the evidence or a mockup is not what was approved at the owner gate";
const changes: [what: string, change: (l: Approved) => void, why: string | RegExp][] = [
  ["diff", (l) => l.git.commit("churn/a", { "a.txt": "b" }), "the change is not the one approved at the owner gate"],
  ["evidence file", (l) => writeFileSync(l.shot, "another shot"), otherEvidence],
  ["mockup, which the rebase brings", (l) => l.git.commit("main", { "mockup.png": "another mock" }), otherEvidence],
  ["evidence file that is gone", (l) => rmSync(l.shot), /^the evidence approved at the owner gate cannot be read: .*is missing/],
];

for (const [what, change, why] of changes) {
  test(`lanes-15 after a clean rebase, a changed ${what} stops the landing before any check`, async (t) => {
    const l = await approvedWithEvidence(t);
    change(l);
    const tip = l.git.at("main");
    await l.merge();
    const [failure, ...more] = l.failures();
    assert.deepEqual([failure.cause, more], ["review", []]);
    if (typeof why === "string") assert.equal(failure.why, why);
    else assert.match(failure.why, why);
    assert.deepEqual([l.git.rebases, l.checks(), l.git.at("main")], [1, [], tip]);
    assert.equal(orderById(l.db, l.orderId).state, "open");
  });
}

test("lanes-15 evidence that changes while the checks run stops the landing, and lands once it is as approved again", async (t) => {
  const l = await approvedWithEvidence(t);
  const tip = l.git.at("main");
  l.git.on.checking = () => writeFileSync(l.shot, "another shot");
  await l.merge();
  assert.deepEqual(l.failures(), [{ cause: "review", why: otherEvidence }]);
  assert.deepEqual([l.checks(), l.git.at("main")], [["test"], tip]);

  delete l.git.on.checking;
  writeFileSync(l.shot, "shot");
  await l.merge();
  l.landed(l.git.at("churn/a"));
});

test("lanes-16 an approved change lands only after every declared check has passed on it", async (t) => {
  for (const by of actors) {
    const l = laned(t, { checks: { test: {}, lint: {} } }, inGate);
    await l.toGate();
    l.answer("ship");
    // No task named it.
    l.git.failing.add("lint");
    await l.merge(by);
    assert.deepEqual(l.failures().map(({ cause, checks }) => [cause, checks[0].name]), [["check", "lint"]]);
    assert.deepEqual([l.checks(), l.git.at("main")], [["test", "lint"], l.first]);

    l.git.failing.clear();
    await l.merge("owner");
    const head = l.git.at("churn/a");
    l.landed(head);
    // The pass of `test` was on this very commit, so it counts.
    assert.deepEqual(l.git.ran, [{ check: "lint", commit: head }]);
  }
});

test("lanes-16 the owner's hold defers an approved merge until the release", async (t) => {
  const l = laned(t, {}, inGate);
  await l.toGate();
  l.answer("ship");
  holdOrder(l.db, l.orderId, "owner");
  assert.deepEqual(merges(await l.wake()), []);
  for (const by of actors) assert.match(l.ask(by)!, /the owner holds the work order/);
  assert.equal(orderById(l.db, l.orderId).state, "open");
  assert.equal(l.git.at("main"), l.first);

  releaseOrder(l.db, l.orderId);
  assert.equal(merges(await l.wake()).length, 1);
});

test("lanes-17 the directions of a revision are in the brief of the worker who revises, and not in the reviewer's", async (t) => {
  const initial = laned(t, {}, inGate);
  const first = await initial.starts("builder");
  assert.ok(!first.brief.includes("The owner's directions"), first.brief);
  assert.ok(!first.brief.includes("Move the button."), first.brief);
  const l = laned(t, {}, inGate);
  await l.toGate();
  l.answer("redo", "Move the button.");
  const builder = await l.starts("builder");
  assert.ok(builder.brief.includes("## The owner's directions\n\nMove the button."), builder.brief);
  l.git.commit("churn/a", { "a.txt": "moved" });
  l.end(builder.id);
  const reviewer = await l.starts("reviewer");
  assert.ok(!reviewer.brief.includes("Move the button."), reviewer.brief);
  assert.ok(!reviewer.brief.includes("The owner's directions"), reviewer.brief);
});

const common = {
  title: "Two screens", need: "Screens are missing.", evidence: [], decisions: { follows: [], needs_adr: null },
  assumptions: [], decided: [],
};
const slice = (id: string, after: string[], kind: OrderDraft["kind"] = "feat"): FeatureDraft["slices"][number] => ({
  id, title: `Slice ${id}`, kind, change: "c", outcome: "o", proof: { check: "inspect", where: "a.txt", shows: "s" },
  touches: [], adds: [], after,
});

/** What a feature of two slices becomes in the lane. `docs` and `ui` both verify, and only `ui` has an owner gate. */
async function handedFeature(t: TestContext, lane: "docs" | "ui", first: OrderDraft["kind"]) {
  const l = laned(t);
  const factory = JSON.parse(factoryYaml({}));
  for (const name of ["docs", "ui"]) {
    const { stages } = factory["x-churn"].lanes[name].blueprint;
    stages.work.to = "fix";
    stages.fix = { worker: "tester-fixer", prompt: "Verify.", to: "review" };
  }
  l.declare("factory.yaml", JSON.stringify(factory));
  const feature = { ...common, slices: [slice("s1", [], first), slice("s2", ["s1"])] };
  const requestId = l.drafted({ kind: "feature", feature });
  const orders = await handInDraft(l.paths, l.db, requestId, { lane, wake: () => {} });
  const count = (table: string) => l.all(`SELECT * FROM ${table}`).length;
  return {
    titles: orders.map(({ orderId }) => orderById(l.db, orderId).title),
    lanes: new Set(orders.map(({ orderId }) => orderById(l.db, orderId).lane)),
    waits: orders.map(({ waits }) => waits),
    records: ["one_order_features", "features", "feature_slices"].map(count),
  };
}

test("lanes-18 in a gated lane each slice of a feature is an order of its own, on no feature branch", async (t) => {
  for (const kind of ["feat", "spike"] as const) {
    assert.deepEqual(await handedFeature(t, "ui", kind), {
      titles: ["Slice s1", "Slice s2"], lanes: new Set(["ui"]), waits: [false, true], records: [0, 0, 0],
    });
  }
});

test("lanes-18 without the gate, the same feature is one order, or with a spike lands on a feature branch", async (t) => {
  const whole = await handedFeature(t, "docs", "feat");
  assert.deepEqual([whole.titles, whole.records], [["Two screens"], [1, 0, 0]]);
  const spiked = await handedFeature(t, "docs", "spike");
  assert.deepEqual([spiked.titles, spiked.records], [["Slice s1", "Slice s2", "Land Two screens"], [0, 1, 2]]);
});

const release: LaneDefinitionDraft = {
  operation: "add", lane: "release", goal: "Release it.",
  stages: [{ id: "ship", role: "builder", purpose: "Release.", checks: ["test"] }],
  new_roles: [], checks: [], approvals: [],
};
const editOf = (operation: "change" | "remove", lane: string): LaneDefinitionDraft =>
  ({ ...release, operation, lane, ...(operation === "remove" && { goal: "", stages: [] }) });

/** The work order that proposes the lane definition, as the curator's model gives it. */
const proposal = (lane_definition?: LaneDefinitionDraft, extra: Partial<OrderDraft> = {}): OrderDraft => ({
  ...common, title: "Edit a lane", kind: "chore",
  evidence: [{ claim: "The account.", file: ".factory/factory.yaml", quote: '"account":"personal"' }],
  outcome: [{ id: "o1", text: "The lane is as asked." }],
  acceptance: [{ outcome: "o1", check: "inspect", where: ".factory/factory.yaml", shows: "the lane" }],
  scope: { change: [".factory/factory.yaml"], add: [], leave: [] },
  ...(lane_definition && { lane_definition }), ...extra,
});

/** A factory with a curator that may not read what the spiker is told. */
function curating(t: TestContext) {
  const checks = { test: { run: "secret-command", level: "station" } } as const;
  const l = laned(t, { layered: true, checks });
  l.declare("workers/curator/worker.md", `---
description: The curator.
harness: { type: pi, model: fake/fake }
x-churn: { permissions: { deny: ["Read(.factory/workers/spiker/**)"] } }
---
Draft it.
`);
  return l;
}
const refused = (call: Promise<string>) => call.then(() => "", (error: Error) => error.message);

test("lanes-23 an ordinary run may draft a lane definition, and is told no more of the definition than its outline", async (t) => {
  const l = curating(t);
  let told: any;
  let offered = false;
  const { state, entry } = await l.curated(l.request("Add a release lane."), async (call, context, parameters) => {
    told = context.definition;
    offered = "lane_definition" in parameters.properties;
    await call("propose_order", proposal(release));
  });
  assert.deepEqual([offered, state, entry.order.lane_definition], [true, "drafted", release]);

  assert.deepEqual(Object.keys(told).sort(), ["checks", "files", "lanes", "roles"]);
  assert.deepEqual(told.checks, ["test"]);
  assert.deepEqual(told.lanes.docs, {
    goal: "Change something.",
    stages: [{ id: "work", role: "builder", checks: [] }, { id: "review", role: "reviewer", checks: [] }],
    checks: ["test"],
  });
  assert.deepEqual(told.roles.builder, { kind: "implement", description: "The builder." });
  assert.deepEqual(told.roles.spiker, { kind: "custom", description: "" });
  assert.ok(told.files.includes(".factory/workers/builder/worker.md"));
  assert.ok(!told.files.includes(".factory/workers/spiker/worker.md"));
  // Of the instructions, the prompts of stages and gates, and the commands.
  for (const hidden of ["Do what the brief says.", "Do it.", "Look.", "secret-command"]) {
    assert.ok(!JSON.stringify(told).includes(hidden), hidden);
  }
});

test("lanes-23 the run of a repair request may draft no lane definition, and is told nothing of it", async (t) => {
  const l = curating(t);
  const requestId = l.request("Repair the release lane.", "external");
  optInFullChecks(l.db, l.repo, l.first, 10);
  setPeriodRequest(l.db, applyFullFailure(l.db, l.repo, l.first, "run")!.periodId, requestId);
  let seen: unknown[] = [];
  let why = "";
  const { state, entry } = await l.curated(requestId, async (call, context, parameters) => {
    seen = [context.definition, Object.keys(context.lanes!), "lane_definition" in parameters.properties];
    why = await refused(call("propose_order", proposal(editOf("change", "docs"))));
    await call("propose_order", proposal(undefined, { lane: "integration", lane_reason: "It repairs." }));
  });
  assert.deepEqual(seen, [undefined, ["integration"], false]);
  assert.match(why, /This run cannot propose a lane definition\./);
  assert.deepEqual([state, entry.order.lane, entry.order.lane_definition], ["drafted", "integration", undefined]);
});

test("lanes-23 only the owner's own words name a lane to add", async (t) => {
  const l = curating(t);
  for (const [text, origin, named] of [
    ["Add a release lane.", "owner", true], ["Add a lane.", "owner", false], ["Add a release lane.", "external", false],
  ] as const) {
    let why = "";
    const { state } = await l.curated(l.request(text, origin), async (call) => {
      why = await refused(call("propose_order", proposal(release)));
    });
    assert.equal(state, named ? "drafted" : "failed");
    if (named) assert.equal(why, "");
    else assert.match(why, /The owner has not named the lane "release"; ask the owner/);
  }
});

test("lanes-23 Churn writes the preview and the orders that a removal affects, whatever the model says of them", async (t) => {
  const l = curating(t);
  const { orderId } = l.order("open", { lane: "docs" });
  setMerged(l.db, l.order("landed", { lane: "docs" }).orderId, "commit");
  l.order("elsewhere", { lane: "ui" });
  const invented = [{ order: "t/made-up", title: "Made up", state: "open" }];
  const { entry } = await l.curated(l.request("Remove the docs lane."), (call) =>
    call("propose_order", proposal(editOf("remove", "docs"), { affected_orders: invented })));
  assert.deepEqual(entry.order.affected_orders, [{ order: orderId, title: "open", state: "open" }]);
  assert.deepEqual(entry.order.outcome.map(({ text }: { text: string }) => text), [
    "The lane is as asked.",
    'Remove the lane "docs".',
    `The open order ${orderId}, "open", is in the lane "docs".`,
    'Warning: removing the lane "docs" blocks the landing of its orders until the lane is back.',
  ]);
});

/** Hands in, and gives the orders that were made. */
const handIn = (l: Laned, requestId: string, lane?: string) =>
  handInDraft(l.paths, l.db, requestId, { lane, wake: () => {} });
const draftOf = (l: Laned, definition: LaneDefinitionDraft) => {
  const affected = definition.operation === "remove" ? ordersInLane(l.db, l.repo, definition.lane) : [];
  return l.drafted({ kind: "order", order: withPreview(proposal(definition), affected) });
};
const orderCount = (l: Laned) => l.all("SELECT order_id FROM orders").length;

test("lanes-24 Hand in of a lane definition refuses a lane, and without one makes one order in no lane", async (t) => {
  const l = laned(t);
  const requestId = draftOf(l, release);
  const before = orderCount(l);
  await assert.rejects(handIn(l, requestId, "docs"), /takes no --lane/);
  assert.deepEqual([orderCount(l), requestById(l.db, requestId).state], [before, "drafted"]);

  const [made, ...more] = await handIn(l, requestId);
  assert.deepEqual([orderById(l.db, made!.orderId).lane, more], [null, []]);
  assert.equal(orderCount(l), before + 1);
});

test("lanes-24 Hand in checks the operation against the lanes that are declared then", async (t) => {
  const stale: [draft: LaneDefinitionDraft, edit: (lanes: Record<string, unknown>) => void, why: RegExp][] = [
    [release, (lanes) => (lanes.release = lanes.docs), /The lane "release" is already declared/],
    [editOf("change", "docs"), (lanes) => delete lanes.docs, /The lane "docs" is not declared, so there is nothing to change/],
    [editOf("remove", "docs"), (lanes) => delete lanes.docs, /The lane "docs" is not declared, so there is nothing to remove/],
  ];
  for (const [definition, edit, why] of stale) {
    const l = laned(t);
    const requestId = draftOf(l, definition);
    const before = orderCount(l);
    const factory = JSON.parse(factoryYaml({}));
    edit(factory["x-churn"].lanes);
    l.declare("factory.yaml", JSON.stringify(factory));
    await assert.rejects(handIn(l, requestId), why);
    assert.deepEqual([orderCount(l), requestById(l.db, requestId).state], [before, "drafted"]);

    l.declare("factory.yaml", factoryYaml({}));
    assert.equal((await handIn(l, requestId)).length, 1);
  }
});

test("lanes-24 a removal is refused when an order that the draft did not show is in the lane, and the refreshed draft is handed in", async (t) => {
  const l = laned(t);
  const shown = l.order("shown", { lane: "docs" }).orderId;
  const requestId = draftOf(l, editOf("remove", "docs"));
  const late = l.order("late", { lane: "docs" }).orderId;
  const before = orderCount(l);
  await assert.rejects(handIn(l, requestId), /more orders are now in lane "docs"; read the refreshed draft/);
  assert.deepEqual([orderCount(l), requestById(l.db, requestId).state], [before, "drafted"]);

  const { order } = requestEntries(l.db, requestId).at(-1) as unknown as { order: OrderDraft };
  assert.deepEqual(order.affected_orders!.map((affected) => affected.order), [shown, late]);
  assert.ok(order.outcome.some(({ text }) => text.includes(late)));
  assert.equal((await handIn(l, requestId)).length, 1);
});

test("lanes-24 a removal goes on when an order that the draft showed has left the lane", async (t) => {
  const l = laned(t);
  const { orderId } = l.order("shown", { lane: "docs" });
  const requestId = draftOf(l, editOf("remove", "docs"));
  setMerged(l.db, orderId, "commit");
  assert.equal((await handIn(l, requestId)).length, 1);
});

const broken = JSON.stringify({ ...JSON.parse(factoryYaml({})), blueprint: { worker: "nobody", start: { to: "gone" }, stages: {} } });

/** The order `t/a`, which was handed in to edit a lane, or without `definition` to do ordinary work. */
function editing(t: TestContext, definition?: LaneDefinitionDraft) {
  const l = laned(t);
  const requestId = l.drafted({ kind: "order", order: proposal(definition) });
  l.db.prepare("INSERT INTO request_orders (order_id, request_id) VALUES (?, ?)").run(l.orderId, requestId);
  const leaves = (text: string) => () => void l.git.commit("churn/a", { [factoryFile]: text });
  return { ...l, leaves };
}

test("lanes-25 the last task of a lane definition passes only if the definition that it leaves loads", async (t) => {
  const l = editing(t, release);
  const failed = await l.wrapped("implementer", l.leaves(broken));
  assert.deepEqual([failed.code, failed.task], [1, "failed"]);
  assert.match(failed.error!, /invalid factory definition at [0-9a-f]{7}: \.factory\/factory\.yaml/);

  const passed = await l.wrapped("implementer", l.leaves(factoryYaml({ checks: { test: {} } })));
  assert.deepEqual(passed, { code: 0, task: "passed", error: undefined });
});

test("lanes-25 an earlier task of a lane definition, or a task of another order, passes whatever definition it leaves", async (t) => {
  const earlier = editing(t, release);
  for (const role of ["planner", "implementer"]) addTask(earlier.db, earlier.orderId, { role, brief: "b", checks: [] });
  assert.deepEqual(await earlier.wrapped("planner", earlier.leaves(broken)), { code: 0, task: "passed", error: undefined });
  // Now the other task is the last one, and the definition is as the earlier one left it.
  assert.equal((await earlier.wrapped("implementer", () => {})).task, "failed");

  const other = editing(t);
  assert.deepEqual(await other.wrapped("implementer", other.leaves(broken)), { code: 0, task: "passed", error: undefined });
});
