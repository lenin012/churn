import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import {
  featureDraft,
  groundFeature,
  groundOrder,
  orderDraft,
  type DefinitionFacts,
  type FeatureDraft,
  type LaneDefinitionDraft,
  type OrderDraft,
  type Rules,
} from "../../src/draft.ts";

const repo = mkdtempSync(join(tmpdir(), "churn-draft-"));
after(() => rmSync(repo, { recursive: true }));
mkdirSync(join(repo, "docs/adr"), { recursive: true });
writeFileSync(join(repo, "docs/adr/0030-journals.md"), "# Journals\n");
writeFileSync(join(repo, "docs/adr/0001-daemon.md"), "# Daemon\n\n- Status: superseded by [0030](0030-journals.md)\n");
writeFileSync(join(repo, "a.ts"), "export const  answer =\t42;\n");

const good: OrderDraft = {
  title: "Change the answer",
  kind: "fix",
  need: "The answer is wrong.",
  evidence: [{ claim: "The answer is 42.", file: "a.ts", quote: "export const answer = 42;" }],
  outcome: [{ id: "o1", text: "The answer is 43." }],
  acceptance: [{ outcome: "o1", check: "test", where: "a.test.ts", shows: "43" }],
  scope: { change: ["a.ts"], add: ["a.test.ts"], leave: ["docs/**"] },
  decisions: { follows: ["0030"], needs_adr: null },
  assumptions: [],
  decided: [],
};

const none: Rules = { mustAsk: [], publicNames: [], answers: "", exists: () => false };
const problems = (order: OrderDraft, rules = none) => groundOrder(order, repo, rules);
const many = (count: number) => Array.from({ length: count }, (_, i) => `new-${i}.ts`);

test("a grounded draft has no problem", () => {
  assert.deepEqual(problems(good), []);
});

test("a work order and a slice may be of kind spike", () => {
  const kinds = (schema: any): string[] => schema.properties.kind.enum;
  assert.ok(kinds(orderDraft).includes("spike"));
  assert.ok(kinds((featureDraft as any).properties.slices.items).includes("spike"));
});

test("a draft that names 10 files has no problem", () => {
  const order = structuredClone(good);
  order.scope.add = many(9);
  assert.deepEqual(problems(order), []);
});

const superseded = "ADR 0001 is superseded by 0030; do not rely on it.";

const cases: [string, (order: OrderDraft) => void, string][] = [
  [
    "an evidence path that leaves",
    (o) => (o.evidence[0]!.file = "../a.ts"),
    'The path "../a.ts" in evidence.file leaves the repository.',
  ],
  [
    "a changed path that leaves",
    (o) => (o.scope.change = ["../a.ts"]),
    'The path "../a.ts" in scope.change leaves the repository.',
  ],
  ["an added path that is absolute", (o) => (o.scope.add = ["/b.ts"]), 'The path "/b.ts" in scope.add leaves the repository.'],
  ["a left path that is absolute", (o) => (o.scope.leave = ["/etc"]), 'The path "/etc" in scope.leave leaves the repository.'],
  [
    "a test path that leaves",
    (o) => (o.acceptance[0]!.where = "x/../../a.test.ts"),
    'The path "x/../../a.test.ts" in acceptance.where leaves the repository.',
  ],
  [
    "an evidence file that is missing",
    (o) => (o.evidence[0]!.file = "b.ts"),
    'The path "b.ts" in evidence.file is not a file in the repository.',
  ],
  [
    "a changed path that is missing",
    (o) => (o.scope.change = ["b.ts"]),
    'The path "b.ts" in scope.change is not a file in the repository.',
  ],
  [
    "a changed path that is a directory",
    (o) => (o.scope.change = ["docs"]),
    'The path "docs" in scope.change is not a file in the repository.',
  ],
  ["a quote that is not in the file", (o) => (o.evidence[0]!.quote = "answer = 7"), 'The quote "answer = 7" does not occur in a.ts.'],
  ["an empty quote", (o) => (o.evidence[0]!.quote = " "), 'The quote " " does not occur in a.ts.'],
  [
    "evidence from a superseded ADR",
    (o) => (o.evidence[0] = { claim: "c", file: "docs/adr/0001-daemon.md", quote: "# Daemon" }),
    superseded,
  ],
  ["a followed ADR that is superseded", (o) => (o.decisions.follows = ["0001"]), superseded],
  ["an ADR that is missing", (o) => (o.decisions.follows = ["0099"]), 'decisions.follows "0099" has no file docs/adr/0099-*.md.'],
  ["an added path that exists", (o) => (o.scope.add = ["a.ts"]), 'The path "a.ts" in scope.add already exists.'],
  [
    "an acceptance of no outcome",
    (o) => o.acceptance.push({ outcome: "o9", check: "inspect", where: "a.ts", shows: "43" }),
    'acceptance.outcome "o9" is not the id of an outcome.',
  ],
  ["an outcome with no acceptance", (o) => o.outcome.push({ id: "o2", text: "More." }), 'Outcome "o2" has no acceptance.'],
  [
    "more files than the limit",
    (o) => (o.scope.add = many(10)),
    "This work order names 11 files, over the limit of 10; propose a feature that splits it.",
  ],
];

