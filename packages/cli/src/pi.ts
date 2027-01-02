// One run of pi in print mode, with nothing that the role does not declare.
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  accessSync, closeSync, constants, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readlinkSync,
  rmSync, statSync, symlinkSync,
} from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gatewayProblem, gatewayToken, isGatewayAddress } from "@churn/agents";
import type { FactoryDefinition, Role, TokenCounts, UserConfig } from "@churn/contracts";
import { factoryAccount, loadUserConfig } from "@churn/definition";
import type { Usage } from "./db.ts";
import { sourceFor } from "./project-home.ts";
import type { StatePaths } from "@churn/journal";
import type { ForemanContext } from "./foreman.ts";
import { loadFactory } from "./start.ts";

const LIMIT_MS = 3 * 60_000;

const extension = fileURLToPath(new URL("./foreman.ts", import.meta.url));

/** The flags that leave pi with one extension, the named tools, and nothing it would find by itself. */
export function isolation(extension: string, tools: string[]): string[] {
  return [
    "--mode", "json", "-p",
    "--no-extensions", "-e", extension,
    "--no-builtin-tools", "--tools", tools.join(","),
    "--no-mcp", "--no-skills", "--no-prompt-templates", "--no-themes", "--no-context-files", "--no-approve",
    "--offline",
  ];
}

export function piArgs(
  role: Role,
  context: ForemanContext,
  sessionDir: string,
  agentDir: string,
  prompt: string,
  sessionId = randomUUID(),
): string[] {
  const tools = ["add_task", "start_attempt", "block", ...(context.merge ? ["merge"] : []), "feedback"];
  return [
    ...isolation(extension, tools),
    "--system-prompt", role.instructions,
    "--append-system-prompt", "",
    "--model", role.harness.model,
    ...(role.harness.effort ? ["--thinking", role.harness.effort] : []),
    "--agent-dir", agentDir,
    "--session-dir", sessionDir,
    "--session-id", sessionId,
    prompt,
  ];
}

/**
 * The sign-in file of the account, on an installation with a side (ADR 0068). It is never opened here. Nothing without a
 * side: pi then has the sign-in of the home directory.
 */
export function piSignIn(config: UserConfig, account: string): string | undefined {
  if (config.side === undefined) return undefined;
  const signIn = (dir: string) => `run \`PI_CODING_AGENT_DIR=${dir} pi\`, then \`/login\``;
  const dir = config.accounts[account]?.piSignInDir;
  if (dir === undefined) {
    throw new Error(
      `account "${account}" has no pi sign-in: set piSignInDir for it in config.yaml to a directory, and ${signIn("<dir>")}`,
    );
  }
  const auth = join(dir, "auth.json");
  try {
    const stats = statSync(auth);
    if (stats.isFile() && stats.size > 0) {
      accessSync(auth, constants.R_OK);
      return auth;
    }
  } catch {
    // Said below.
  }
  throw new Error(`account "${account}" has no usable pi sign-in in its piSignInDir: ${signIn(dir)}`);
}

/** Keys of pi's settings that could change where a request goes or what it carries, unless the value is a boolean. */
const ROUTE_KEY = /url|key|secret|header|auth|proxy|endpoint|command/i;

/** pi sends the bare name as it is written, so that is no reference. */
const TOKEN_REFERENCE = /^\$(ANTHROPIC_AUTH_TOKEN|\{ANTHROPIC_AUTH_TOKEN\})$/;

const isObject = (value: unknown): value is Record<string, any> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The path of the first setting in `value` that `refused` picks, made of its keys alone. */
function findSetting(
  value: unknown,
  path: string,
  refused: (key: string, value: unknown, path: string) => boolean,
): string | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  for (const [key, inner] of Object.entries(value)) {
    const at = path ? `${path}.${key}` : key;
    const found = !Array.isArray(value) && refused(key, inner, at) ? at : findSetting(inner, at, refused);
    if (found !== undefined) return found;
  }
  return undefined;
}

