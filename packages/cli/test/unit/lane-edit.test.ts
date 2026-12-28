import assert from "node:assert/strict";
import { test } from "node:test";
import type { FactoryDefinition } from "@churn/contracts";
import type { LaneDefinitionDraft } from "../../src/draft.ts";
import { laneEditProblem } from "../../src/merge.ts";

// Only the lanes and the factory-wide checks are compared.
const factory = (lanes: Record<string, string>, checks: Record<string, string> = { typecheck: "tsc" }) =>
  ({
    checks: Object.fromEntries(Object.entries(checks).map(([name, run]) => [name, { run }])),
    lanes: Object.fromEntries(Object.entries(lanes).map(([id, goal]) => [id, { goal }])),
  }) as unknown as FactoryDefinition;

const proposal = (operation: LaneDefinitionDraft["operation"]): LaneDefinitionDraft =>
  ({ operation, lane: "docs", goal: "", stages: [], new_roles: [], checks: [], approvals: [] });

const without = factory({ web: "Web." });
const withDocs = factory({ web: "Web.", docs: "Write docs." });
const revised = factory({ web: "Web.", docs: "Write better docs." });

const cases: [string, LaneDefinitionDraft["operation"], FactoryDefinition, FactoryDefinition, RegExp | undefined][] = [
  ["an added lane", "add", without, withDocs, undefined],
  ["an add of a declared lane", "add", withDocs, revised, /already declared/],
  ["an add that adds nothing", "add", without, without, /to be added, but is not declared/],
  ["a changed lane", "change", withDocs, revised, undefined],
  ["a change of an undeclared lane", "change", without, withDocs, /is not declared/],
  ["a change that changes nothing", "change", withDocs, withDocs, /is as it was/],
  ["a change that removes the lane", "change", withDocs, without, /to be changed, but is not declared/],
  ["a removed lane", "remove", withDocs, without, undefined],
  ["a removal of an undeclared lane", "remove", without, without, /is not declared/],
  ["a removal that keeps the lane", "remove", withDocs, revised, /is still declared/],
  [
    "a changed factory-wide check",
    "add",
    without,
    factory({ web: "Web.", docs: "Write docs." }, { typecheck: "true" }),
    /keeps the factory-wide checks, but this changes typecheck/,
  ],
];

for (const [name, operation, before, after, expected] of cases) {
  test(name, () => {
    const problem = laneEditProblem(proposal(operation), before, after, false);
    if (expected) assert.match(problem!, expected);
    else assert.equal(problem, undefined);
  });
}

test("a landed edit is judged only by what it left", () => {
  assert.equal(laneEditProblem(proposal("add"), withDocs, withDocs, true), undefined);
  assert.equal(laneEditProblem(proposal("change"), withDocs, withDocs, true), undefined);
  assert.equal(laneEditProblem(proposal("remove"), without, without, true), undefined);
  assert.match(laneEditProblem(proposal("add"), without, without, true)!, /is not declared/);
  assert.match(laneEditProblem(proposal("remove"), withDocs, withDocs, true)!, /is still declared/);
});