for (const [name, spoil, expected] of cases) {
  test(name, () => {
    const order = structuredClone(good);
    spoil(order);
    assert.deepEqual(problems(order), [expected]);
  });
}

const rules: Rules = { ...none, mustAsk: ["public_name"], publicNames: ["ERR_[A-Z_]+"] };
const naming = () => {
  const order = structuredClone(good);
  order.outcome[0]!.text = "The call fails with ERR_ANSWER.";
  order.acceptance[0]!.shows = "ERR_ANSWER";
  return order;
};
const unknown = (name: string) =>
  `"${name}" is a new public name that neither the repository nor the owner's answers contain; ask the owner, with your proposed name as the first option.`;

test("an assumption of a kind the owner decides", () => {
  const order = structuredClone(good);
  order.assumptions = [{ field: "outcome.o1", text: "The flag is --answer.", kind: "public_name" }];
  assert.deepEqual(problems(order, rules), [
    "The assumption on outcome.o1 is a public_name decision, which the owner makes in this repository; ask the owner about it.",
  ]);
});

test("an assumption of a kind the owner does not decide is accepted", () => {
  const order = structuredClone(good);
  order.assumptions = [{ field: "scope.add", text: "The test goes in a.test.ts.", kind: "placement" }];
  assert.deepEqual(problems(order, rules), []);
});

test("a new public name is refused once", () => {
  assert.deepEqual(problems(naming(), rules), [unknown("ERR_ANSWER")]);
});

const places: [string, (order: OrderDraft) => void][] = [
  ["the title", (o) => (o.title = "Add ERR_NEW")],
  ["an outcome", (o) => (o.outcome[0]!.text = "ERR_NEW")],
  ["where an acceptance is checked", (o) => (o.acceptance[0]!.where = "ERR_NEW")],
  ["what an acceptance shows", (o) => (o.acceptance[0]!.shows = "ERR_NEW")],
];

for (const [place, spoil] of places) {
  test(`a new public name in ${place}`, () => {
    const order = structuredClone(good);
    spoil(order);
    assert.deepEqual(problems(order, rules), [unknown("ERR_NEW")]);
  });
}

test("a public name in the owner's answers is accepted", () => {
  assert.deepEqual(problems(naming(), { ...rules, answers: "Use ERR_ANSWER." }), []);
});

test("a public name that the repository has is accepted", () => {
  assert.deepEqual(problems(naming(), { ...rules, exists: (name) => name === "ERR_ANSWER" }), []);
});

test("a decided entry before any answer", () => {
  const order = structuredClone(good);
  order.decided = [{ field: "outcome.o1", text: "43" }];
  assert.deepEqual(problems(order, rules), ["decided must be empty until the owner has answered a question."]);
});

test("a decided entry is accepted once the owner has answered", () => {
  const order = structuredClone(good);
  order.decided = [{ field: "outcome.o1", text: "43" }];
  assert.deepEqual(problems(order, { ...rules, answers: "43" }), []);
});

const slice = (id: string, touches: string[], adds: string[], afterIds: string[]): FeatureDraft["slices"][number] => ({
  id,
  title: `Slice ${id}`,
  kind: "feat",
  change: "Change it.",
  outcome: "It is changed.",
  proof: { check: "inspect", where: "a.ts", shows: "the change" },
  touches,
  adds,
  after: afterIds,
});

