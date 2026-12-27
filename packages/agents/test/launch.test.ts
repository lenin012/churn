import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { UserConfig } from "@churn/contracts";
import { checkEnvironment, launchEnvironment } from "../src/index.ts";

const main = fileURLToPath(new URL("./fixtures/launch.ts", import.meta.url));

function setup() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "churn-agents-")));
  const work = join(root, "work");
  mkdirSync(work);
  const fake = join(root, "claude");
  writeFileSync(fake, `#!${process.execPath}\nrequire("fs").writeFileSync("${root}/started", JSON.stringify({ env: process.env, argv: process.argv.slice(2), pid: process.pid }));\n`);
  chmodSync(fake, 0o755);
  const config: UserConfig = {
    factories: [],
    accounts: {
      personal: { env: { CLAUDE_CONFIG_DIR: "/cfg" }, secretEnv: { ANTHROPIC_AUTH_TOKEN: "token" } },
      work: { env: {}, secretEnv: {} },
    },
    trees: [{ path: work, accounts: ["work"] }],
    secrets: { token: { env: "ANTHROPIC_API_KEY" }, DEPLOY: { command: ["/bin/echo", "from-command"] }, gone: { env: "CHURN_UNSET" } },
    maxWorkers: 3,
    allowance: { claude: { slowPercent: 80, holdPercent: 95 } },
  };
  const inherited = { ANTHROPIC_API_KEY: "old-key", ANTHROPIC_BASE_URL: "x", CLAUDECODE: "1", CLAUDE_CODE_X: "y", KEPT: "yes" };
  const run = (account: string, { cwd = root, secrets = [] as string[], program = "claude" } = {}) =>
    spawnSync(process.execPath, ["--import", import.meta.resolve("tsx"), main, JSON.stringify(config), account, JSON.stringify(secrets), program, "--model", "a b"], {
      cwd,
      env: { ...inherited, PATH: [root, "/usr/bin"].join(delimiter) },
      encoding: "utf8",
    });
  const started = () => (existsSync(join(root, "started")) ? JSON.parse(readFileSync(join(root, "started"), "utf8")) : undefined);
  return { root, work, run, started };
}

test("replaces itself with the agent on the account's variables only", () => {
  const { run, started } = setup();
  const result = run("personal", { secrets: ["DEPLOY"] });
  assert.equal(result.status, 0, result.stderr);
  const { env, argv, pid } = started();
  assert.equal(pid, result.pid);
  assert.deepEqual(argv, ["--model", "a b"]);
  const ours = Object.fromEntries(Object.entries(env).filter(([name]) => /^(ANTHROPIC_|CLAUDE|KEPT|DEPLOY|CHURN_WORKER)/.test(name)));
  // The token's source variable is read before it is removed.
  assert.deepEqual(ours, { CLAUDE_CONFIG_DIR: "/cfg", ANTHROPIC_AUTH_TOKEN: "old-key", DEPLOY: "from-command", KEPT: "yes", CHURN_WORKER: "1" });
});

test("a check gets the environment without the agent's login, secrets, and mark", () => {
  const config: UserConfig = {
    factories: [],
    accounts: { personal: { env: { EXTRA: "1" }, secretEnv: { AGENT_KEY: "key" } } },
    trees: [],
    secrets: {},
    maxWorkers: 3,
    allowance: { claude: { slowPercent: 80, holdPercent: 95 } },
  };
  const inherited = { ANTHROPIC_API_KEY: "k", CLAUDECODE: "1", AGENT_KEY: "k", DEPLOY: "d", CHURN_WORKER: "1", KEPT: "yes" };
  assert.deepEqual(checkEnvironment(config, { account: "personal", secrets: ["DEPLOY"] }, inherited), { KEPT: "yes" });
});

test("with a side, the driver's credentials and session stay the factory's", () => {
  const dir = realpathSync(tmpdir());
  const config: UserConfig = {
    factories: [],
    accounts: { personal: { env: {}, secretEnv: {} } },
    trees: [{ path: dir, accounts: ["personal"] }],
    secrets: {},
    maxWorkers: 3,
    allowance: { claude: { slowPercent: 80, holdPercent: 95 } },
  };
  const driver = { GH_TOKEN: "g", SSH_AUTH_SOCK: "s", PI_CODING_AGENT_DIR: "p" };
  const inherited = { ...driver, HC_SESSION: "factory", HOME: "/h", GNUPGHOME: "/g", GPG_TTY: "/t" };
  const options = { account: "personal", secrets: [] };
  const { GH_TOKEN, SSH_AUTH_SOCK, PI_CODING_AGENT_DIR, ...kept } = inherited;

  assert.deepEqual(launchEnvironment(config, options, inherited, { dir }), { ...inherited, CHURN_WORKER: "1" });
  assert.deepEqual(checkEnvironment(config, options, inherited), inherited);
  const sided: UserConfig = { ...config, side: "personal" };
  assert.deepEqual(launchEnvironment(sided, options, inherited, { dir }), { ...kept, CHURN_WORKER: "1" });
  assert.deepEqual(checkEnvironment(sided, options, inherited), kept);

  const replacing: UserConfig = {
    ...sided,
    accounts: { personal: { env: { HC_SESSION: "account", GH_TOKEN: "own" }, secretEnv: {} } },
    secrets: { HC_SESSION: { command: ["/bin/echo", "secret"] } },
  };
  const secret = { account: "personal", secrets: ["HC_SESSION"] };
  const set = launchEnvironment(replacing, secret, inherited, { dir });
  assert.deepEqual([set.HC_SESSION, set.GH_TOKEN], ["factory", "own"]);
  assert.ok(!("HC_SESSION" in launchEnvironment(replacing, secret, driver, { dir })));
  assert.equal(checkEnvironment(replacing, secret, inherited).HC_SESSION, "factory");
});

test("starts nothing when it may not", () => {
  const { work, run, started } = setup();
  for (const [result, message] of [
    [run("personal", { cwd: work }), /may not run in/],
    [run("nobody"), /is not in the user config/],
    [run("work", { secrets: ["gone"] }), /secret "gone" has no value/],
    [run("work", { secrets: ["missing"] }), /secret "missing" is not in the user config/],
    [run("work", { program: "no-such-program" }), /cannot run no-such-program/],
  ] as const) {
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, message);
  }
  assert.equal(started(), undefined);
});