const overrides = (key: string, value: unknown) => ROUTE_KEY.test(key) && typeof value !== "boolean";

/**
 * Throws unless pi, for this account on a work installation, can reach the models of these roles only through the
 * account's gateway. Reads local files, never `auth.json`, and quotes no value of theirs. `models` is by role name.
 */
export function assertPiRoute(config: UserConfig, account: string, models: Record<string, string>, remedy?: string): void {
  const problem = gatewayProblem(config, account);
  if (problem) throw new Error(problem);
  const dir = config.accounts[account]!.piSignInDir;
  if (dir === undefined) {
    throw new Error(
      `account "${account}" has no pi configuration: set piSignInDir for it in config.yaml to a directory that holds models.json`,
    );
  }
  const refuse = (file: string, what: string): never => {
    throw new Error(`account "${account}": ${join(dir, file)} ${what}`);
  };
  const parsed = (file: string): any => {
    let text = "";
    try {
      text = readFileSync(join(dir, file), "utf8");
    } catch {
      refuse(file, "cannot be read");
    }
    try {
      return JSON.parse(text);
    } catch {
      // The parse error quotes the file.
      return refuse(file, "is not valid JSON");
    }
  };

  const file = parsed("models.json");
  const providers = isObject(file) && isObject(file.providers) ? file.providers : {};
  const anthropic = providers.anthropic;
  if (!isObject(anthropic)) refuse("models.json", "has no providers.anthropic object");
  // Another provider may offer the same model, listed here or built into pi.
  const other = Object.keys(providers).find((name) => name !== "anthropic");
  if (other !== undefined) refuse("models.json", `may name only the provider anthropic: remove providers.${other}`);
  const isAddress = (value: unknown) => isGatewayAddress(config, account, value);
  if (!isAddress(anthropic.baseUrl)) {
    refuse(
      "models.json",
      `must set providers.anthropic.baseUrl to the address in accounts.${account}.env.ANTHROPIC_BASE_URL`,
    );
  }
  const setting = findSetting(anthropic, "providers.anthropic", (key, value, path) => {
    if (key === "api") return value !== "anthropic-messages";
    if (key === "baseUrl" && isAddress(value)) return false;
    if (path === "providers.anthropic.apiKey" && typeof value === "string" && TOKEN_REFERENCE.test(value)) return false;
    return overrides(key, value);
  });
  if (setting !== undefined) refuse("models.json", `overrides the gateway's route or credential: remove ${setting}`);
  // With neither, pi sends the token as a bearer credential by itself. With one of them it does not.
  if ((anthropic.apiKey !== undefined) !== (anthropic.authHeader === true)) {
    refuse(
      "models.json",
      "must set both providers.anthropic.apiKey to $ANTHROPIC_AUTH_TOKEN and providers.anthropic.authHeader to true, or neither",
    );
  }

  if (existsSync(join(dir, "settings.json"))) {
    const found = findSetting(parsed("settings.json"), "", overrides);
    if (found !== undefined) refuse("settings.json", `overrides the gateway's route or credential: remove ${found}`);
  }

  for (const [role, model] of Object.entries(models)) {
    if (!/^anthropic\/./.test(model)) {
      throw new Error(
        `role "${role}" runs model "${model}", which does not go through the gateway of account "${account}": ` +
          (remedy ?? "set an anthropic/<model> in that role's worker.md"),
      );
    }
  }
}

const userConfigPath = () =>
  join(resolve(process.env.CHURN_CONFIG_DIR || join(homedir(), ".config/churn")), "config.yaml");

/** The model of each pi role, as the account names them. */
export function workPiModels(config: UserConfig, account: string): Record<"curator" | "foreman" | "lead", string> {
  const models = config.accounts[account]?.piModels;
  if (!models) {
    throw new Error(
      `account "${account}" names no pi models: set accounts.${account}.piModels.default to an anthropic/<model> in ${userConfigPath()}`,
    );
  }
  const { default: fallback, curator = fallback, foreman = fallback, lead = fallback } = models;
  return { curator, foreman, lead };
}