const feature: FeatureDraft = {
  title: "Change the answer",
  need: good.need,
  evidence: good.evidence,
  decisions: good.decisions,
  assumptions: [],
  decided: [],
  slices: [
    slice("s1", ["a.ts"], ["c.ts"], []),
    slice("s2", ["docs/adr/0030-journals.md"], ["b.test.ts"], []),
    slice("s3", ["c.ts"], [], ["s1"]),
    // Reaches what s1 adds and changes through s3.
    slice("s4", ["a.ts", "c.ts"], [], ["s3"]),
  ],
};
feature.slices[1]!.proof = { check: "test", where: "b.test.ts", shows: "43" };

test("a grounded feature has no problem", () => {
  assert.deepEqual(groundFeature(feature, repo, none), []);
});

test("a slice that names 10 files has no problem", () => {
  const draft = structuredClone(feature);
  draft.slices[1]!.adds.push(...many(8));
  assert.deepEqual(groundFeature(draft, repo, none), []);
});

const notEarlier = (other: string) => `Slice s2 is after ${other}, which is not an earlier slice.`;

const featureCases: [string, (draft: FeatureDraft) => void, string][] = [
  ["an id used twice", (f) => (f.slices[1]!.id = "s1"), "Slice id s1 is used twice."],
  ["an after that names a later slice", (f) => (f.slices[1]!.after = ["s3"]), notEarlier("s3")],
  ["an after that names no slice", (f) => (f.slices[1]!.after = ["s9"]), notEarlier("s9")],
  ["an after that names itself", (f) => (f.slices[1]!.after = ["s2"]), notEarlier("s2")],
  [
    "an added path that leaves",
    (f) => f.slices[1]!.adds.push("../x.ts"),
    `The path "../x.ts" in slice s2's adds leaves the repository.`,
  ],
  [
    "a touched path that leaves",
    (f) => f.slices[1]!.touches.push("/x.ts"),
    `The path "/x.ts" in slice s2's touches leaves the repository.`,
  ],
  [
    "a slice's test path that leaves",
    (f) => (f.slices[1]!.proof.where = "../b.test.ts"),
    `The path "../b.test.ts" in slice s2's proof.where leaves the repository.`,
  ],
  ["a slice that adds a path that exists", (f) => f.slices[2]!.adds.push("docs"), "Slice s3 adds docs, which already exists."],
  ["a path that two slices add", (f) => f.slices[2]!.adds.push("c.ts"), "Slices s1 and s3 both add c.ts."],
  [
    "a touched path that nothing before it adds",
    (f) => f.slices[1]!.touches.push("d.ts"),
    "Slice s2 touches d.ts, which is not a file in the repository and which no slice it waits for adds.",
  ],
  [
    "a slice over the file limit",
    (f) => f.slices[1]!.adds.push(...many(9)),
    "Slice s2 names 11 files, over the limit of 10; split it.",
  ],
  [
    "a test that the slice neither touches nor adds",
    (f) => (f.slices[1]!.proof.where = "other.test.ts"),
    "Slice s2 proves itself with other.test.ts, which it neither touches nor adds.",
  ],
  [
    "two slices on one file that do not wait",
    (f) => f.slices[0]!.touches.push("docs/adr/0030-journals.md"),
    "Slices s1 and s2 both change docs/adr/0030-journals.md and neither waits for the other; add one to the other's after, or move the change.",
  ],
  [
    "a feature's quote that is not in the file",
    (f) => (f.evidence = [{ claim: "c", file: "a.ts", quote: "answer = 7" }]),
    'The quote "answer = 7" does not occur in a.ts.',
  ],
];

for (const [name, spoil, expected] of featureCases) {
  test(name, () => {
    const draft = structuredClone(feature);
    spoil(draft);
    assert.deepEqual(groundFeature(draft, repo, none), [expected]);
  });
}

test("a feature's assumption of a kind the owner decides", () => {
  const draft = structuredClone(feature);
  draft.assumptions = [{ field: "slices.s1", text: "The flag is --answer.", kind: "public_name" }];
  assert.deepEqual(groundFeature(draft, repo, rules), [
    "The assumption on slices.s1 is a public_name decision, which the owner makes in this repository; ask the owner about it.",
  ]);
});

