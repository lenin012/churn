import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { UserConfig } from "@churn/contracts";
import { driverSessionsOf, openDb } from "../../src/db.ts";
import { codexDriverPrompt, driverHarness, prepareCodexDriver, recordCodexDriverObservation } from "../../src/driver-codex.ts";
import { driverArguments } from "../../src/driver.ts";

const config = (): UserConfig => ({
  side: "personal", factories: [], trees: [{ path: "/repo", accounts: ["owner"] }], secrets: {}, maxWorkers: 1,
  allowance: { claude: { slowPercent: 80, holdPercent: 95 } },
  accounts: { owner: { env: { CODEX_HOME: "/account/codex", OPENAI_API_KEY: "account-key" }, secretEnv: {}, dropEnv: [] } },
});
const input = () => ({ repo: "/repo", churn: "/state/bin/churn", account: "owner", config: config(),
  instructions: "skill\nproject facts\nabsolute churn\nforeground wait", args: [] as string[],
  inherited: { HOME: "/home/owner", PATH: "/bin", OPENAI_API_KEY: "inherited", CODEX_API_KEY: "inherited" } });

test("Codex instructions use a foreground wait and the absolute shim", () => {
  const prompt = codexDriverPrompt({ skill: "as a background command\n| `heartbeat` | Nothing is new, so run the helper again |",
    repo: "/repo", id: "project", config: "/config", churn: "/state/bin/churn", home: "none", branch: "main",
    node: "/bin/node", helper: "/skill/wait.mjs" });
  assert.match(prompt, /as a foreground command/);
  assert.doesNotMatch(prompt, /background command/);
  assert.match(prompt, /--codex --churn '\/state\/bin\/churn'/);
  assert.match(prompt, /last action.*foreground/);
  assert.match(prompt, /cursor and handled keys/);
});

test("Claude arguments preserve owner tail and resume handling", () => {
  const args = { repo: "/repo", churn: "/state/bin/churn", db: "/db", prompt: "prompt", model: "fable",
    args: ["--resume", "session", "--", "prompt"] };
  const argv = driverArguments(args);
  assert.deepEqual(argv.slice(-6), ["--system-prompt-snapshot", "off", ...args.args]);
  assert.equal(argv[0], "claude");
  assert.equal(driverHarness(undefined, args.args), driverHarness("claude-code", args.args));
  assert.equal(driverHarness("codex", []), "codex");
  assert.throws(() => driverHarness("other", []), /claude-code or codex/);
  assert.throws(() => driverHarness("codex", ["--resume"]), /passthrough/);
});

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

test("Codex observations keep the first time and bind to the supplied project", () => {
  const root = mkdtempSync(join(tmpdir(), "churn-codex-observation-"));
  try {
    const dbPath = join(root, "project.sqlite");
    const observation = { db: dbPath, repo: "/fixed/project", sessionId: "session-1", at: "2027-01-01T00:00:00Z" };
    for (const sessionId of [null, "", "  ", "bad\0id"]) recordCodexDriverObservation({ ...observation, sessionId });
    recordCodexDriverObservation(observation);
    recordCodexDriverObservation({ ...observation, at: "2027-01-02T00:00:00Z" });
    assert.throws(() => recordCodexDriverObservation({ ...observation, repo: "relative" }), /absolute paths/);
    const db = openDb(dbPath);
    try {
      assert.deepEqual(driverSessionsOf(db, "/fixed/project"), [{
        repo: "/fixed/project", sessionId: "session-1", startedAt: observation.at, transcriptPath: null, harness: "codex",
      }]);
      assert.deepEqual(driverSessionsOf(db, "/other/project"), []);
    } finally { db.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
