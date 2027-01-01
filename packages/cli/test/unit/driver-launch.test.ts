import assert from "node:assert/strict";
import { test } from "node:test";
import type { UserConfig } from "@churn/contracts";
import { prepareCodexDriver } from "../../src/driver-codex.ts";

const config = (): UserConfig => ({
  side: "personal", factories: [], trees: [{ path: "/repo", accounts: ["owner"] }], secrets: {}, maxWorkers: 1,
  allowance: { claude: { slowPercent: 80, holdPercent: 95 } },
  accounts: { owner: { env: { CODEX_HOME: "/account/codex", OPENAI_API_KEY: "account-key" }, secretEnv: {}, dropEnv: [] } },
});
const input = () => ({ repo: "/repo", churn: "/state/bin/churn", account: "owner", config: config(),
  instructions: "skill\nproject facts\nabsolute churn\nforeground wait", args: [] as string[],
  inherited: { HOME: "/home/owner", PATH: "/bin", OPENAI_API_KEY: "inherited", CODEX_API_KEY: "inherited" } });

test("work installations and passthrough are refused before effects", () => {
  const work = input(); work.config.side = "work"; work.args = ["--anything"];
  const noEffects = { problem: () => { throw new Error("unexpected effect"); }, signedIn: () => { throw new Error("unexpected effect"); } };
  assert.throws(() => prepareCodexDriver(work, noEffects), /work installation/);
  const args = input(); args.args = ["--anything"];
  assert.throws(() => prepareCodexDriver(args, noEffects), /passthrough/);
});

test("selected account home and subscription environment reach sign-in and launch", () => {
  const value = input();
  let probed = false;
  const result = prepareCodexDriver(value, {
    problem: (_side, env) => { assert.equal(env.CODEX_HOME, "/account/codex"); return undefined; },
    signedIn: (env) => { probed = true; assert.equal(env.CODEX_HOME, "/account/codex"); return true; },
  });
  assert.ok(probed);
  assert.equal(result.env.OPENAI_API_KEY, undefined);
  assert.equal(result.env.CODEX_API_KEY, undefined);
  assert.equal(result.env.CHURN_DRIVER, "1");
  assert.equal(result.env.CHURN_WORKER, undefined);
  assert.deepEqual(result.argv, ["codex", "--cd", "/repo",
    "-c", 'mcp_servers.churn.command="/state/bin/churn"',
    "-c", 'mcp_servers.churn.args=["driver-mcp","--repo","/repo"]',
    "-c", `developer_instructions=${JSON.stringify(value.instructions)}`]);
});

test("default home, model and sign-in failures", () => {
  const value = input(); value.config.accounts.owner!.env = {};
  value.config.driver = { codexModel: "configured-model" };
  const deps = { problem: () => undefined, signedIn: (env: NodeJS.ProcessEnv) => { assert.equal(env.CODEX_HOME, "/home/owner/.codex"); return true; } };
  assert.deepEqual(prepareCodexDriver(value, deps).argv.slice(0, 5), ["codex", "--cd", "/repo", "--model", "configured-model"]);
  assert.throws(() => prepareCodexDriver(value, { ...deps, signedIn: () => false }), /requires a ChatGPT sign-in/);
  assert.throws(() => prepareCodexDriver(value, { ...deps, problem: () => "home problem" }), /home problem/);
  value.config.trees = [{ path: "/repo", accounts: ["other"] }];
  assert.throws(() => prepareCodexDriver(value, deps), /account/);
});
