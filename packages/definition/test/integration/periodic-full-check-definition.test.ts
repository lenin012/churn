// A factory with layered checks declares how often a full run comes, and the lane that repairs it (ADR 0085).
import assert from "node:assert/strict";
import test from "node:test";
import { definitionOf, exampleFiles, load, replace, type Files } from "../helpers.ts";

const example = await exampleFiles();
const factory = ".factory/factory.yaml";

const lane = (role: string) => `  lanes:
    integration:
      goal: Repair the integration tests.
      blueprint:
        worker: foreman
        start: { to: repair }
        stages:
          repair:
            worker: ${role}
            prompt: Repair.
            x-churn: { checks: [typecheck] }
            to: end
`;

/** The example with this switch, levels on every check, and these lanes. */
function declaring(value: string, lanes: string): Files {
  let files = replace(example, factory, "  checks:\n    typecheck:", `  layeredChecks: ${value}\n  checks:\n    typecheck:`);
  files = replace(files, factory, "      timeoutMinutes: 5\n", "      timeoutMinutes: 5\n      level: station\n");
  files = replace(files, factory, "      timeoutMinutes: 15\n", "      timeoutMinutes: 15\n      level: full\n");
  files = replace(files, factory, "\nblueprint:\n", `${lanes}\nblueprint:\n`);
  return { ...files, ".factory/workers/integration/worker.md": example[".factory/workers/implementer/worker.md"]! };
}

test("a full run comes after 10 landings unless the factory says otherwise", async () => {
  const d = await definitionOf(declaring("{ enabled: true }", lane("integration")));
  assert.deepEqual(d.layeredChecks, { enabled: true, fullEveryMerges: 10 });
  const custom = await definitionOf(declaring("{ enabled: true, fullEveryMerges: 3 }", lane("integration")));
  assert.deepEqual(custom.layeredChecks, { enabled: true, fullEveryMerges: 3 });
});

test("fullEveryMerges is a positive integer", async () => {
  for (const value of ["0", "-1", "1.5", '"5"']) {
    const result = await load(declaring(`{ enabled: true, fullEveryMerges: ${value} }`, lane("integration")));
    assert.equal(result.ok, false, value);
    assert.ok(
      result.problems.some((p) => p.level === "error" && p.path === "/x-churn/layeredChecks/fullEveryMerges"),
      `${value}: ${JSON.stringify(result.problems, null, 2)}`,
    );
  }
});

test("an enabled definition needs the lane integration, built by the role integration", async () => {
  const cases = [
    ["no lane", "", "/x-churn/lanes"],
    ["another builder", lane("implementer"), "/x-churn/lanes/integration/blueprint"],
    ["no build stage", lane("reviewer"), "/x-churn/lanes/integration/blueprint"],
  ] as const;
  for (const [what, lanes, path] of cases) {
    const result = await load(declaring("{ enabled: true }", lanes));
    assert.equal(result.ok, false, what);
    const error = result.problems.find((p) => p.level === "error" && p.file === "factory.yaml" && p.path === path);
    assert.ok(error, `${what}: ${JSON.stringify(result.problems, null, 2)}`);
    assert.match(error.message, /add the lane `integration`, whose build stage uses the role `integration`/);
    assert.match(error.message, /or set x-churn\.layeredChecks\.enabled to false$/);
  }
});

test("with the switch off or absent, no lane is needed", async () => {
  assert.deepEqual((await definitionOf(declaring("{ enabled: false }", ""))).layeredChecks, { enabled: false });
  assert.equal(Object.hasOwn(await definitionOf(example), "layeredChecks"), false);
});
