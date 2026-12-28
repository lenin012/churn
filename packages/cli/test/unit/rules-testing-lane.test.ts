// What this repository's lane `rules-testing` declares, read from its files alone.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { directorySource, laneDefinition, loadDefinition } from "@churn/definition";
import { ownerGate } from "../../src/owner-gate.ts";

const source = fileURLToPath(new URL("../../../..", import.meta.url));
// Asking wt for the default branch would start a process.
const loaded = await loadDefinition({ ...directorySource(source), defaultBranch: undefined });
assert.deepEqual(loaded.problems, []);
assert.ok(loaded.ok);
const lane = laneDefinition(loaded.definition, "rules-testing");

test("the rules tester writes with its own limits, and nothing unlisted", () => {
  const { kind, permissions, limits } = lane.roles["rules-tester"]!;
  assert.deepEqual([kind, permissions.access, permissions.unlisted], ["custom", "write", "deny"]);
  assert.deepEqual(limits, { minutes: 120, diffLines: 1200 });
});

test("the work is checked at the station, then reviewed and merged", () => {
  assert.equal(lane.start, "work");
  assert.deepEqual(
    Object.values(lane.stages).map((stage) => [stage.name, stage.role, stage.action, stage.checks]),
    [
      ["work", "rules-tester", "work", ["typecheck", "unit", "rules"]],
      ["review", "reviewer", "work", []],
      ["merge", "foreman", "merge", []],
    ],
  );
});

test("the unit and rules checks take files at the station, and the lane adds no check", () => {
  for (const layer of ["unit", "rules"]) {
    const { level, runFiles } = lane.checks[layer]!;
    assert.deepEqual([level, runFiles?.files], ["station", `packages/*/test/${layer}/**/*.test.ts`]);
  }
  assert.deepEqual(Object.keys(lane.checks), Object.keys(loaded.definition.checks));
});

test("only the owner's 'merge' after an approval leads to the merge", () => {
  const { work, review } = lane.stages;
  assert.deepEqual(work!.to.map(({ to, outcomes }) => [to, outcomes]), [["review", ["done"]]]);
  assert.deepEqual(review!.to.map(({ to, outcomes }) => [to, outcomes]), [
    ["work", ["changes_requested", "revise"]],
    ["merge", ["merge"]],
  ]);
  assert.deepEqual(review!.gate!.openOn, ["approve"]);
  const gate = ownerGate(lane)!;
  assert.equal(gate.stage, "review");
  assert.deepEqual(gate.answers, [
    { answer: "merge", to: "merge", affirmative: true },
    { answer: "revise", to: "work", affirmative: false },
  ]);
});

test("the prompts name the landed catalogue and the full check", () => {
  assert.ok(lane.stages.work!.prompt.includes("git --no-pager show --no-textconv main:docs/rules-catalogue.md"));
  assert.ok(lane.stages.review!.prompt.includes("churn full-check <commit>"));
});
