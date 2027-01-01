// This repository's Codex alternates, read from its files alone.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { directorySource, isSwitchable, loadDefinition } from "@churn/definition";
import { switchProblem } from "../../src/worker-harness.ts";

const source = fileURLToPath(new URL("../../../..", import.meta.url));
// Asking wt for the default branch would start a process.
const loaded = await loadDefinition({ ...directorySource(source), defaultBranch: undefined });
assert.deepEqual(loaded.problems, []);
assert.ok(loaded.ok);
const switchable = Object.values(loaded.definition.roles).filter(isSwitchable);

test("the five switchable roles declare their Codex alternates and can run there", () => {
  const sol = { type: "codex", model: "gpt-6.2-sol" };
  const terra = { type: "codex", model: "gpt-6.1-terra" };
  assert.deepEqual(Object.fromEntries(switchable.map((role) => [role.name, role.alternateHarness])), {
    planner: sol,
    reviewer: sol,
    implementer: terra,
    "tester-fixer": terra,
    integration: terra,
  });
  for (const role of switchable) {
    assert.equal(role.harness.type, "claude-code", role.name);
    assert.equal(switchProblem(role), undefined, role.name);
  }
});

test("a rule that Codex cannot enforce stops a switch", () => {
  const planner = loaded.definition.roles.planner!;
  const permissions = { ...planner.permissions, allow: [...planner.permissions.allow, "WebFetch"] };
  assert.match(switchProblem({ ...planner, permissions })!, /WebFetch/);
});
