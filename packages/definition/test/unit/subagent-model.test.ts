import assert from "node:assert/strict";
import { test } from "node:test";
import { exampleFiles, load, replace, type Files } from "../helpers.ts";

const planner = ".factory/workers/planner/worker.md";
const worker = "workers/planner/worker.md";
const path = "/x-churn/subagentModel";
const declare = (files: Files, value: string) =>
  replace(files, planner, "x-churn:\n", `x-churn:\n  subagentModel: ${value}\n`);
const defaults = (files: Files, value: string) =>
  replace(files, ".factory/factory.yaml", "  runner: mac\n", `  runner: mac\n  x-churn:\n    subagentModel: ${value}\n`);

test("a role's subagent model preserves its harness and other roles and changes the hash", async () => {
  const files = await exampleFiles();
  const baseline = await load(files);
  const declared = await load(declare(files, "provider/model-name"));
  assert.ok(baseline.ok && declared.ok);
  assert.equal(declared.definition.roles.planner!.subagentModel, "provider/model-name");
  assert.deepEqual(declared.definition.roles.planner!.harness, { type: "claude-code", model: "opus", effort: "high" });
  assert.deepEqual(declared.definition.roles.reviewer, baseline.definition.roles.reviewer);
  assert.notEqual(declared.hash, baseline.hash);
  assert.equal(Object.hasOwn(baseline.definition.roles.planner!, "subagentModel"), false);
  assert.equal(Object.hasOwn(declared.definition.roles.reviewer!, "subagentModel"), false);
});

test("omitted and null declarations and null defaults have the same definition and hash", async () => {
  const files = await exampleFiles();
  const baseline = await load(files);
  assert.ok(baseline.ok);
  for (const candidate of [declare(files, "null"), defaults(files, "null")]) {
    const result = await load(candidate);
    assert.ok(result.ok);
    assert.deepEqual(result.definition, baseline.definition);
    assert.equal(result.hash, baseline.hash);
  }
});

test("invalid declarations and non-null defaults report the field", async () => {
  const files = await exampleFiles();
  for (const [candidate, file, at] of [
    ...["''", "'   '", "42", "router:shared/model"].map((value) => [declare(files, value), worker, path] as const),
    [defaults(files, "provider/model"), "factory.yaml", "/workerDefaults/x-churn/subagentModel"] as const,
  ]) {
    const result = await load(candidate);
    assert.equal(result.ok, false);
    assert.ok(result.problems.some((p) => p.level === "error" && p.file === file && p.path === at), JSON.stringify(result.problems));
  }
});

test("warnings identify Codex launches where sub-agents are disabled", async () => {
  const files = await exampleFiles();
  const declared = declare(files, "sonnet");
  const codex = replace(declared, planner, "  model: opus\n", "  type: codex\n  model: gpt-6.2-sol\n");
  const alternate = replace(declared, planner, "x-churn:\n", "x-churn:\n  alternateHarness: { type: codex, model: gpt-6.2-sol }\n");
  for (const [candidate, message] of [
    [declared, undefined],
    [codex, "Codex ignores subagentModel because sub-agents are disabled"],
    [alternate, "Codex launches ignore subagentModel because sub-agents are disabled"],
  ] as const) {
    const result = await load(candidate);
    assert.ok(result.ok, JSON.stringify(result.problems));
    assert.deepEqual(result.problems.filter((p) => p.file === worker && p.path === path),
      message ? [{ level: "warning", file: worker, path, message }] : []);
  }
});
