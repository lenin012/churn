import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { UserConfig } from "@churn/contracts";
import { observeChecks, observeRun, observeSkillUse } from "../../src/skill-eval-observations.ts";
import type { observeRoleSettlement } from "../../src/attempt.ts";
import { parseScenarios } from "../../src/skill-eval-input.ts";
import type { guardedRunCheck } from "../../src/checks.ts";

test("settled trial and review records retain usage provenance and unpriced parts", () => {
  const card = { path: "fixture", models: { main: {
    input_cost_per_token: 1, cache_read_input_token_cost: 2,
    cache_creation_input_token_cost: 3, output_cost_per_token: 4,
  } } };
  const settled: Awaited<ReturnType<typeof observeRoleSettlement>> = {
    result: "reported", feedback: undefined, commit: undefined, notStarted: undefined,
    summary: { result: "reported", outcome: "done", denied: [], changedLines: 7, exitCode: 0, signal: null,
      startedAt: "2027-01-01T00:00:00Z", endedAt: "2027-01-01T00:00:02Z" },
    direction: { todos: [], recentTools: [], denied: [], refusedCalls: 0, lowerBound: false,
      tokens: { input: 3, cacheRead: 4, cacheCreation: 0, output: 5 },
      modelParts: [{ model: "main", tokens: { input: 3, cacheRead: 4, cacheCreation: 0, output: 5 } }] },
  };
  const record = observeRun(settled, "codex", card);
  assert.equal(record.outcome, "done");
  assert.equal(record.elapsedMs, 2000);
  assert.equal(record.changedLines, 7);
  assert.deepEqual(record.usage, { provenance: "session_totals", models: [
    { model: "main", input: 3, cacheRead: 4, cacheCreation: 0, output: 5 },
  ] });
  assert.deepEqual(record.price, { usd: { input: 3, cacheRead: 8, cacheCreation: 0, output: 20 }, fiveMinuteRate: false, oneHourRate: false });
  const review = structuredClone(settled);
  review.direction!.lowerBound = true;
  review.direction!.modelParts!.push({ model: "unknown", tokens: { input: 1, cacheRead: 0, cacheCreation: 0, output: 0 } });
  assert.equal(observeRun(review, "codex", card).usage?.provenance, "lower_bound");
  assert.deepEqual(observeRun(review, "codex", card).price, { unpriced: "model not on the card" });
  assert.deepEqual(observeRun(undefined, "codex", card), { result: null, outcome: null, elapsedMs: null,
    changedLines: null, usage: null, price: { unpriced: "no tokens" } });
  assert.equal(JSON.parse(JSON.stringify(record)).usage.models[0].model, "main");
});

test("trial checks use frozen declarations and the filtered check environment", async () => {
  const config: UserConfig = {
    factories: [], trees: [], maxWorkers: 1, allowance: { claude: { slowPercent: 80, holdPercent: 95 } },
    accounts: { a: { env: {}, secretEnv: { ACCOUNT_SECRET: "source" }, dropEnv: ["DROP_*"] } }, secrets: {},
  };
  const declarations = {
    pass: { run: "trusted pass", timeoutMinutes: 1, required: true, inheritEnv: ["ALLOWED", "ACCOUNT_SECRET", "ROLE_SECRET", "DROP_ME", "CHURN_WORKER"] },
    fail: { run: "trusted fail", timeoutMinutes: 1, required: true },
    broken: { run: "trusted broken", timeoutMinutes: 1, required: true },
  };
  const [scenario] = parseScenarios({ one: { title: "One", brief: "", kind: "fits", checks: ["pass", "fail", "broken"] } },
    declarations, () => "base", (id) => id);
  declarations.pass.run = "forged command";
  const seen: { name: string; run: string; env: NodeJS.ProcessEnv; checkout: string }[] = [];
  const execute: typeof guardedRunCheck = async (check, checkout, _runDir, _log, env) => {
    seen.push({ name: check.name, run: check.run, env, checkout });
    if (check.name === "broken") throw new Error("unavailable");
    return { command: check.run, exitCode: check.name === "pass" ? 0 : 1, passed: check.name === "pass", timedOut: check.name === "fail", outputSha256: "hash" };
  };
  const results = await observeChecks(scenario!, "/result", "/logs", config, { account: "a", secrets: ["ROLE_SECRET"] },
    { PATH: "/bin", ALLOWED: "yes", ACCOUNT_SECRET: "x", ROLE_SECRET: "x", DROP_ME: "x", CHURN_WORKER: "x", OTHER: "x" }, execute);
  assert.deepEqual(results, [
    { name: "pass", verdict: "passed", timedOut: false },
    { name: "fail", verdict: "failed", timedOut: true },
    { name: "broken", verdict: "unknown" },
  ]);
  assert.deepEqual(seen.map(({ name, run, checkout }) => ({ name, run, checkout })), [
    { name: "pass", run: "trusted pass", checkout: "/result" },
    { name: "fail", run: "trusted fail", checkout: "/result" },
    { name: "broken", run: "trusted broken", checkout: "/result" },
  ]);
  assert.deepEqual(seen[0]!.env, { PATH: "/bin", ALLOWED: "yes" });
  assert.deepEqual(seen[1]!.env, { PATH: "/bin" });
  assert.throws(() => parseScenarios({ one: { title: "One", brief: "", kind: "fits", checks: ["forged"] } },
    declarations, () => "base", (id) => id), /invalid checks/);
  assert.deepEqual(await observeChecks({ ...scenario!, checks: {} }, "/result", "/logs", config,
    { account: "a", secrets: [] }, {}, execute), []);
});

