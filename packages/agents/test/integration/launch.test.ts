import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { UserConfig } from "@churn/contracts";
import { checkEnvironment, gatewayProblem, gatewayToken, isGatewayAddress, launchEnvironment } from "../../src/index.ts";

const main = fileURLToPath(new URL("../fixtures/launch.ts", import.meta.url));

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
  const run = (account: string, { cwd = root, secrets = [] as string[], program = "claude", extra = {} as Record<string, string> } = {}) =>
    spawnSync(process.execPath, ["--import", import.meta.resolve("tsx"), main, JSON.stringify(config), account, JSON.stringify(secrets), program, "--model", "a b"], {
      cwd,
      env: { ...inherited, ...extra, PATH: [root, "/usr/bin"].join(delimiter) },
      encoding: "utf8",
    });
  const started = () => (existsSync(join(root, "started")) ? JSON.parse(readFileSync(join(root, "started"), "utf8")) : undefined);
  return { root, work, config, run, started };
}

test("replaces itself with the agent on the account's variables only", () => {
  const { config, run, started } = setup();
  config.accounts.personal!.env.CODEX_HOME = "/codex";
  const result = run("personal", { secrets: ["DEPLOY"], extra: { OPENAI_API_KEY: "paid", CODEX_HOME: "/other" } });
  assert.equal(result.status, 0, result.stderr);
  const { env, argv, pid } = started();
  assert.equal(pid, result.pid);
  assert.deepEqual(argv, ["--model", "a b"]);
  const ours = Object.fromEntries(Object.entries(env).filter(([name]) => /^(ANTHROPIC_|CLAUDE|OPENAI_|CODEX_|KEPT|DEPLOY|CHURN_WORKER)/.test(name)));
  // The token's source variable is read before it is removed.
  assert.deepEqual(ours, { CLAUDE_CONFIG_DIR: "/cfg", CODEX_HOME: "/codex", ANTHROPIC_AUTH_TOKEN: "old-key", DEPLOY: "from-command", KEPT: "yes", CHURN_WORKER: "1" });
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

/** An account that drops `EXAMPLE_TOKEN` and every `GATEWAY_` name, changed by `account`. */
function dropping(account: Partial<UserConfig["accounts"][string]> = {}) {
  const dir = realpathSync(tmpdir());
  const config: UserConfig = {
    factories: [],
    accounts: { personal: { env: {}, secretEnv: {}, dropEnv: ["EXAMPLE_TOKEN", "GATEWAY_*"], ...account } },
    trees: [{ path: dir, accounts: ["personal"] }],
    secrets: {},
    maxWorkers: 3,
    allowance: { claude: { slowPercent: 80, holdPercent: 95 } },
  };
  const inherited = { EXAMPLE_TOKEN: "old", GATEWAY_URL: "old", GATEWAY: "kept", EXAMPLE_TOKEN_2: "kept" };
  const options = { account: "personal", secrets: [] as string[] };
  return {
    config,
    worker: () => launchEnvironment(config, options, inherited, { dir }),
    driver: () => launchEnvironment(config, options, inherited, { dir, driver: true }),
    check: () => checkEnvironment(config, options, inherited),
  };
}

test("dropEnv removes names and prefixes from workers, checks and the driver", () => {
  const { worker, driver, check } = dropping();
  const kept = { GATEWAY: "kept", EXAMPLE_TOKEN_2: "kept" };
  assert.deepEqual(worker(), { ...kept, CHURN_WORKER: "1" });
  assert.deepEqual(check(), kept);
  assert.deepEqual(driver(), kept);
});

test("the account sets a dropped name again for its sessions, also from a dropped variable", (t) => {
  process.env.GATEWAY_SOURCE = "fresh";
  t.after(() => delete process.env.GATEWAY_SOURCE);
  const { config, worker, driver, check } = dropping({ env: { GATEWAY_URL: "own" }, secretEnv: { EXAMPLE_TOKEN: "source" } });
  config.secrets.source = { env: "GATEWAY_SOURCE" };
  for (const env of [worker(), driver()]) assert.deepEqual([env.GATEWAY_URL, env.EXAMPLE_TOKEN], ["own", "fresh"]);
  const checked = check();
  assert.ok(!("GATEWAY_URL" in checked) && !("EXAMPLE_TOKEN" in checked));
});

test("driver.env is the driver's alone, over the account's plain value and under its secret", () => {
  const { config, worker, driver, check } = dropping({ env: { PLAIN: "account" }, secretEnv: { SECRET: "key" } });
  config.secrets.key = { command: ["/bin/echo", "secret"] };
  config.driver = { env: { PLAIN: "driver", SECRET: "driver", CHURN_DRIVER_X: "1" } };
  const env = driver();
  assert.deepEqual([env.PLAIN, env.SECRET, env.CHURN_DRIVER_X], ["driver", "secret", "1"]);
  assert.equal(worker().PLAIN, "account");
  assert.ok(!("CHURN_DRIVER_X" in worker()));
  assert.ok(!("PLAIN" in check()) && !("CHURN_DRIVER_X" in check()));
});

test("with a side, the driver keeps the owner's credentials and nothing of the caller's agent", () => {
  const { config } = dropping();
  config.side = "personal";
  const inherited = {
    GH_TOKEN: "g", SSH_AUTH_SOCK: "s", PI_CODING_AGENT_DIR: "p", CHURN_WORKER: "1",
    ANTHROPIC_API_KEY: "k", CLAUDECODE: "1", CLAUDE_CONFIG_DIR: "/other",
  };
  const options = { account: "personal", secrets: [] };
  const driver = () => launchEnvironment(config, options, inherited, { dir: realpathSync(tmpdir()), driver: true });
  assert.deepEqual(driver(), { GH_TOKEN: "g", SSH_AUTH_SOCK: "s", PI_CODING_AGENT_DIR: "p" });
  config.accounts.personal!.dropEnv = ["GH_TOKEN", "SSH_*"];
  assert.deepEqual(driver(), { PI_CODING_AGENT_DIR: "p" });
});

const GATEWAY = "https://gateway.example.invalid/anthropic";
const command = (script: string) => ({ command: ["/bin/sh", "-c", script] });

/** A work installation whose account "work" reaches a gateway, changed by `account` and `secrets`. */
function gateway(account: Partial<UserConfig["accounts"][string]> = {}, secrets: UserConfig["secrets"] = {}) {
  const dir = realpathSync(tmpdir());
  const config: UserConfig = {
    side: "work",
    factories: [],
    accounts: {
      work: {
        env: { ANTHROPIC_BASE_URL: GATEWAY },
        secretEnv: { ANTHROPIC_AUTH_TOKEN: "gateway" },
        ...account,
      },
    },
    trees: [{ path: dir, accounts: ["work"] }],
    secrets: { gateway: command("echo sesame"), ...secrets },
    maxWorkers: 3,
    allowance: { claude: { slowPercent: 80, holdPercent: 95 } },
  };
  const launched = (options: { secrets?: string[]; harness?: string } = {}) =>
    launchEnvironment(config, { account: "work", secrets: [], ...options }, { ANTHROPIC_API_KEY: "old-key" }, { dir });
  return { config, launched };
}

/** The message of what `run` throws, after checking that it quotes nothing of the gateway. */
function refusal(run: () => unknown): string {
  let message = "";
  assert.throws(run, (error: Error) => {
    message = error.message;
    return error.cause === undefined;
  });
  assert.doesNotMatch(message, /gateway\.example|sesame|echo|\/bin\/sh|sk-plain/);
  return message;
}

test("a work account without a usable gateway is refused before any secret is read", () => {
  const ran = join(realpathSync(mkdtempSync(join(tmpdir(), "churn-gateway-"))), "ran");
  const secrets = { gateway: command(`touch ${ran}; echo sesame`) };
  const token = { ANTHROPIC_AUTH_TOKEN: "gateway" };
  const at = (address: string) => ({ env: { ANTHROPIC_BASE_URL: address } });
  const also = (env: Record<string, string>) => ({ env: { ANTHROPIC_BASE_URL: GATEWAY, ...env } });
  const cases: [Partial<UserConfig["accounts"][string]>, RegExp][] = [
    [{ env: {} }, /env\.ANTHROPIC_BASE_URL/],
    [at("  "), /env\.ANTHROPIC_BASE_URL/],
    [at("ftp://gateway.example.invalid"), /env\.ANTHROPIC_BASE_URL/],
    [at("https://user@gateway.example.invalid"), /env\.ANTHROPIC_BASE_URL/],
    [at("https://:sesame@gateway.example.invalid"), /env\.ANTHROPIC_BASE_URL/],
    [at(`${GATEWAY}?key=sesame`), /env\.ANTHROPIC_BASE_URL/],
    [at(`${GATEWAY}#part`), /env\.ANTHROPIC_BASE_URL/],
    [at("https://gateway.example\n.invalid"), /env\.ANTHROPIC_BASE_URL/],
    [{ secretEnv: { ...token, ANTHROPIC_BASE_URL: "gateway" } }, /secretEnv\.ANTHROPIC_BASE_URL/],
    [also({ ANTHROPIC_AUTH_TOKEN: "sk-plain" }), /env\.ANTHROPIC_AUTH_TOKEN/],
    [also({ ANTHROPIC_API_KEY: "sk-plain" }), /env\.ANTHROPIC_API_KEY/],
    [also({ CLAUDE_CODE_OAUTH_TOKEN: "sk-plain" }), /env\.CLAUDE_CODE_OAUTH_TOKEN/],
    [also({ CLAUDE_CODE_USE_BEDROCK: "1" }), /env\.CLAUDE_CODE_USE_BEDROCK/],
    [{ secretEnv: { ...token, CLAUDE_CODE_OAUTH_TOKEN: "gateway" } }, /secretEnv\.CLAUDE_CODE_OAUTH_TOKEN/],
    [{ secretEnv: { ...token, CLAUDE_CODE_USE_VERTEX: "gateway" } }, /secretEnv\.CLAUDE_CODE_USE_VERTEX/],
    [{ secretEnv: {} }, /secretEnv\.ANTHROPIC_AUTH_TOKEN/],
    [{ secretEnv: { ANTHROPIC_AUTH_TOKEN: "absent" } }, /secrets\.absent/],
  ];
  const before = process.env.CHURN_CONFIG_DIR;
  process.env.CHURN_CONFIG_DIR = "/test/config";
  try {
    for (const [account, setting] of cases) {
      const { config, launched } = gateway(account, secrets);
      const message = refusal(() => launched());
      assert.equal(message, gatewayProblem(config, "work"));
      assert.match(message, /^account "work" .*\/test\/config\/config\.yaml$/);
      assert.match(message, setting);
    }
  } finally {
    if (before === undefined) delete process.env.CHURN_CONFIG_DIR;
    else process.env.CHURN_CONFIG_DIR = before;
  }
  assert.ok(!existsSync(ran));
});

test("a work Claude worker gets the gateway's address and token", () => {
  const ours = (env: NodeJS.ProcessEnv) =>
    Object.fromEntries(Object.entries(env).filter(([name]) => name.startsWith("ANTHROPIC_")));
  const expected = { ANTHROPIC_BASE_URL: GATEWAY, ANTHROPIC_AUTH_TOKEN: "sesame" };
  // The API key's command would fail, and it is not run.
  const both = gateway({ secretEnv: { ANTHROPIC_API_KEY: "bad", ANTHROPIC_AUTH_TOKEN: "gateway" } }, { bad: command("exit 1") });
  assert.deepEqual(ours(both.launched()), expected);
  assert.deepEqual(ours(both.launched({ harness: "claude-code" })), expected);
  const keyOnly = gateway({ secretEnv: { ANTHROPIC_API_KEY: "gateway" } });
  assert.deepEqual(ours(keyOnly.launched()), expected);
  assert.equal(gatewayToken(keyOnly.config, "work"), "sesame");
  assert.deepEqual(ours(gateway({ env: { ANTHROPIC_BASE_URL: ` ${GATEWAY}\n` } }).launched()), expected);
});

test("a work driver gets the gateway, and is refused without one", () => {
  const driver = (config: UserConfig) =>
    launchEnvironment(config, { account: "work", secrets: [] }, {}, { dir: realpathSync(tmpdir()), driver: true });
  const env = driver(gateway().config);
  assert.deepEqual([env.ANTHROPIC_BASE_URL, env.ANTHROPIC_AUTH_TOKEN, env.CHURN_WORKER], [GATEWAY, "sesame", undefined]);
  assert.match(refusal(() => driver(gateway({ env: {} }).config)), /env\.ANTHROPIC_BASE_URL/);
});

test("the gateway's address is recognized however it is written", () => {
  const same = [GATEWAY, `${GATEWAY}//`, "https://Gateway.Example.invalid/anthropic", "https://gateway.example.invalid:443/anthropic"];
  for (const ours of same) {
    const { config } = gateway({ env: { ANTHROPIC_BASE_URL: ours } });
    for (const theirs of same) assert.ok(isGatewayAddress(config, "work", theirs), `${ours} ${theirs}`);
    for (const other of [
      "https://gateway.example.invalid", "https://gateway.example.invalid:8443/anthropic", "http://gateway.example.invalid/anthropic",
      "https://gateway.example.invalid/Anthropic", `${GATEWAY}?a=b`, ` ${GATEWAY}`, "gateway", "", undefined,
    ]) {
      assert.ok(!isGatewayAddress(config, "work", other), `${ours} ${other}`);
    }
  }
});

test("a work gateway token that cannot be read has no fallback", () => {
  const secretEnv = { ANTHROPIC_AUTH_TOKEN: "gateway", ANTHROPIC_API_KEY: "spare" };
  const spare = command("echo spare");
  for (const script of ["echo sesame >&2; exit 1", "echo '  '", "true"]) {
    const { launched } = gateway({ secretEnv }, { gateway: command(script), spare });
    assert.match(refusal(() => launched()), /^account "work" .*secret "gateway".*config\.yaml$/);
  }
  const slow = gateway({}, { gateway: command("sleep 5; echo sesame") });
  assert.match(refusal(() => gatewayToken(slow.config, "work", 100)), /secret "gateway"/);
});

test("a role secret cannot override the gateway, and only work Claude is gated", () => {
  const { launched } = gateway({}, { ANTHROPIC_BASE_URL: command("echo elsewhere") });
  assert.match(refusal(() => launched({ secrets: ["ANTHROPIC_BASE_URL"] })), /role secret "ANTHROPIC_BASE_URL"/);
  const bare = gateway({ env: {}, secretEnv: {} });
  assert.equal(bare.launched({ harness: "stub" }).ANTHROPIC_AUTH_TOKEN, undefined);
});

test("outside a work installation, workers and checks inherit no OpenAI or Codex variable", () => {
  const dir = realpathSync(tmpdir());
  const scrubbed = { OPENAI_API_KEY: "paid", OPENAI_BASE_URL: "elsewhere", CODEX_HOME: "/other", CODEX_API_KEY: "paid" };
  const kept = { OPENAI: "yes", CODEX: "yes", MY_CODEX_HOME: "yes", MY_OPENAI_API_KEY: "yes" };
  const inherited = { ...scrubbed, ...kept };
  const options = { account: "personal", secrets: [] as string[] };
  const config: UserConfig = {
    factories: [],
    accounts: { personal: { env: {}, secretEnv: {} } },
    trees: [{ path: dir, accounts: ["personal"] }],
    secrets: { key: { command: ["/bin/echo", "declared"] }, OPENAI_API_KEY: { command: ["/bin/echo", "role"] } },
    maxWorkers: 3,
    allowance: { claude: { slowPercent: 80, holdPercent: 95 } },
  };

  for (const side of [undefined, "personal"] as const) {
    const sided: UserConfig = side === undefined ? config : { ...config, side };
    assert.deepEqual(launchEnvironment(sided, options, inherited, { dir }), { ...kept, CHURN_WORKER: "1" });
    assert.deepEqual(checkEnvironment(sided, options, inherited), kept);
    assert.deepEqual(launchEnvironment(sided, options, inherited, { dir, driver: true }), inherited);

    const own = (account: UserConfig["accounts"][string], secrets: string[] = []) =>
      launchEnvironment({ ...sided, accounts: { personal: account } }, { ...options, secrets }, inherited, { dir });
    assert.equal(own({ env: { CODEX_HOME: "/codex" }, secretEnv: {} }).CODEX_HOME, "/codex");
    assert.equal(own({ env: {}, secretEnv: { OPENAI_API_KEY: "key" } }).OPENAI_API_KEY, "declared");
    assert.equal(own({ env: {}, secretEnv: {} }, ["OPENAI_API_KEY"]).OPENAI_API_KEY, "role");
  }

  const work = gateway().config;
  const atWork = { account: "work", secrets: [] };
  const worker = launchEnvironment(work, atWork, inherited, { dir });
  assert.deepEqual(Object.fromEntries(Object.keys(inherited).map((name) => [name, worker[name]])), inherited);
  assert.deepEqual(checkEnvironment(work, atWork, inherited), inherited);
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
