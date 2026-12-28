import assert from "node:assert/strict";
import test from "node:test";
import { diffDefinitions } from "../../src/index.ts";
import { definitionOf, exampleFiles } from "../helpers.ts";

test("diff names what was added, changed and removed", async () => {
  const before = await definitionOf(await exampleFiles());
  const after = structuredClone(before);
  assert.deepEqual(diffDefinitions(before, after), []);

  after.roles.implementer!.harness.model = "opus";
  after.roles.implementer!.harness.effort = "high";
  delete after.checks.typecheck;
  after.protectedPaths = ["a"];
  assert.deepEqual(diffDefinitions(before, after), [
    { kind: "remove", path: "checks.typecheck", before: before.checks.typecheck },
    { kind: "change", path: "protectedPaths", before: before.protectedPaths, after: ["a"] },
    { kind: "add", path: "roles.implementer.harness.effort", after: "high" },
    { kind: "change", path: "roles.implementer.harness.model", before: "sonnet", after: "opus" },
  ]);
});
