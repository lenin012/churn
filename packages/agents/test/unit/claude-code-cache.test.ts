import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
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

test("fresh and resumed launches of every role return Bash to the worktree after each command", async () => {
  const writer: Role = { ...role, kind: "implement", permissions: { ...role.permissions, access: "write" } };
  const withOptions = (base: Role): Role => ({
    ...base,
    promptCacheTtl: "1h",
    permissions: { ...base.permissions, unlisted: "auto" },
    limits: { minutes: 5 },
    hooks: [{ format: "claude-code", path: ".factory/hooks", events: { Stop: [] } }],
  });

  for (const base of [role, writer]) {
    for (const variant of [base, withOptions(base)]) {
      const { request, adapter } = sandbox(variant);
      const env = () => JSON.parse(readFileSync(join(request.runDir, "settings.json"), "utf8")).env;

      const fresh = await adapter.prepare(request);
      assert.ok(fresh.argv.includes("--session-id"));
      assert.equal(env().CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR, "1");

      mkdirSync(dirname(fresh.transcriptPath!), { recursive: true });
      writeFileSync(fresh.transcriptPath!, "");
      const resumed = await adapter.prepare({ ...request, message: "continue" });
      assert.ok(resumed.argv.includes("--resume"));
      assert.equal(env().CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR, "1");
    }
  }
});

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