const needing = (needs: string | string[] | null, ...slices: (string | string[] | null)[]) => {
  const draft = structuredClone(feature);
  draft.decisions.needs_adr = needs;
  slices.forEach((value, index) => (draft.slices[index]!.needs_adr = value));
  return draft;
};

test("a work order may need no ADR, one, or a list of them", () => {
  for (const needs_adr of [null, "A store.", ["A store.", "A cache."]]) {
    const order = structuredClone(good);
    order.decisions.needs_adr = needs_adr;
    assert.deepEqual(problems(order), []);
  }
});

test("a feature's ADRs may be on one slice or split over slices", () => {
  assert.deepEqual(groundFeature(needing("A store.", "A  store. "), repo, none), []);
  assert.deepEqual(groundFeature(needing(["A store.", "A cache."], "A cache.", ["A store."]), repo, none), []);
});

test("a slice may leave needs_adr out", () => {
  const { required, properties } = (featureDraft as any).properties.slices.items;
  assert.ok(properties.needs_adr);
  assert.equal(required.includes("needs_adr"), false);
  assert.equal(Object.hasOwn(feature.slices[0]!, "needs_adr"), false);
  assert.deepEqual(groundFeature(feature, repo, none), []);
});

const blank = "decisions.needs_adr has an empty list or a blank description; describe each ADR, or use null.";
const blankSlice =
  "Slice s1's needs_adr has an empty list or a blank description; name each ADR that it writes, or leave it out.";

const adrCases: [string, FeatureDraft, string][] = [
  ["no slice has it", needing("A store."), 'No slice has "A store." in its needs_adr; add it to the slice that writes that ADR.'],
  [
    "two slices have it",
    needing("A store.", "A store.", "A store."),
    'The needs_adr of slices s1 and s2 has "A store."; give each ADR to one slice, once.',
  ],
  [
    "one slice has it twice",
    needing("A store.", ["A store.", "A store."]),
    'The needs_adr of slices s1 and s1 has "A store."; give each ADR to one slice, once.',
  ],
  [
    "the feature does not have it",
    needing(null, "A store."),
    'Slice s1 has "A store." in its needs_adr, which decisions.needs_adr does not have.',
  ],
  ["a blank description", needing("  "), blank],
  ["an empty list", needing([]), blank],
  ["a slice with a blank description", needing(null, "  "), blankSlice],
  ["a slice with an empty string", needing(null, ""), blankSlice],
  ["a slice with an empty list", needing(null, []), blankSlice],
  ["a slice with a blank entry beside its ADR", needing("A store.", ["A store.", " "]), blankSlice],
  ["a description twice", needing(["A store.", "A  store."], "A store."), 'decisions.needs_adr has "A store." twice.'],
];

for (const [name, draft, expected] of adrCases) {
  test(`a feature's ADR: ${name}`, () => {
    assert.deepEqual(groundFeature(draft, repo, none), [expected]);
  });
}

const slicePlaces: [string, (draft: FeatureDraft) => void][] = [
  ["a feature's title", (f) => (f.title = "Add ERR_NEW")],
  ["a slice's title", (f) => (f.slices[1]!.title = "Add ERR_NEW")],
  ["a slice's change", (f) => (f.slices[1]!.change = "Throw ERR_NEW.")],
  ["a slice's outcome", (f) => (f.slices[1]!.outcome = "ERR_NEW")],
  ["where a slice is checked", (f) => (f.slices[0]!.proof.where = "ERR_NEW")],
  ["what a slice shows", (f) => (f.slices[1]!.proof.shows = "ERR_NEW")],
];

for (const [place, spoil] of slicePlaces) {
  test(`a new public name in ${place}`, () => {
    const draft = structuredClone(feature);
    spoil(draft);
    assert.deepEqual(groundFeature(draft, repo, rules), [unknown("ERR_NEW")]);
  });
}

