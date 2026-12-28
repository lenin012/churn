import assert from "node:assert/strict";
import { test } from "node:test";
import type { FactoryDefinition, Lane } from "@churn/contracts";
import type { LaneDefinitionDraft, OrderDraft } from "../../src/draft.ts";
import { definitionFacts, laneGuide, laneOrderGoal, withPreview } from "../../src/lane-authoring.ts";

const definition: LaneDefinitionDraft = {
  operation: "add",
  lane: "docs",
  goal: "Write docs.",
  stages: [{ id: "write", role: "writer", purpose: "Write the page.", checks: ["links"] }],
  new_roles: [{ name: "writer", kind: "build", why: "None writes.", instructions: "Write plainly." }],
  checks: [{ name: "links", run: "npm run links", why: "Links break." }],
  approvals: [{ stage: "write", asks: "Is it clear?" }],
};
const order = (lane_definition: LaneDefinitionDraft): OrderDraft => ({
  lane_definition,
  title: "Add a docs lane",
  kind: "feat",
  need: "Docs have no route.",
  evidence: [],
  outcome: [{ id: "o1", text: "A lane exists." }],
  acceptance: [{ outcome: "o1", check: "inspect", where: ".factory/factory.yaml", shows: "the lane" }],
  scope: { change: [".factory/factory.yaml"], add: [], leave: [] },
  decisions: { follows: [], needs_adr: null },
  assumptions: [],
  decided: [],
});
const shown = (draft: OrderDraft) => draft.outcome.slice(1).map(({ text }) => text);

test("the preview of an added or changed lane says what it will be", () => {
  const rest = [
    "Its goal: Write docs.",
    "Stage write, by the role writer: Write the page. Checks: links.",
    "New role writer, of kind build: Write plainly.",
    "Added check links runs `npm run links`.",
    "The owner approves at the stage write: Is it clear?",
  ];
  assert.deepEqual(shown(withPreview(order(definition), [])), ['Add the lane "docs".', ...rest]);
  const changed = withPreview(order({ ...definition, operation: "change" }), []);
  assert.deepEqual(shown(changed), ['Change the lane "docs".', ...rest]);
});

test("the preview of a change names a dropped stage and a redefined check", () => {
  const before = { goal: "Docs.", start: "plan", stages: { plan: {}, write: {} }, checks: { links: {} } } as unknown as Lane;
  const rows = shown(withPreview(order({ ...definition, operation: "change" }), [], before));
  assert.ok(rows.includes("Stage plan is dropped."), rows.join("\n"));
  assert.ok(!rows.includes("Stage write is dropped."), rows.join("\n"));
  assert.ok(rows.includes("Changed check links runs `npm run links`."), rows.join("\n"));
});

test("the preview of a removal lists the affected orders and warns", () => {
  const removal = { ...definition, operation: "remove" as const, goal: "", stages: [], new_roles: [], checks: [], approvals: [] };
  const affected = [{ order: "t/one", title: "One", state: "blocked" }];
  const draft = withPreview(order(removal), affected);
  assert.deepEqual(shown(draft), [
    'Remove the lane "docs".',
    'The blocked order t/one, "One", is in the lane "docs".',
    'Warning: removing the lane "docs" blocks the landing of its orders until the lane is back.',
  ]);
  assert.deepEqual(draft.affected_orders, affected);
});

test("a preview replaces the one before, and every row has its acceptance", () => {
  const once = withPreview(order(definition), []);
  assert.deepEqual(withPreview(once, []), once);
  assert.deepEqual(once.outcome.map(({ id }) => id).slice(0, 3), ["o1", "lane_definition.1", "lane_definition.2"]);
  assert.deepEqual(once.acceptance.map(({ outcome }) => outcome), once.outcome.map(({ id }) => id));
});

test("the goal names the destination, and has the draft, the decisions and the guide but no preview", () => {
  const draft = withPreview(order(definition), []);
  for (const [homeCommit, destination] of [
    [null, /^## Destination\n\nChange only the `\.factory\/` files.*The owner merges/],
    ["abc", /^## Destination\n\n.*`\.churn-home\/\.factory\/`, and commit nothing.*`churn home approve`/],
  ] as const) {
    const goal = laneOrderGoal(draft, ["## The owner's decisions"], homeCommit, "# The guide");
    assert.match(goal, destination);
    assert.ok(goal.includes('"lane_definition"'));
    assert.ok(goal.endsWith("## The owner's decisions\n\n# The guide"));
    assert.ok(!goal.includes("lane_definition.1") && !goal.includes("affected_orders"), goal);
  }
});

test("the facts leave out hidden files, and hold no instructions or prompts", () => {
  const role = (name: string) => ({ name, kind: "implement", instructions: "Secret instructions." });
  const stage = { name: "write", role: "writer", prompt: "Secret prompt.", checks: ["links"] };
  const factory = {
    roles: { writer: role("writer"), private: role("private") },
    checks: { test: { run: "secret command" } },
    lanes: { docs: { goal: "Write docs.", stages: { write: stage }, checks: { test: {}, links: {} } } },
  } as unknown as FactoryDefinition;
  const worker = (description: string) => `---\ndescription: ${description}\n---\nSecret instructions.\n`;
  const facts = definitionFacts(factory, {
    ".factory/factory.yaml": "run: secret command\n",
    ".factory/workers/writer/worker.md": worker("Writes."),
    ".factory/workers/private/worker.md": worker("Hidden."),
  }, (path) => (path.includes("private") ? "denied" : undefined));
  assert.deepEqual(facts, {
    lanes: { docs: { goal: "Write docs.", stages: [{ id: "write", role: "writer", checks: ["links"] }], checks: ["test", "links"] } },
    roles: { writer: { kind: "implement", description: "Writes." }, private: { kind: "implement", description: "" } },
    checks: ["test"],
    files: [".factory/factory.yaml", ".factory/workers/writer/worker.md"],
  });
});

test("the guide is read from the package's assets", () => {
  assert.match(laneGuide(), /^# How to write a lane/);
});
