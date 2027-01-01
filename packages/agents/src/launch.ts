import { execFileSync } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import type { UserConfig } from "@churn/contracts";
import { checkAccount } from "@churn/definition";

function secretValue(config: UserConfig, name: string, limitMs?: number): string {
  const secret = Object.hasOwn(config.secrets, name) ? config.secrets[name]! : undefined;
  if (!secret) throw new Error(`secret "${name}" is not in the user config`);
  const value =
    "env" in secret
      ? process.env[secret.env]
      : execFileSync(secret.command[0]!, secret.command.slice(1), {
          encoding: "utf8",
          // A bounded read has nobody watching it, so the command's stderr is not shown.
          stdio: ["ignore", "pipe", limitMs === undefined ? "inherit" : "ignore"],
          timeout: limitMs,
          killSignal: "SIGKILL",
        }).replace(/\n$/, "");
  if (!value) throw new Error(`secret "${name}" has no value`);
  return value;
}

export function executable(program: string, path = ""): string {
  const candidates = program.includes("/") ? [resolve(program)] : path.split(delimiter).map((dir) => join(dir || ".", program));
  const found = candidates.find((file) => {
    try {
      accessSync(file, constants.X_OK);
      return statSync(file).isFile();
    } catch {
      return false;
    }
  });
  if (!found) throw new Error(`cannot run ${program}: not found`);
  return found;
}

type LaunchOptions = { account: string; secrets: string[]; harness?: string; promptCacheTtl?: "5m" | "1h"; env?: Record<string, string> };

/** Claude Code's variables for the prompt cache lifetime, which a worker takes from its role alone (ADR 0108). */
const CACHE_VARIABLES = [
  "FORCE_PROMPT_CACHING_5M",
  "CLAUDE_CODE_PROMPT_CACHE_TTL",
  "CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL",
  "ENABLE_PROMPT_CACHING_1H",
] as const;

/** Variables of the model and its harness, which only the account may set. */
const AGENT_VARIABLES = /^(ANTHROPIC_|CLAUDE)/;

/** Outside a work installation, no worker or check of one inherits OpenAI's or Codex's variables (ADR 0118). */
const isOpenAiVariable = (config: UserConfig, name: string) => config.side !== "work" && /^(OPENAI_|CODEX_)/.test(name);

/** The gateway's credential, in the order in which it is chosen. */
const GATEWAY_TOKENS = ["ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY"] as const;

const userConfigPath = () =>
  join(resolve(process.env.CHURN_CONFIG_DIR || join(homedir(), ".config/churn")), "config.yaml");

const gatewaySecret = ({ secretEnv }: UserConfig["accounts"][string]) =>
  secretEnv[GATEWAY_TOKENS.find((variable) => Object.hasOwn(secretEnv, variable)) ?? ""];

/**
 * Why the account has no usable model gateway, as one line that holds no URL and no value. Runs no secret command.
 */
export function gatewayProblem(config: UserConfig, account: string): string | undefined {
  const { env, secretEnv } = config.accounts[account]!;
  const path = userConfigPath();
  const problem = (what: string) => `account "${account}" ${what} in ${path}`;
  const key = `accounts.${account}`;
  const address = env.ANTHROPIC_BASE_URL?.trim() ?? "";
  const url = URL.canParse(address) ? new URL(address) : undefined;
  if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password || /[?#\s]/.test(address)) {
    return problem(`has no model gateway: set ${key}.env.ANTHROPIC_BASE_URL to its http(s) address`);
  }
  if (Object.hasOwn(secretEnv, "ANTHROPIC_BASE_URL")) {
    return problem(`takes the gateway address from a secret: remove ${key}.secretEnv.ANTHROPIC_BASE_URL`);
  }
  const plain = GATEWAY_TOKENS.find((variable) => Object.hasOwn(env, variable));
  if (plain) return problem(`holds a plain credential: move ${key}.env.${plain} to ${key}.secretEnv`);
  for (const [setting, variables] of [["env", env], ["secretEnv", secretEnv]] as const) {
    const bypass = Object.keys(variables).find((name) => /^CLAUDE_CODE_(OAUTH_TOKEN$|USE_)/.test(name));
    if (bypass) return problem(`bypasses the model gateway: remove ${key}.${setting}.${bypass}`);
  }
  const secret = gatewaySecret(config.accounts[account]!);
  if (secret === undefined) {
    return problem(`has no gateway token: map ${key}.secretEnv.ANTHROPIC_AUTH_TOKEN to a secret`);
  }
  if (!Object.hasOwn(config.secrets, secret)) {
    return problem(`names a gateway token that is not declared: add secrets.${secret}`);
  }
  return undefined;
}

/** Whether `address` is the gateway's, however the two are written, for an account without a `gatewayProblem`. */
export function isGatewayAddress(config: UserConfig, account: string, address: unknown): boolean {
  const normal = (url: string) => new URL(url).href.replace(/\/+$/, "");
  return typeof address === "string" && !/\s/.test(address) && URL.canParse(address) &&
    normal(address) === normal(config.accounts[account]!.env.ANTHROPIC_BASE_URL!);
}

/** The gateway's token. The other variable is never tried, and the error keeps nothing of the cause. */
export function gatewayToken(config: UserConfig, account: string, limitMs = 60_000): string {
  const name = gatewaySecret(config.accounts[account]!)!;
  let token = "";
  try {
    token = secretValue(config, name, limitMs);
  } catch {
    // The cause may quote the command or what it printed.
  }
  if (!token.trim()) {
    throw new Error(`account "${account}" got no gateway token from secret "${name}": check secrets.${name} in ${userConfigPath()}`);
  }
  return token;
}

