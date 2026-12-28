import assert from "node:assert/strict";
import test from "node:test";
import { laneDefinition } from "../../src/index.ts";
import { definitionOf, exampleFiles, load, replace, type Files } from "../helpers.ts";

const example = await exampleFiles();
const factory = ".factory/factory.yaml";

const lanes = `  lanes:
    docs:
      goal: Change the documents.
      checks:
        links: { run: "true", level: merge }
      blueprint:
        worker: foreman
        start: { to: write }
        stages:
          write:
            worker: implementer
            prompt: Write the documents.
            x-churn: { checks: [typecheck, links] }
            to: end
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

const switched = (files: Files, value: string) =>
  replace(files, factory, "  checks:\n    typecheck:", `  layeredChecks: ${value}\n  checks:\n    typecheck:`);

let layered = switched(example, "{ enabled: true }");
layered = replace(layered, factory, "      timeoutMinutes: 5\n", "      timeoutMinutes: 5\n      level: station\n");
layered = replace(layered, factory, "      timeoutMinutes: 15\n", "      timeoutMinutes: 15\n      level: full\n");
layered = replace(layered, factory, "\nblueprint:\n", `${lanes}\nblueprint:\n`);
layered[".factory/workers/integration/worker.md"] = example[".factory/workers/implementer/worker.md"]!;

const failsAt = async (files: Files, path: string) => {
  const result = await load(files);
  assert.equal(result.ok, false);
  assert.ok(
    result.problems.some((p) => p.level === "error" && p.file === "factory.yaml" && p.path === path),
    `no error at ${path}: ${JSON.stringify(result.problems, null, 2)}`,
  );
};

test("root and lane levels survive loading and laneDefinition", async () => {
  const d = await definitionOf(layered);
  assert.deepEqual(d.layeredChecks, { enabled: true, fullEveryMerges: 10 });
  assert.equal(d.checks.typecheck!.level, "station");
  assert.equal(d.checks.test!.level, "full");
  const lane = laneDefinition(d, "docs");
  assert.deepEqual(lane.layeredChecks, { enabled: true, fullEveryMerges: 10 });
  assert.deepEqual(
    Object.entries(lane.checks).map(([name, check]) => [name, check.level]),
    [["typecheck", "station"], ["test", "full"], ["links", "merge"]],
  );
});

test("an enabled definition needs a legal level on every check", async () => {
  await failsAt(replace(layered, factory, "      level: full\n", ""), "/x-churn/checks/test");
  await failsAt(replace(layered, factory, ", level: merge }", " }"), "/x-churn/lanes/docs/checks/links");
  await failsAt(replace(layered, factory, "level: full", "level: nightly"), "/x-churn/checks/test/level");
});

test("without the switch, or with it off, no level is needed", async () => {
  const off = await definitionOf(switched(example, "{ enabled: false }"));
  assert.deepEqual(off.layeredChecks, { enabled: false });
  const absent = await definitionOf(example);
  assert.equal(Object.hasOwn(absent, "layeredChecks"), false);
  for (const check of Object.values(absent.checks)) assert.equal(Object.hasOwn(check, "level"), false);
});
