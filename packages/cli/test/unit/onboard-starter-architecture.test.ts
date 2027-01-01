import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { loadDefinition, type Source } from "@churn/definition";
import { renderStarter } from "../../src/onboard-starter.ts";

test("the flat starter loads its architecture route and portable prompts", async () => {
  const files = await renderStarter({ id: "x", account: "x", owner: "x", name: "x", target: "trunk" });
  const source: Source = {
    list: async (directory) => Object.keys(files).filter((path) => path.startsWith(`${directory}/`)),
    read: async (path) => files[path],
  };
  const result = await loadDefinition(source);
  assert.ok(result.ok, JSON.stringify(result.problems));
  const definition = result.definition;
  assert.deepEqual(Object.keys(definition.lanes ?? {}), ["build", "architecture", "line-assembly"]);
  assert.deepEqual(Object.keys(definition.roles).sort(), ["architect", "curator", "foreman", "implementer", "lead", "planner", "reviewer", "spiker", "tester-fixer"]);
  assert.deepEqual(definition.merge, { policy: "auto", target: "trunk" });
  assert.equal(definition.layeredChecks?.enabled, false);
  assert.deepEqual(Object.keys(definition.checks), ["install", "typecheck", "test"]);
  assert.match(definition.checks.install!.run, /PLACEHOLDER install/);
  assert.match(definition.checks.typecheck!.run, /PLACEHOLDER typecheck/);
  assert.match(definition.checks.test!.run, /PLACEHOLDER test/);
  assert.deepEqual(definition.lanes!.build!.stages, definition.stages);
  assert.deepEqual(definition.stages.implement!.checks, ["typecheck"]);
  assert.deepEqual(definition.stages.spike!.checks, ["install", "typecheck", "test"]);
  assert.deepEqual(definition.stages.finish!.checks, ["typecheck", "test"]);
  assert.deepEqual(definition.lanes!["line-assembly"]!.stages.implement!.checks, ["typecheck", "definition"]);
  assert.equal(definition.lanes!["line-assembly"]!.checks.definition!.run, "churn validate-definition");

  const architect = definition.roles.architect!;
  assert.equal(architect.kind, "spec");
  assert.deepEqual(architect.harness, { type: "claude-code", model: "opus", effort: "high" });
  assert.equal(architect.promptCacheTtl, "5m");
  assert.deepEqual(architect.guidance.map(({ path }) => path), [".factory/rules.md"]);
  assert.deepEqual(architect.permissions, {
    access: "read", unlisted: "deny",
    allow: ["Read", "Grep", "Glob", "Bash(git --no-pager log --no-show-signature --pretty=medium --no-ext-diff --no-textconv --max-count=50 --stat -- *)", "Bash(ls *)"],
    deny: ["Read(.env*)", "Read(**/*.pem)", "Read(**/*.key)", "Read(**/*secret*)", "Read(**/*credential*)"],
  });
  const lane = definition.lanes!.architecture!;
  assert.equal(lane.start, "assess");
  assert.deepEqual(Object.values(lane.stages).map((stage) => [stage.name, stage.role, stage.action, stage.checks, stage.to.map((edge) => [edge.to, ...edge.outcomes])]), [
    ["assess", "architect", "work", [], [["plan", "done"]]],
    ["plan", "planner", "work", [], [["implement", "done"]]],
    ["implement", "implementer", "work", ["typecheck"], [["review", "done"]]],
    ["review", "reviewer", "work", [], [["implement", "changes_requested"], ["merge", "approve"]]],
    ["merge", "foreman", "merge", [], [["end", "done"]]],
  ]);
  assert.match(lane.stages.merge!.prompt, /default branch/);
  for (const name of ["assess", "plan", "implement", "review"]) {
    const path = `.factory/stages/architecture-${name}.md`;
    assert.equal(lane.stages[name]!.prompt, files[path]!.trim());
    assert.equal(files[path], readFileSync(new URL(`../../assets/starter-factory/stages/architecture-${name}.md`, import.meta.url), "utf8"));
  }
  const worker = files[".factory/workers/architect/worker.md"]!;
  assert.match(worker, /read-only/);
  assert.match(worker, /code that you read/);
  const prompts = [worker, ...["assess", "plan", "implement", "review"].map((name) => lane.stages[name]!.prompt)].join("\n");
  assert.doesNotMatch(prompts, /docs\/adr\/README\.md|docs\/ontology\.md|docs\/cli-test-gate-performance\.md|docs\/architecture\/|churn timing|npm ci|churn check|1,200|400|unit or rules|integration files|landing/);
  assert.match(lane.stages.assess!.prompt, /measurement is missing/);
  assert.match(lane.stages.assess!.prompt, /Do not run the test suite/);
  assert.match(lane.stages.plan!.prompt, /not submitted/);
  assert.match(lane.stages.implement!.prompt, /defer implementation/);
  assert.match(lane.stages.review!.prompt, /failed check/);
});