/** The driver's credentials, which on an installation with a side no worker inherits (ADR 0068). */
const DRIVER_VARIABLES = ["GH_TOKEN", "SSH_AUTH_SOCK", "PI_CODING_AGENT_DIR"];

const driverVariables = (config: UserConfig) => (config.side === undefined ? [] : DRIVER_VARIABLES);

/** Whether the account's `dropEnv` drops the variable: its name, or a prefix that ends in `*`. */
const dropsVariable = ({ dropEnv = [] }: UserConfig["accounts"][string], name: string) =>
  dropEnv.some((entry) => (entry.endsWith("*") ? name.startsWith(entry.slice(0, -1)) : name === entry));

/**
 * The environment of a check that a worker asks for: `inherited` without the agent's login, secrets, and mark,
 * without what the account's `dropEnv` names, and outside a work installation without OpenAI's and Codex's variables.
 */
export function checkEnvironment(config: UserConfig, options: LaunchOptions, inherited = process.env): NodeJS.ProcessEnv {
  const account = config.accounts[options.account]!;
  const removed = new Set([
    ...Object.keys(account.secretEnv),
    ...options.secrets,
    "CHURN_WORKER",
    ...driverVariables(config),
  ]);
  // With a side, the session is the factory's, whatever a secret is called.
  if (config.side !== undefined) removed.delete("HC_SESSION");
  return Object.fromEntries(
    Object.entries(inherited).filter(
      ([name]) =>
        !AGENT_VARIABLES.test(name) && !isOpenAiVariable(config, name) && !removed.has(name) && !dropsVariable(account, name),
    ),
  );
}

/**
 * The environment of an agent on the account's login (ADR 0022): a worker's, or with `driver` that of the owner's
 * driver session (ADR 0072), which keeps the driver's credentials, gets `driver.env`, and has no worker mark.
 * Throws when the account may not run in `dir` or a secret is missing.
 */
export function launchEnvironment(
  config: UserConfig,
  options: LaunchOptions,
  inherited = process.env,
  { dir = process.cwd(), secretLimitMs, driver = false }: { dir?: string; secretLimitMs?: number; driver?: boolean } = {},
): NodeJS.ProcessEnv {
  const problem = checkAccount(config, options.account, dir);
  if (problem) throw new Error(problem.message);
  const account = config.accounts[options.account]!;
  // On a work installation, Claude reaches a model only through the account's gateway.
  const gated = config.side === "work" && (options.harness ?? "claude-code") === "claude-code";
  if (gated) {
    const missing = gatewayProblem(config, options.account);
    if (missing) throw new Error(missing);
    const override = options.secrets.find((name) => AGENT_VARIABLES.test(name));
    if (override !== undefined) {
      throw new Error(`role secret "${override}" would override the model gateway of account "${options.account}": remove it from the role`);
    }
  }

  const withheld = driver ? [] : driverVariables(config);
  const env = Object.fromEntries(
    Object.entries(inherited).filter(
      ([name]) =>
        !AGENT_VARIABLES.test(name) &&
        (driver || !isOpenAiVariable(config, name)) &&
        !withheld.includes(name) &&
        !dropsVariable(account, name),
    ),
  );
  Object.assign(env, account.env, driver ? config.driver?.env : undefined);
  for (const [variable, name] of Object.entries(account.secretEnv)) {
    if (gated && (GATEWAY_TOKENS as readonly string[]).includes(variable)) continue;
    env[variable] = secretValue(config, name, secretLimitMs);
  }
  for (const name of options.secrets) env[name] = secretValue(config, name, secretLimitMs);
  if (config.side !== undefined) {
    // Neither an account nor a secret moves a session to another hc session.
    if (inherited.HC_SESSION === undefined) delete env.HC_SESSION;
    else env.HC_SESSION = inherited.HC_SESSION;
  }
  if (driver) delete env.CHURN_WORKER;
  else env.CHURN_WORKER = "1";
  if (gated) {
    env.ANTHROPIC_BASE_URL = account.env.ANTHROPIC_BASE_URL!.trim();
    env.ANTHROPIC_AUTH_TOKEN = gatewayToken(config, options.account, secretLimitMs);
  }
  // Last, so that no account value or secret overrides it. A caller that names no harness is left as it is.
  if (!driver && options.harness === "claude-code") {
    if (options.env?.CLAUDE_CODE_SUBAGENT_MODEL !== undefined) {
      env.CLAUDE_CODE_SUBAGENT_MODEL = options.env.CLAUDE_CODE_SUBAGENT_MODEL;
    }
    for (const name of CACHE_VARIABLES) delete env[name];
    if (options.promptCacheTtl === "5m") env.FORCE_PROMPT_CACHING_5M = "1";
    if (options.promptCacheTtl === "1h") {
      env.CLAUDE_CODE_PROMPT_CACHE_TTL = "1h";
      env.CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL = "1h";
    }
  }
  return env;
}

export function replaceProcess(argv: string[], env: NodeJS.ProcessEnv): never {
  const file = executable(argv[0]!, env.PATH);
  process.execve!(file, argv, env as NodeJS.ProcessEnv);
  throw new Error(`cannot run ${file}`);
}

/** `churn launch`: replaces this process with `argv`, or throws and starts nothing. */
export function launch(config: UserConfig, options: LaunchOptions, argv: string[]): never {
  replaceProcess(argv, launchEnvironment(config, options));
}
