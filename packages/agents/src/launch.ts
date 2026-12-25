import { execFileSync } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { delimiter, join, resolve } from "node:path";
import type { UserConfig } from "@sf/contracts";
import { checkAccount } from "@sf/definition";

function secretValue(config: UserConfig, name: string): string {
  const secret = Object.hasOwn(config.secrets, name) ? config.secrets[name]! : undefined;
  if (!secret) throw new Error(`secret "${name}" is not in the user config`);
  const value =
    "env" in secret
      ? process.env[secret.env]
      : execFileSync(secret.command[0]!, secret.command.slice(1), { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }).replace(/\n$/, "");
  if (!value) throw new Error(`secret "${name}" has no value`);
  return value;
}

function executable(program: string, path = ""): string {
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

type LaunchOptions = { account: string; secrets: string[] };

/** Variables of the model and its harness, which only the account may set. */
const AGENT_VARIABLES = /^(ANTHROPIC_|CLAUDE)/;

/** The environment of a check that a worker asks for: `inherited` without the agent's login, secrets, and mark. */
export function checkEnvironment(config: UserConfig, options: LaunchOptions, inherited = process.env): NodeJS.ProcessEnv {
  const removed = new Set([...Object.keys(config.accounts[options.account]!.secretEnv), ...options.secrets, "SF_WORKER"]);
  return Object.fromEntries(Object.entries(inherited).filter(([name]) => !AGENT_VARIABLES.test(name) && !removed.has(name)));
}

/**
 * The environment of an agent on the account's login (ADR 0022).
 * Throws when the account may not run in the current directory or a secret is missing.
 */
export function launchEnvironment(config: UserConfig, options: LaunchOptions, inherited = process.env): NodeJS.ProcessEnv {
  const problem = checkAccount(config, options.account, process.cwd());
  if (problem) throw new Error(problem.message);
  const account = config.accounts[options.account]!;

  const env = Object.fromEntries(Object.entries(inherited).filter(([name]) => !AGENT_VARIABLES.test(name)));
  Object.assign(env, account.env);
  for (const [variable, name] of Object.entries(account.secretEnv)) env[variable] = secretValue(config, name);
  for (const name of options.secrets) env[name] = secretValue(config, name);
  env.SF_WORKER = "1";
  return env;
}

export function replaceProcess(argv: string[], env: NodeJS.ProcessEnv): never {
  const file = executable(argv[0]!, env.PATH);
  process.execve!(file, argv, env as NodeJS.ProcessEnv);
  throw new Error(`cannot run ${file}`);
}

/** `sf launch`: replaces this process with `argv`, or throws and starts nothing. */
export function launch(config: UserConfig, options: LaunchOptions, argv: string[]): never {
  replaceProcess(argv, launchEnvironment(config, options));
}
