import { CHURN_CONFIG_DIR, CHURN_STATE_DIR, cli, git, HOME, makeRepo, repo, root, TEST_LIMIT_MS } from "../env.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { statePaths } from "@churn/journal";
import { quoted } from "../../src/project-home.ts";

const factory = { ".factory/factory.yaml": "x-churn: { id: t, account: personal }\n" };
makeRepo(factory);
const linked = join(root, "linked");
git(repo, "worktree", "add", "-q", linked);

const other = join(root, "other");
mkdirSync(join(other, ".factory"), { recursive: true });
writeFileSync(join(other, ".factory/factory.yaml"), factory[".factory/factory.yaml"]);
git(other, "init", "-q", "-b", "main");

const codexHome = join(root, "codex-home");
mkdirSync(codexHome);
writeFileSync(join(CHURN_CONFIG_DIR!, "config.yaml"), JSON.stringify({
  factories: [{ path: repo }],
  driver: { codexModel: "configured-model" },
  accounts: { personal: { env: { CODEX_HOME: codexHome, OPENAI_BASE_URL: "account-value" }, secretEnv: { ACCOUNT_KEY: "never" } } },
  // Resolving it would fail the launch.
  secrets: { never: { command: ["/usr/bin/false"] } },
}));

const probe = join(root, "probe.json");
const launched = join(root, "launch.json");
const stubs = join(root, "stubs");
mkdirSync(stubs);
writeFileSync(join(stubs, "codex"), `#!${process.execPath}
const argv = process.argv.slice(2);
const login = argv.join(" ") === "login status";
require("fs").writeFileSync(login ? ${JSON.stringify(probe)} : ${JSON.stringify(launched)},
  JSON.stringify({ pid: process.pid, argv, cwd: process.cwd(), env: process.env }));
if (login) console.log("Logged in using ChatGPT");
`);
chmodSync(join(stubs, "codex"), 0o755);

// No provider setting of the caller comes along; only the dummies below do.
for (const name of Object.keys(process.env)) if (/^(ANTHROPIC|OPENAI|CODEX)_/.test(name)) delete process.env[name];
const env = {
  ...process.env,
  PATH: `${stubs}${delimiter}${process.env.PATH}`,
  OPENAI_API_KEY: "dummy",
  CODEX_API_KEY: "dummy",
  ANTHROPIC_API_KEY: "dummy",
};

const run = (args: string[], cwd: string) =>
  spawnSync(process.execPath, [cli, "driver", "--harness", "codex", ...args], { cwd, env, encoding: "utf8", timeout: 60_000 });
const captured = (path: string) => JSON.parse(readFileSync(path, "utf8"));

test("churn driver --harness codex launches the signed-in Codex in the main checkout, or nothing", { timeout: TEST_LIMIT_MS }, () => {
  const churn = statePaths(process.env).churn;
  const result = run([], linked);
  assert.equal(result.status, 0, result.stderr);
  const login = captured(probe);
  const codex = captured(launched);
  assert.equal(codex.pid, result.pid);
  assert.deepEqual(login.argv, ["login", "status"]);
  assert.deepEqual([login.cwd, codex.cwd], [repo, repo]);

  const instructionsArg: string = codex.argv[7];
  assert.deepEqual(codex.argv, [
    "--cd", repo, "--model", "configured-model",
    "-c", `mcp_servers.churn={command="${churn}",args=["driver-mcp","--repo","${repo}"],` +
      `env={"CHURN_LAUNCH"=${JSON.stringify(codex.env.CHURN_LAUNCH)}},enabled=true}`,
    "-c", instructionsArg,
  ]);
  const mark = JSON.parse(codex.env.CHURN_LAUNCH);
  assert.match(mark.id, /^churn-launch-/);
  assert.equal(mark.repo, repo);
  assert.ok(instructionsArg.startsWith("developer_instructions="), instructionsArg);
  const instructions: string = JSON.parse(instructionsArg.slice("developer_instructions=".length));
  assert.ok(instructions.startsWith("First, call the project-bound churn MCP server's floor tool."));
  assert.ok(instructions.includes(`- Main checkout: ${repo}\n`));
  assert.ok(instructions.includes("- Factory id: t\n"));
  assert.ok(instructions.includes(`wait.mjs' --codex --churn ${quoted(churn)}`));

  for (const { env } of [login, codex]) {
    assert.deepEqual(Object.keys(env).filter((name) => /^(OPENAI|CODEX)_/.test(name)), ["CODEX_HOME"]);
    assert.equal(env.CODEX_HOME, codexHome);
    assert.deepEqual([env.ANTHROPIC_API_KEY, env.ACCOUNT_KEY, env.CHURN_WORKER], [undefined, undefined, undefined]);
    assert.deepEqual(
      [env.CHURN_DRIVER, env.HOME, env.HC_SESSION, env.CHURN_STATE_DIR, env.CHURN_CONFIG_DIR],
      ["1", HOME, process.env.HC_SESSION, CHURN_STATE_DIR, CHURN_CONFIG_DIR],
    );
  }

  for (const [args, diagnostic] of [
    [[other], /is not registered/],
    [[repo, "--", "--resume"], /does not take passthrough arguments/],
  ] as const) {
    for (const path of [probe, launched, churn]) rmSync(path, { force: true });
    const refused = run([...args], linked);
    assert.equal(refused.status, 1, refused.stderr);
    assert.match(refused.stderr, diagnostic);
    for (const path of [probe, launched, churn]) assert.equal(existsSync(path), false, path);
  }
});

test("a project's servers reach Codex, and its skills are named as left out", { timeout: TEST_LIMIT_MS }, () => {
  const skill = join(root, "review");
  mkdirSync(skill);
  writeFileSync(join(skill, "SKILL.md"), "# Review\n");
  const configFile = join(CHURN_CONFIG_DIR!, "config.yaml");
  const original = readFileSync(configFile, "utf8");
  writeFileSync(configFile, JSON.stringify({
    ...JSON.parse(original),
    factories: [{ path: repo, driver: { skills: [skill], mcpServers: {
      docs: { command: "docs-server", tools: ["search"] },
      web: { url: "https://example.test/mcp", tools: [] },
    } } }],
  }));
  try {
    const state = () => [readdirSync(codexHome, { recursive: true }), git(repo, "status", "--porcelain", "--ignored")];
    const before = state();
    const result = run([], repo);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, `The Codex driver cannot load the project's skills: "review"; and ` +
      "does not pre-approve the listed tools, which follow Codex's normal permissions, of: docs\n");
    const { argv } = captured(launched);
    assert.deepEqual(argv.filter((arg: string) => arg.startsWith("mcp_servers.")).slice(1), [
      'mcp_servers.docs={command="docs-server",enabled=true}',
      'mcp_servers.web={url="https://example.test/mcp",enabled=true}',
    ]);
    assert.deepEqual(state(), before);
  } finally { writeFileSync(configFile, original); }
});
