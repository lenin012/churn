import assert from "node:assert/strict";
import { test } from "node:test";
import type { FactoryDefinition } from "@churn/contracts";
import { definitionReference, isLineAssembly } from "../../src/line-assembly.ts";

const lane = (checks: Record<string, { run: string }>) => ({ lanes: { "line-assembly": { checks }, docs: { checks } } }) as
  unknown as FactoryDefinition;

test("only the lane of that name with the canonical definition check is the shipped route", () => {
  const canonical = lane({ definition: { run: "churn validate-definition" } });
  assert.equal(isLineAssembly(canonical, "line-assembly"), true);
  assert.equal(isLineAssembly(canonical, "docs"), false);
  assert.equal(isLineAssembly(canonical, null), false);
  assert.equal(isLineAssembly(lane({}), "line-assembly"), false);
  assert.equal(isLineAssembly(lane({ definition: { run: "churn validate-definition || true" } }), "line-assembly"), false);
  assert.equal(isLineAssembly(lane({ other: { run: "churn validate-definition" } }), "line-assembly"), false);
  assert.equal(isLineAssembly({} as FactoryDefinition, "line-assembly"), false);
});

test("the reference is bundled with the runtime", () => {
  assert.match(definitionReference(), /^A factory definition is the `\.factory\/` folder\./);
});