/** Why this account cannot run the pi roles of a work installation. Runs no secret command. */
export function workProblem(config: UserConfig, account: string): string | undefined {
  try {
    const problem = gatewayProblem(config, account);
    if (problem) return problem;
    const remedy = `set accounts.${account}.piModels to anthropic/<model> IDs in ${userConfigPath()}`;
    assertPiRoute(config, account, workPiModels(config, account), remedy);
  } catch (error) {
    return (error as Error).message;
  }
  return undefined;
}

/** On a work installation, a line for each account that cannot run its work. Runs no secret command and no tool. */
export function gatewayWarnings(config: UserConfig): string[] {
  if (config.side !== "work") return [];
  return Object.keys(config.accounts).flatMap((account) => workProblem(config, account) ?? []);
}

/** For intake: pi can run for the factory's account, checked before anything is written. */
export function assertPi(config: UserConfig, definition: FactoryDefinition): void {
  if (config.side !== "work") {
    piSignIn(config, definition.account);
    return;
  }
  const { roles, foreman, account } = definition;
  const models = [roles[foreman], roles.curator, roles.lead].flatMap((role) => (role ? [[role.name, role.harness.model]] : []));
  assertPiRoute(config, account, Object.fromEntries(models));
}

/**
 * For intake on an admitted repository: its account can run pi, checked before anything is written. `pin` is that of
 * `sourceFor`.
 */
export async function assertPiSignIn(repo: string, pin?: string | null): Promise<void> {
  const config = await loadUserConfig(process.env.CHURN_CONFIG_DIR!);
  if (config.side !== "work") {
    piSignIn(config, (await factoryAccount(sourceFor(config, repo, pin).source))!);
    return;
  }
  assertPi(config, (await loadFactory(repo, pin)).definition);
}

/** What one run of pi reaches its model with: a sign-in file, or on a work installation the gateway's. */
export interface PiAccess {
  auth?: string;
  gateway?: { models: string; settings?: string; token: string };
}

export function piAccess(config: UserConfig, account: string, role: Role): PiAccess {
  if (config.side !== "work") return { auth: piSignIn(config, account) };
  assertPiRoute(config, account, { [role.name]: role.harness.model });
  const dir = config.accounts[account]!.piSignInDir!;
  const settings = join(dir, "settings.json");
  return {
    gateway: {
      models: join(dir, "models.json"),
      ...(existsSync(settings) && { settings }),
      token: gatewayToken(config, account),
    },
  };
}

/**
 * pi's own directory: one sign-in, by a link that is never read here, and nothing else of anyone's. Each `auth` has its
 * own, so that two accounts cannot share or race for one link. Without it, the sign-in of the home directory.
 */
export function agentDir(root: string, auth?: string): string {
  const dir = auth === undefined
    ? join(root, "pi-agent")
    : join(root, "pi-agents", createHash("sha256").update(auth).digest("hex").slice(0, 16));
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const link = join(dir, "auth.json");
  const target = auth ?? join(homedir(), ".pi/agent/auth.json");
  try {
    symlinkSync(target, link);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    // Never removed here: it may be a credential.
    if (auth !== undefined && !(lstatSync(link).isSymbolicLink() && readlinkSync(link) === target)) {
      throw new Error(`${link} is not the link to the account's sign-in: move it away`);
    }
  }
  return dir;
}

/**
 * Calls `use` with pi's directory for one run. With a gateway it is new, holds only links to the account's model files
 * and no sign-in, and is removed afterwards.
 */
