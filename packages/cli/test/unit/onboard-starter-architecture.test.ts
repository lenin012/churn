import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { loadDefinition, type Source } from "@churn/definition";
import { adaptationGoal, renderStarter } from "../../src/onboard-starter.ts";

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
  assert.match(lane.stages.review!.prompt, /report at the plan's location is included in the change under review and matches the assessment/);
});

test("the adaptation goal requires evidence for layers and a safe flat fallback", async () => {
  const goal = await adaptationGoal();
  for (const requirement of [
    /file and line showing each existing layer boundary/, /independently runnable repository-root command/,
    /existing selectors and the command that accepts the selected files/, /plan and the implementer's summary/,
    /integration diagnostic requires `integration\.runFiles`/, /existing selectors and file-taking command even when an independent integration suite command exists/,
    /Missing evidence for either is a layer evidence gap, so use the flat fallback/,
    /Do not move, rename or sort tests/, /leave layers disabled and adapt the flat checks/,
    /specific layer evidence gap/, /required flat choice or any other required choice[\s\S]*?needs_input/,
    /checks\.test\.runFiles/, /inheritEnv/, /station.*merge.*full/, /definition.*line-assembly.*churn validate-definition/,
    /implicit blueprint and `build` lists equivalent/, /architecture.*, `line-assembly` and the repair lane/,
    /workers\/integration\/worker\.md.*workerRole: implement/, /build stage uses the `integration` role/,
    /typecheck.*integration.*diagnostics/, /changes_requested.*implement.*approve.*merge.*end/,
    /explicit Hand in/, /default full-run cadence of 10/, /churn home approve/,
  ]) assert.match(goal, requirement);
});

test("a representative layered home patch loads with its repair route", async () => {
  const files = await renderStarter({ id: "x", account: "x", owner: "x", name: "x", target: "trunk" });
  let yaml = files[".factory/factory.yaml"]!;
  yaml = yaml.replace("layeredChecks: { enabled: false }", "layeredChecks: { enabled: true }");
  yaml = yaml.replace(/  checks:\n    install:[\s\S]*?  # An order in a lane/, `  checks:
    install: { run: fixture-install, level: merge, workerDefault: false }
    typecheck: { run: fixture-typecheck, level: station }
    unit:
      run: fixture-unit
      level: station
      runFiles: { files: 'test/unit/**/*.test.ts', run: fixture-unit-files }
    integration:
      run: fixture-integration
      level: full
      runFiles: { files: 'test/integration/**/*.test.ts', run: fixture-integration-files }
  # An order in a lane`);
  yaml = yaml.replaceAll("checks: [install, typecheck, test]", "checks: [install, typecheck, unit, integration]")
    .replaceAll("checks: [typecheck, test]", "checks: [typecheck, unit, integration]")
    .replace("run: churn validate-definition\n", "run: churn validate-definition\n          level: merge\n");
  yaml = yaml.replace("    line-assembly:\n", `    integration:
      goal: Repair failed full runs.
      blueprint:
        worker: foreman
        start: { to: plan }
        stages:
          plan: { worker: planner, prompt: Plan., to: implement }
          implement:
            worker: integration
            prompt: Repair.
            x-churn: { checks: [typecheck, integration] }
            to: review
          review:
            worker: reviewer
            prompt: Review.
            to:
              - { stage: implement, when: Changes requested., x-churn: { outcomes: [changes_requested] } }
              - { stage: merge, when: Approved., x-churn: { outcomes: [approve] } }
          merge:
            worker: foreman
            prompt: Merge.
            x-churn: { action: merge }
            to: end
    line-assembly:
`);
  files[".factory/factory.yaml"] = yaml;
  files[".factory/workers/integration/worker.md"] = `---
description: Repairs full runs.
workerRole: implement
---
Repair the failure.
`;
  const source: Source = {
    list: async (directory) => Object.keys(files).filter((path) => path.startsWith(`${directory}/`)),
    read: async (path) => files[path],
  };
  const result = await loadDefinition(source);
  assert.ok(result.ok, JSON.stringify(result.problems));
  const definition = result.definition;
  assert.equal(definition.layeredChecks?.enabled, true);
  assert.deepEqual(Object.keys(definition.lanes ?? {}), ["build", "architecture", "integration", "line-assembly"]);
  assert.deepEqual(Object.keys(definition.roles).sort(), ["architect", "curator", "foreman", "implementer", "integration", "lead", "planner", "reviewer", "spiker", "tester-fixer"]);
  assert.deepEqual(definition.lanes!.build!.stages, definition.stages);
  for (const [name, level] of Object.entries({ install: "merge", typecheck: "station", unit: "station", integration: "full" })) {
    assert.equal(definition.checks[name]!.level, level);
  }
  assert.equal(definition.lanes!["line-assembly"]!.checks.definition!.level, "merge");
  for (const lane of Object.values(definition.lanes!)) {
    for (const stage of Object.values(lane.stages)) {
      for (const check of stage.checks) assert.ok(definition.checks[check] || lane.checks[check], check);
    }
  }
  const repair = definition.lanes!.integration!;
  assert.equal(repair.start, "plan");
  assert.deepEqual(Object.values(repair.stages).map((stage) => [stage.name, stage.role, stage.action, stage.checks, stage.to.map((edge) => [edge.to, ...edge.outcomes])]), [
    ["plan", "planner", "work", [], [["implement", "done"]]],
    ["implement", "integration", "work", ["typecheck", "integration"], [["review", "done"]]],
    ["review", "reviewer", "work", [], [["implement", "changes_requested"], ["merge", "approve"]]],
    ["merge", "foreman", "merge", [], [["end", "done"]]],
  ]);
});