// Its `.factory` files are only in these facts, as with a project home; the disk of `repo` has none.
const definition: DefinitionFacts = {
  lanes: { docs: { goal: "Write docs.", stages: [{ id: "build", role: "implementer", checks: ["spell"] }], checks: ["spell"] } },
  roles: { implementer: { kind: "build", description: "Builds." } },
  checks: ["typecheck"],
  files: [".factory/factory.yaml", ".factory/workers/implementer/worker.md"],
};
const defining: Rules = { ...none, definition, request: "Add a Research lane." };

const added: LaneDefinitionDraft = {
  operation: "add",
  lane: "research",
  goal: "Answer questions.",
  stages: [{ id: "study", role: "researcher", purpose: "Find the answer.", checks: ["typecheck", "cite"] }],
  new_roles: [{ name: "researcher", kind: "implement",why: "None reads papers.", instructions: "Read, then report." }],
  checks: [{ name: "cite", run: "npm run cite", why: "Claims need sources." }],
  approvals: [{ stage: "study", asks: "Is the answer enough?" }],
};
const changed: LaneDefinitionDraft = {
  operation: "change",
  lane: "docs",
  goal: "Write better docs.",
  stages: [{ id: "build", role: "implementer", purpose: "Write.", checks: ["spell", "typecheck"] }],
  new_roles: [],
  checks: [],
  approvals: [],
};
const removed: LaneDefinitionDraft = { ...changed, operation: "remove", goal: "", stages: [] };

const laneOrder = (draft: LaneDefinitionDraft): OrderDraft => ({
  ...structuredClone(good),
  lane_definition: structuredClone(draft),
  scope: {
    change: [".factory/factory.yaml"],
    add: draft.new_roles.map(({ name }) => `.factory/workers/${name}/worker.md`),
    leave: [],
  },
});

test("a valid add, change and remove of a lane have no problem, with .factory files only in the facts", () => {
  assert.equal(existsSync(join(repo, ".factory")), false);
  for (const draft of [added, changed, removed]) assert.deepEqual(problems(laneOrder(draft), defining), []);
});

test("an added lane may be named in the owner's answers", () => {
  assert.deepEqual(problems(laneOrder(added), { ...defining, request: "", answers: "research" }), []);
});

const lane = (order: OrderDraft) => order.lane_definition!;
const notNamed = 'The owner has not named the lane "research"; ask the owner, with your proposed name as the first option.';