export async function withAgentDir<T>(top: string, { auth, gateway }: PiAccess, use: (dir: string) => Promise<T>): Promise<T> {
  if (!gateway) return use(agentDir(top, auth));
  const parent = join(top, "pi-agents");
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  // mkdtemp makes it with mode 0700.
  const dir = mkdtempSync(join(parent, "gateway-"));
  try {
    symlinkSync(gateway.models, join(dir, "models.json"));
    if (gateway.settings) symlinkSync(gateway.settings, join(dir, "settings.json"));
    return await use(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const oneLine = (text: string) => text.trim().replace(/\s*\n\s*/g, " ").slice(0, 300);

/** What every run of pi inherits of this process, and nothing else. */
export function piEnvironment(): Record<string, string> {
  return {
    ...Object.fromEntries(["HOME", "USER", "TMPDIR", "LANG"].flatMap((name) => (process.env[name] ? [[name, process.env[name]]] : []))),
    // pi needs the Node that runs this.
    PATH: `${dirname(process.execPath)}${delimiter}${process.env.PATH}`,
  };
}

/** What a paid run reserves before it starts and settles afterwards (ADR 0080). */
export interface Spend {
  /** Throws when nothing is to be launched. */
  begin(): Promise<void>;
  /** Undefined when what the run used is not known. */
  settle(usage: TokenCounts | undefined): void;
}

/** The sum over the model's messages, or nothing when one of them does not say what it used. */
function usedBy(messages: { usage?: Record<string, unknown> }[]): TokenCounts | undefined {
  const sum = { input: 0, cacheRead: 0, cacheCreation: 0, output: 0 };
  for (const { usage } of messages) {
    const { input, cacheRead, cacheWrite: cacheCreation, output } = usage ?? {};
    const counts = { input, cacheRead, cacheCreation, output };
    for (const [key, count] of Object.entries(counts)) {
      if (typeof count !== "number") return;
      sum[key as keyof TokenCounts] += count;
    }
  }
  return messages.length ? sum : undefined;
}

/** What one run of pi used, as far as its output says. */
export type PiUse = Omit<Usage, "refusedCalls"> & { startedAt: string; endedAt: string };

/** The model's messages among these lines of pi's output. */
const answersIn = (lines: string[]): any[] =>
  lines
    .filter((line) => line.startsWith("{"))
    .map((line) => JSON.parse(line))
    .filter((record) => record.type === "message_end" && record.message.role === "assistant")
    .map((record) => record.message);

function useOf(messages: any[]): Omit<Usage, "refusedCalls"> {
  const real = messages.filter(({ stopReason }) => stopReason !== "error" && stopReason !== "aborted");
  const [model, ...others] = new Set(
    real.map(({ provider, model, responseModel }) => {
      const name = responseModel ?? model;
      return typeof name === "string" && name.startsWith(`${provider}/`) ? name.slice(provider.length + 1) : name;
    }),
  );
  const tokens = usedBy(messages);
  let cacheLifetimes: Usage["cacheLifetimes"];
  // `cacheWrite1h` is the 1-hour part of `cacheWrite`; a message without it has no split.
  for (const { usage } of tokens ? messages : []) {
    const oneHour = usage.cacheWrite1h;
    if (!Number.isFinite(oneHour) || oneHour > usage.cacheWrite) continue;
    cacheLifetimes ??= { fiveMinutes: 0, oneHour: 0 };
    cacheLifetimes.fiveMinutes += usage.cacheWrite - oneHour;
    cacheLifetimes.oneHour += oneHour;
  }
  return {
    ...(tokens && { tokens }),
    ...(typeof model === "string" && !others.length && { model }),
    ...(messages.length > 0 && { modelCalls: real.length }),
    ...(cacheLifetimes && { cacheLifetimes }),
  };
}

/** Never throws: what cannot be read is unknown, and what cannot be recorded changes nothing of the run. */
function keepUse(record: (use: PiUse) => void, startedAt: string, output: string) {
  const endedAt = new Date().toISOString();
  let use: Omit<Usage, "refusedCalls"> = {};
  try {
    // The piece after the last newline is empty, or a line that pi did not finish.
    use = useOf(answersIn(readFileSync(output, "utf8").split("\n").slice(0, -1)));
  } catch {
    // Unknown.
  }
  try {
    record({ ...use, startedAt, endedAt });
  } catch (error) {
    console.error(`the run's usage was not recorded: ${(error as Error).message}`);
  }
}

/** Runs pi once. Returns the last message of the model, or throws why the run does not count. */
export async function spawnPi(
  args: string[],
  { cwd, runs, env, limitMs, command = "pi", spend, record, launch = spawn, invocationId }: {
    cwd: string;
    runs: string;
    env: Record<string, string>;
    limitMs: number;
    command?: string;
    launch?: typeof spawn;
    invocationId?: string;
    spend?: Spend;
    /** Told once what a run that started used, however it ended. */
    record?: (use: PiUse) => void;
  },
) {
  for (const dir of [runs, cwd]) mkdirSync(dir, { recursive: true, mode: 0o700 });
  const output = join(runs, `${new Date().toISOString().replace(/[:.]/g, "-")}${invocationId ? `-${invocationId}` : ""}.jsonl`);
  await spend?.begin();
  const file = openSync(output, "w", 0o600);
  const startedAt = new Date().toISOString();
  const child = launch(command, args, {
    cwd,
    env: { ...piEnvironment(), ...env },
    stdio: ["ignore", file, "pipe"],
  });
  closeSync(file);
  let stderr = "";
  child.stderr!.setEncoding("utf8").on("data", (chunk) => (stderr += chunk));
  // Not the `timeout` of `spawn`, which keeps its timer, and so this process, when the command cannot be started.
  const limit = setTimeout(() => child.kill("SIGKILL"), limitMs);
  // Rejects when the command cannot be started, which is no run.
  const [code, signal] = await once(child, "close").finally(() => clearTimeout(limit));
  if (record) keepUse(record, startedAt, output);
  if (signal) throw new Error(`pi was ended by ${signal}; a run has ${limitMs / 60_000} minutes`);

  const answers = answersIn(readFileSync(output, "utf8").split("\n"));
  const last = answers.at(-1);
  // In JSON mode pi exits 0 on a model error, so the exit code alone says little.
  if (last?.errorMessage) throw new Error(oneLine(last.errorMessage));
  const complaints = stderr.split("\n").filter((line) => line.trim() && !line.startsWith("Warning:"));
  if (code !== 0 || !last) throw new Error(oneLine(complaints.join("\n")) || `pi exited ${code} with no answer`);
  // A run that was cut off or failed may have used more than its messages say, so it has returned above and stays held.
  spend?.settle(usedBy(answers));
  return last;
}

/** Runs the model once. Returns the last line it said, or throws why the run does not count. */
export async function runPi(
  role: Role,
  context: ForemanContext,
  paths: StatePaths,
  prompt: string,
  { command, spend, record, launch, ...access }: PiAccess & { command?: string; spend?: Spend; record?: (use: PiUse) => void; launch?: typeof spawn } = {},
): Promise<string> {
  if (role.harness.type !== "pi") throw new Error(`the foreman's harness must be pi, not ${role.harness.type}`);
  const foremanDir = join(paths.order(context.slug), "foreman");
  const invocationId = randomUUID();
  const sessionDir = join(foremanDir, "sessions", invocationId);
  mkdirSync(sessionDir, { recursive: true, mode: 0o700 });
  const last = await withAgentDir(paths.top, access, (dir) =>
    spawnPi(piArgs(role, context, sessionDir, dir, prompt, invocationId), {
      command,
      launch,
      invocationId,
      spend,
      record,
      // Empty, and never the repository.
      cwd: join(paths.top, "pi-cwd"),
      runs: join(foremanDir, "runs"),
      env: {
        CHURN_FOREMAN: JSON.stringify(context),
        ...(access.gateway && { ANTHROPIC_AUTH_TOKEN: access.gateway.token }),
      },
      limitMs: LIMIT_MS,
    }),
  );
  if (last.stopReason !== "stop") throw new Error(`the model stopped with reason ${last.stopReason}`);
  const said = last.content.flatMap((part: { type: string; text?: string }) => (part.type === "text" ? [part.text] : []));
  return said.join("").trim().split("\n").at(-1)!.slice(0, 300);
}
