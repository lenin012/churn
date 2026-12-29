// The part of landing-34 of docs/rules-catalogue.md that the definition decides: how many landings a full run takes.
// ../unit/layered-check-definition.test.ts proves the default of 10.
import assert from "node:assert/strict";
import { test } from "node:test";
import { definitionOf, exampleFiles, load, replace, type Files } from "../helpers.ts";

const factory = ".factory/factory.yaml";
const example = await exampleFiles();

const lanes = `  lanes:
    integration:
      goal: Repair the integration tests.
      blueprint:
        worker: foreman
        start: { to: repair }
        stages:
          repair:
            worker: integration
            prompt: Repair.
            x-churn: { checks: [typecheck] }
            to: end
`;

/** The example with layered checks and this number, as it is written in YAML. */
function every(value: string): Files {
  const layered = `  layeredChecks: { enabled: true, fullEveryMerges: ${value} }\n`;
  let files = replace(example, factory, "  checks:\n    typecheck:", `${layered}  checks:\n    typecheck:`);
  files = replace(files, factory, "      timeoutMinutes: 5\n", "      timeoutMinutes: 5\n      level: station\n");
  files = replace(files, factory, "      timeoutMinutes: 15\n", "      timeoutMinutes: 15\n      level: full\n");
  files = replace(files, factory, "\nblueprint:\n", `${lanes}\nblueprint:\n`);
  return { ...files, ".factory/workers/integration/worker.md": example[".factory/workers/implementer/worker.md"]! };
}

test("landing-34 a factory may declare any positive integer of landings for a full run", async () => {
  for (const value of [1, 3, 10, 1000]) {
    const { layeredChecks } = await definitionOf(every(String(value)));
    assert.deepEqual(layeredChecks, { enabled: true, fullEveryMerges: value });
  }
});

test("landing-34 a number of landings that is no positive integer makes the factory invalid", async () => {
  for (const value of ["0", "-1", "1.5", '"5"', "true", "[3]"]) {
    const result = await load(every(value));
    assert.equal(result.ok, false, value);
    assert.ok(
      result.problems.some((p) => p.level === "error" && p.path === "/x-churn/layeredChecks/fullEveryMerges"),
      `${value}: ${JSON.stringify(result.problems)}`,
    );
  }
});
