import assert from "node:assert/strict";
import test from "node:test";
import { directorySource, laneDefinition, loadDefinition } from "../../src/index.ts";
import { fileURLToPath } from "node:url";
import { definitionOf, exampleFiles, load, replace } from "../helpers.ts";

const example = await exampleFiles();
const factory = ".factory/factory.yaml";
const withInterval = (value: string) =>
  replace(example, factory, "  checks:\n    typecheck:", `  commandCheckInMinutes: ${value}\n  checks:\n    typecheck:`);

test("the interval is absent unless declared and preserves positive numbers", async () => {
  const absent = await definitionOf(example);
  assert.equal(Object.hasOwn(absent, "commandCheckInMinutes"), false);
  for (const value of ["15", "0.25"]) {
    const definition = await definitionOf(withInterval(value));
    assert.equal(definition.commandCheckInMinutes, Number(value));
  }
});

test("invalid intervals fail at the setting", async () => {
  for (const value of ["0", "-1", '"15"', "nope", ".inf", "-.inf", ".nan"]) {
    const result = await load(withInterval(value));
    assert.equal(result.ok, false, value);
    assert.ok(result.problems.some((p) => p.level === "error" && p.file === "factory.yaml" &&
      p.path === "/x-churn/commandCheckInMinutes"), value);
  }
});

test("a selected lane retains the interval", async () => {
  const files = replace(withInterval("15"), factory, "\nblueprint:\n", `  lanes:
    docs:
      goal: Change documents.
      blueprint:
        worker: foreman
        start: { to: write }
        stages:
          write:
            worker: implementer
            prompt: Write documents.
            x-churn: { checks: [typecheck] }
            to: end
\nblueprint:\n`);
  assert.equal(laneDefinition(await definitionOf(files), "docs").commandCheckInMinutes, 15);
});

test("the candidate repository definition sets fifteen minutes", async () => {
  const repo = fileURLToPath(new URL("../../../..", import.meta.url));
  const source = directorySource(repo);
  const loaded = await loadDefinition({ ...source, defaultBranch: async () => "main" });
  assert.equal(loaded.ok, true, JSON.stringify(loaded.problems));
  if (loaded.ok) assert.equal(loaded.definition.commandCheckInMinutes, 15);
});