const laneCases: [string, LaneDefinitionDraft, (order: OrderDraft) => void, string, Rules?][] = [
  // Without the facts, the paths are looked up on disk.
  ["without the facts", removed, (o) => (o.scope.change = ["a.ts"]), "This run cannot propose a lane definition.", none],
  [
    "a lane route beside it",
    changed,
    (o) => (o.lane = "docs"),
    "A lane definition runs on the top-level blueprint; leave out lane and lane_reason.",
  ],
  ["a spike", changed, (o) => (o.kind = "spike"), "A lane definition cannot be a spike."],
  ["a bad lane id", added, (o) => (lane(o).lane = "Re search"), 'The lane id "Re search" must match ^[a-z][a-z0-9-]*$.'],
  [
    "a change of an undeclared lane",
    changed,
    (o) => {
      lane(o).lane = "web";
      lane(o).stages[0]!.checks = ["typecheck"];
    },
    'The lane "web" is not declared, so there is nothing to change.',
  ],
  [
    "a removal that lists a stage",
    removed,
    (o) => (lane(o).stages = changed.stages),
    "To remove a lane, leave goal empty and stages, new_roles, checks and approvals without entries.",
  ],
  ["an empty goal", changed, (o) => (lane(o).goal = " "), "lane_definition needs a goal."],
  ["no stages", changed, (o) => (lane(o).stages = []), "lane_definition needs at least one stage."],
  [
    "a stage id used twice",
    changed,
    (o) => lane(o).stages.push(structuredClone(changed.stages[0]!)),
    "Stage id build is used twice.",
  ],
  [
    "a new role that appears twice",
    added,
    (o) => lane(o).new_roles.push(structuredClone(added.new_roles[0]!)),
    "The new role researcher appears twice.",
  ],
  [
    "a new role that is declared already",
    added,
    () => {},
    "The new role researcher is declared already.",
    { ...defining, definition: { ...definition, roles: { researcher: { kind: "implement", description: "Reads." } } } },
  ],
  [
    "a new role that no stage uses",
    added,
    (o) => (lane(o).stages[0]!.role = "implementer"),
    "No stage uses the new role researcher.",
  ],
  [
    "a new role of a kind that it cannot have",
    added,
    (o) => (lane(o).new_roles[0]!.kind = "foreman"),
    "The new role researcher has kind foreman; it must be one of: triage, spec, implement, review, verify, custom.",
  ],
  ["a stage of the curator", changed, (o) => (lane(o).stages[0]!.role = "curator"), "Stage build may not use the curator."],
  [
    "an added check that appears twice",
    added,
    (o) => lane(o).checks.push(structuredClone(added.checks[0]!)),
    "The added check cite appears twice.",
  ],
  [
    "an added check with a colon in its name",
    added,
    (o) => {
      lane(o).checks[0]!.name = "docs:cite";
      lane(o).stages[0]!.checks = ["docs:cite"];
    },
    'The added check docs:cite must not have ":" in its name.',
  ],
  [
    "an approval at no stage",
    added,
    (o) => (lane(o).approvals[0]!.stage = "review"),
    "An approval names review, which is not a stage.",
  ],
  [
    "a scope without factory.yaml",
    changed,
    (o) => (o.scope.change = [".factory/workers/implementer/worker.md"]),
    "scope.change must name .factory/factory.yaml.",
  ],
  [
    "a stage check that the lane has not",
    changed,
    (o) => (lane(o).stages[0]!.checks = ["lint"]),
    "Stage build runs the check lint, which is not a check of this lane.",
  ],
  [
    "a path outside .factory",
    changed,
    (o) => o.scope.add.push("b.ts"),
    'The path "b.ts" is not under .factory/, where a lane definition makes its changes.',
  ],
  [
    "an added path that the facts have",
    changed,
    (o) => o.scope.add.push(".factory/workers/implementer/worker.md"),
    'The path ".factory/workers/implementer/worker.md" in scope.add already exists.',
  ],
  [
    "a new role without its file",
    added,
    (o) => (o.scope.add = []),
    "scope.add must name .factory/workers/researcher/worker.md for the new role researcher.",
  ],
  [
    "a breaking assumption",
    changed,
    (o) => (o.assumptions = [{ field: "goal", text: "Old docs go.", kind: "breaking" }]),
    "The assumption on goal is a breaking decision, which the owner makes in this repository; ask the owner about it.",
  ],
  ["a lane name that the owner never gave", added, () => {}, notNamed, { ...defining, request: "Add researchers." }],
  [
    "too many files",
    changed,
    (o) => (o.scope.add = many(10).map((path) => `.factory/${path}`)),
    "This work order names 11 files, over the limit of 10; reuse existing roles and prompts, and do not propose a feature.",
  ],
];

for (const [name, draft, spoil, expected, facts = defining] of laneCases) {
  test(`a lane definition: ${name}`, () => {
    const order = laneOrder(draft);
    spoil(order);
    assert.deepEqual(problems(order, facts), [expected]);
  });
}

test("a feature cannot carry a lane definition", () => {
  const draft = { ...structuredClone(feature), lane_definition: added };
  assert.deepEqual(groundFeature(draft, repo, defining), ["A feature cannot carry lane_definition; propose one work order."]);
});

test("an ordinary draft has the same problems when the definition is passed, but for the .factory files in it", () => {
  const order = structuredClone(good);
  const missing = (path: string) => `The path "${path}" in scope.change is not a file in the repository.`;
  for (const lanes of [undefined, { docs: "Write docs." }]) {
    for (const path of ["gone.ts", ".factory/gone.md"]) {
      order.scope.change = [path];
      const without = problems(order, { ...none, lanes });
      assert.ok(without.includes(missing(path)));
      assert.deepEqual(problems(order, { ...defining, lanes }), without);
    }
    order.scope.change = [".factory/factory.yaml"];
    const without = problems(order, { ...none, lanes });
    assert.ok(without.includes(missing(".factory/factory.yaml")));
    assert.deepEqual(
      problems(order, { ...defining, lanes }),
      without.filter((problem) => problem !== missing(".factory/factory.yaml")),
    );
  }
});
