import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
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

// Guards what the launch gives Claude Code. Only a provider's usage can show a cache hit.
test("a later step, a continue and a report keep the cache inputs of the fresh launch", async () => {
  const worker: Role = {
    ...role,
    name: "implementer",
    kind: "implement",
    permissions: { ...role.permissions, access: "write" },
    guidance: [{ path: "AGENTS.md", text: "Write small code." }],
    skills: [{ name: "style", files: { "SKILL.md": "Keep it short.\n" } }],
    mcpServers: { docs: { command: "docs-server" } },
    hooks: [{ format: "claude-code", path: ".factory/hooks", events: { Stop: [] } }],
  };

  for (const promptCacheTtl of [undefined, "5m", "1h"] as const) {
    const { request, adapter } = sandbox({ ...worker, ...(promptCacheTtl && { promptCacheTtl }) });
    const launch = async (given: typeof request) => {
      const { argv, env, transcriptPath } = await adapter.prepare(given);
      const read = (file: string) => readFileSync(join(given.runDir, file), "utf8");
      const withoutRun = (text: string) => text.replaceAll(given.runDir, "<run>");
      return {
        argv,
        env,
        transcriptPath,
        shape: argv.slice(0, -1).map(withoutRun),
        message: argv.at(-1),
        settings: JSON.parse(withoutRun(read("settings.json"))),
        files: ["mcp.json", "instructions.md", "plugin/skills/style/SKILL.md"].map(read),
        plugin: readdirSync(join(given.runDir, "plugin"), { recursive: true }).sort(),
      };
    };

    const fresh = await launch(request);
    assert.equal(fresh.message, `Read the brief at ${request.briefPath} and do what it says.`);
    const unstarted = await launch({ ...request, message: "next" });
    assert.deepEqual(unstarted.shape, fresh.shape);
    assert.equal(unstarted.message, fresh.message);

    mkdirSync(dirname(fresh.transcriptPath!), { recursive: true });
    writeFileSync(fresh.transcriptPath!, "");

    const runDir = join(dirname(request.runDir), "implement-2");
    const briefPath = join(runDir, "brief.md");
    mkdirSync(runDir);
    writeFileSync(briefPath, "# Run churn-1/implement/2\n");

    for (const [given, opening] of [
      [{ ...request, message: "continue" }, `You were stopped. Read the brief at ${request.briefPath} again`],
      [{ ...request, message: "report" }, `You have not reported yet. Read ${request.briefPath} again`],
      [{ ...request, message: "next", runDir, briefPath }, `Your next task is in the brief at ${briefPath}.`],
    ] as const) {
      const resumed = await launch(given);

      assert.deepEqual(resumed.files, fresh.files);
      assert.deepEqual(resumed.plugin, fresh.plugin);
      assert.deepEqual(resumed.settings, fresh.settings);
      assert.deepEqual(resumed.env, fresh.env);
      assert.deepEqual(resumed.shape, fresh.shape.map((arg) => (arg === "--session-id" ? "--resume" : arg)));
      assert.ok(resumed.message!.startsWith(opening), resumed.message);
      assert.equal(resumed.settings.promptCacheTtl, promptCacheTtl);
      assert.equal(resumed.settings.subagentPromptCacheTtl, promptCacheTtl);
      for (const rule of ["Read(/<run>/brief.md)", "Read(/<run>/plugin/**)"]) {
        assert.ok(resumed.settings.permissions.allow.includes(rule), rule);
      }
      if (given.runDir !== request.runDir) {
        const written = readFileSync(join(given.runDir, "settings.json"), "utf8");
        assert.ok(![...resumed.argv, written].some((text) => text.includes(request.runDir)));
      }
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