const candidate = { name: "durable-tasks", deliveredPath: "/run/skills/durable-tasks/SKILL.md" };
const claudeCall = (skill: string) => ({ type: "assistant", message: { content: [
  { type: "tool_use", id: "call", name: "Skill", input: { skill } },
] } });
const claudeResult = (error = false) => ({ type: "user", message: { content: [
  { type: "tool_result", tool_use_id: "call", is_error: error },
] } });
const codexCall = (cmd: string) => ({ type: "response_item", payload: {
  type: "function_call", name: "exec_command", call_id: "call", arguments: JSON.stringify({ cmd }),
} });
const codexResult = (code: number) => ({ type: "response_item", payload: {
  type: "function_call_output", call_id: "call", output: `Chunk ID: abc\nProcess exited with code ${code}\nFinal output:\ncontents`,
} });

test("skill use requires structured successful activity for the candidate", async () => {
  const dir = await mkdtemp(join(tmpdir(), "skill-use-"));
  const path = join(dir, "session.jsonl");
  const observe = async (harness: string, rows: unknown[], suffix = "\n") => {
    await writeFile(path, rows.map((row) => JSON.stringify(row)).join("\n") + suffix);
    return observeSkillUse(harness, path, candidate);
  };
  try {
    assert.equal(await observe("claude-code", [claudeCall(candidate.name), claudeResult()]), "used");
    assert.equal(await observe("claude-code", [claudeCall(candidate.name), claudeResult(true)]), "not_used");
    assert.equal(await observe("claude-code", [claudeCall("another"), claudeResult()]), "not_used");
    assert.equal(await observe("claude-code", [{ type: "assistant", message: { content: [{ type: "text", text: candidate.name }] } }]), "not_used");
    assert.equal(await observe("claude-code", [claudeCall(candidate.name)]), "unknown");
    assert.equal(await observe("codex", [codexCall(`cat ${candidate.deliveredPath}`), codexResult(0)]), "used");
    assert.equal(await observe("codex", [codexCall(`cat '${candidate.deliveredPath}'`), codexResult(1)]), "not_used");
    assert.equal(await observe("codex", [codexCall("cat /run/skills/another/SKILL.md"), codexResult(0)]), "not_used");
    assert.equal(await observe("codex", [codexCall(`sed -n '1,20p' ${candidate.deliveredPath}`), codexResult(0)]), "unknown");
    assert.equal(await observe("codex", [codexCall(`echo ${candidate.deliveredPath}`), codexResult(0)]), "not_used");
    assert.equal(await observe("codex", [codexCall(`cat ${candidate.deliveredPath}`)]), "unknown");
    assert.equal(await observe("codex", [codexCall(`cat ${candidate.deliveredPath}`), codexResult(0)], ""), "unknown");
    assert.equal(await observeSkillUse("pi", path, candidate), "unknown");
    assert.equal(await observeSkillUse("codex", join(dir, "missing"), candidate), "unknown");
    await writeFile(path, "not json\n");
    assert.equal(await observeSkillUse("codex", path, candidate), "unknown");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
