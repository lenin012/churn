// One run of pi in print mode, with nothing that the role does not declare.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  accessSync, closeSync, constants, lstatSync, mkdirSync, openSync, readFileSync, readlinkSync, statSync, symlinkSync,
} from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Role, UserConfig } from "@churn/contracts";
import { factoryAccount, loadUserConfig } from "@churn/definition";
import { sourceFor } from "./project-home.ts";
import type { StatePaths } from "@churn/journal";
import type { ForemanContext } from "./foreman.ts";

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
): string[] {
  const tools = ["add_task", "start_attempt", "block", ...(context.merge ? ["merge"] : [])];
  return [
    ...isolation(extension, tools),
    "--system-prompt", role.instructions,
    "--append-system-prompt", "",
    "--model", role.harness.model,
    ...(role.harness.effort ? ["--thinking", role.harness.effort] : []),
    "--agent-dir", agentDir,
    "--session-dir", sessionDir,
    "--session-id", context.slug,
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

/**
 * For intake on an admitted repository: its account can run pi, checked before anything is written. `pin` is that of
 * `sourceFor`.
 */
export async function assertPiSignIn(repo: string, pin?: string | null): Promise<void> {
  const config = await loadUserConfig(process.env.CHURN_CONFIG_DIR!);
  piSignIn(config, (await factoryAccount(sourceFor(config, repo, pin).source))!);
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

const oneLine = (text: string) => text.trim().replace(/\s*\n\s*/g, " ").slice(0, 300);

/** Runs pi once. Returns the last message of the model, or throws why the run does not count. */
export async function spawnPi(
  args: string[],
  { cwd, runs, env, limitMs, command = "pi" }: {
    cwd: string;
    runs: string;
    env: Record<string, string>;
    limitMs: number;
    command?: string;
  },
) {
  for (const dir of [runs, cwd]) mkdirSync(dir, { recursive: true, mode: 0o700 });
  const output = join(runs, `${new Date().toISOString().replace(/[:.]/g, "-")}.jsonl`);
  const file = openSync(output, "w", 0o600);
  const child = spawn(command, args, {
    cwd,
    env: {
      ...Object.fromEntries(["HOME", "USER", "TMPDIR", "LANG"].flatMap((name) => (process.env[name] ? [[name, process.env[name]]] : []))),
      // pi needs the Node that runs this.
      PATH: `${dirname(process.execPath)}${delimiter}${process.env.PATH}`,
      ...env,
    },
    stdio: ["ignore", file, "pipe"],
    timeout: limitMs,
    killSignal: "SIGKILL",
  });
  closeSync(file);
  let stderr = "";
  child.stderr!.setEncoding("utf8").on("data", (chunk) => (stderr += chunk));
  const [code, signal] = await once(child, "close");
  if (signal) throw new Error(`pi was ended by ${signal}; a run has ${limitMs / 60_000} minutes`);

  const last = readFileSync(output, "utf8")
    .split("\n")
    .filter((line) => line.startsWith("{"))
    .map((line) => JSON.parse(line))
    .findLast((record) => record.type === "message_end" && record.message.role === "assistant")?.message;
  // In JSON mode pi exits 0 on a model error, so the exit code alone says little.
  if (last?.errorMessage) throw new Error(oneLine(last.errorMessage));
  const complaints = stderr.split("\n").filter((line) => line.trim() && !line.startsWith("Warning:"));
  if (code !== 0 || !last) throw new Error(oneLine(complaints.join("\n")) || `pi exited ${code} with no answer`);
  return last;
}

/** Runs the model once. Returns the last line it said, or throws why the run does not count. */
export async function runPi(
  role: Role,
  context: ForemanContext,
  paths: StatePaths,
  prompt: string,
  { auth, command }: { auth?: string; command?: string } = {},
): Promise<string> {
  if (role.harness.type !== "pi") throw new Error(`the foreman's harness must be pi, not ${role.harness.type}`);
  const sessionDir = join(paths.order(context.slug), "foreman");
  const last = await spawnPi(piArgs(role, context, sessionDir, agentDir(paths.top, auth), prompt), {
    command,
    // Empty, and never the repository.
    cwd: join(paths.top, "pi-cwd"),
    runs: join(sessionDir, "runs"),
    env: { CHURN_FOREMAN: JSON.stringify(context) },
    limitMs: LIMIT_MS,
  });
  if (last.stopReason !== "stop") throw new Error(`the model stopped with reason ${last.stopReason}`);
  const said = last.content.flatMap((part: { type: string; text?: string }) => (part.type === "text" ? [part.text] : []));
  return said.join("").trim().split("\n").at(-1)!.slice(0, 300);
}
