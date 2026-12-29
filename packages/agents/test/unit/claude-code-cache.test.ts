import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import type { Role } from "@churn/contracts";
import { sandbox } from "../helpers.ts";

const role: Role = {
  name: "planner",
  kind: "spec",
  instructions: "Plan.",
  harness: { type: "claude-code", model: "opus" },
  guidance: [],
  secrets: [],
  permissions: { access: "read", unlisted: "deny", allow: [], deny: [] },
  limits: { minutes: 60 },
  mcpServers: {},
  skills: [],
  setupCommands: [],
  hooks: [],
};

const removed = ["Artifact", "Workflow", "ScheduleWakeup", "AskUserQuestion", "ReportFindings", "ListAgents"];

test("a launch leaves out unused features, and a cache request changes only the two cache settings", async () => {
  const { request, adapter } = sandbox(role);
  const settings = () => JSON.parse(readFileSync(join(request.runDir, "settings.json"), "utf8"));

  const unset = await adapter.prepare(request);
  const before = settings();

  for (const promptCacheTtl of [undefined, "5m", "1h"] as const) {
    const opted = await adapter.prepare({ ...request, role: { ...role, ...(promptCacheTtl && { promptCacheTtl }) } });
    const after = settings();

    assert.equal(after.promptSuggestionEnabled, false);
    assert.equal(after.awaySummaryEnabled, false);
    assert.equal(after.feedbackSurveyRate, 0);
    assert.equal(after.enableArtifact, false);
    if (promptCacheTtl) {
      assert.equal(after.promptCacheTtl, promptCacheTtl);
      assert.equal(after.subagentPromptCacheTtl, promptCacheTtl);
    } else {
      assert.ok(!("promptCacheTtl" in after) && !("subagentPromptCacheTtl" in after));
    }

    const flag = opted.argv.indexOf("--disallowedTools");
    assert.deepEqual(opted.argv.slice(flag + 1, flag + 1 + removed.length), removed);
    assert.match(opted.argv[flag + 1 + removed.length]!, /^--/);
    for (const broad of ["--tools", "--allowedTools"]) assert.ok(!opted.argv.includes(broad), broad);
    assert.deepEqual(
      after.permissions.deny.filter((rule: string) => removed.includes(rule) || rule.includes("claude-artifacts")),
      [],
    );

    assert.deepEqual(after, {
      ...before,
      ...(promptCacheTtl && { promptCacheTtl, subagentPromptCacheTtl: promptCacheTtl }),
    });
    assert.deepEqual(opted.argv, unset.argv);
    assert.deepEqual(opted.env, unset.env);
  }
});
