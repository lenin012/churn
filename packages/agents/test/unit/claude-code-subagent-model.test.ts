import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import test from "node:test";
import type { Role, UserConfig } from "@churn/contracts";
import { launchEnvironment } from "../../src/launch.ts";
import { sandbox } from "../helpers.ts";

const role: Role = {
  name: "planner", kind: "spec", instructions: "Plan.",
  harness: { type: "claude-code", model: "opus", effort: "high" },
  guidance: [], secrets: [], permissions: { access: "read", unlisted: "deny", allow: [], deny: [] },
  limits: { minutes: 60 }, mcpServers: {}, skills: [], setupCommands: [], hooks: [],
};

test("a role's sub-agent model reaches fresh and resumed Claude processes without leaking", async () => {
  const { request, adapter, env } = sandbox(role);
  const config: UserConfig = {
    factories: [], trees: [], maxWorkers: 1,
    allowance: { claude: { slowPercent: 80, holdPercent: 95 } },
    accounts: { a: { env: { CLAUDE_CODE_SUBAGENT_MODEL: "account" }, secretEnv: {} } }, secrets: {},
  };
  const effective = (launch: Awaited<ReturnType<typeof adapter.prepare>>, harness = "claude-code", driver = false) =>
    launchEnvironment(config, { account: "a", secrets: [], harness, env: launch.env },
      { ...env, CLAUDE_CODE_SUBAGENT_MODEL: "inherited", ...launch.env }, { dir: request.worktree, driver });
  const settings = (argv: string[]) => JSON.parse(readFileSync(argv[argv.indexOf("--settings") + 1]!, "utf8"));
  const flags = (argv: string[], sessionFlag: string) => {
    assert.equal(argv[argv.indexOf(sessionFlag) + 1], request.sessionId);
    assert.equal(argv[argv.indexOf("--model") + 1], "opus");
    assert.equal(argv[argv.indexOf("--effort") + 1], "high");
    assert.equal(argv[argv.indexOf("--setting-sources") + 1], "");
  };

  for (const sessionFlag of ["--session-id", "--resume"]) {
    const baseline = await adapter.prepare(request);
    const baselineSettings = settings(baseline.argv);
    const baselineEnv = effective(baseline);
    const declared = await adapter.prepare({ ...request, role: { ...role, subagentModel: "haiku" } });
    flags(declared.argv, sessionFlag);
    assert.deepEqual(declared.argv, baseline.argv);
    assert.deepEqual(settings(declared.argv), baselineSettings);
    assert.equal(effective(declared).CLAUDE_CODE_SUBAGENT_MODEL, "haiku");
    const secretConfig: UserConfig = {
      ...config,
      accounts: { a: { env: {}, secretEnv: { CLAUDE_CODE_SUBAGENT_MODEL: "source" } } },
      secrets: { source: { env: "CHURN_TEST_SUBAGENT_SOURCE" } },
    };
    process.env.CHURN_TEST_SUBAGENT_SOURCE = "secret";
    try {
      const fromSecret = launchEnvironment(secretConfig, { account: "a", secrets: [], harness: "claude-code", env: declared.env }, env, { dir: request.worktree });
      assert.equal(fromSecret.CLAUDE_CODE_SUBAGENT_MODEL, "haiku");
    } finally {
      delete process.env.CHURN_TEST_SUBAGENT_SOURCE;
    }
    assert.equal(effective(declared, "codex").CLAUDE_CODE_SUBAGENT_MODEL, "account");
    assert.equal(effective(declared, "claude-code", true).CLAUDE_CODE_SUBAGENT_MODEL, "account");
    const following = await adapter.prepare(request);
    assert.deepEqual(following.argv, baseline.argv);
    assert.deepEqual(settings(following.argv), baselineSettings);
    assert.deepEqual(following.env, baseline.env);
    assert.deepEqual(effective(following), baselineEnv);
    if (sessionFlag === "--session-id") {
      mkdirSync(dirname(baseline.transcriptPath!), { recursive: true });
      writeFileSync(baseline.transcriptPath!, "");
    }
  }
});
