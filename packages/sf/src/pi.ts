// One run of pi in print mode, with nothing that the role does not declare.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { closeSync, mkdirSync, openSync, readFileSync, symlinkSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Role } from "@sf/contracts";
import { statePaths } from "@sf/journal";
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

/** pi's own directory: the owner's sign-in, by a link that is never read here, and nothing else of theirs. */
export function agentDir(root: string): string {
  const dir = join(root, "pi-agent");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    symlinkSync(join(homedir(), ".pi/agent/auth.json"), join(dir, "auth.json"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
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
export async function runPi(role: Role, context: ForemanContext, prompt: string): Promise<string> {
  if (role.harness.type !== "pi") throw new Error(`the foreman's harness must be pi, not ${role.harness.type}`);
  const sessionDir = join(statePaths({ SF_STATE_DIR: context.state }).order(context.slug), "foreman");
  const last = await spawnPi(piArgs(role, context, sessionDir, agentDir(context.state), prompt), {
    // Empty, and never the repository.
    cwd: join(context.state, "pi-cwd"),
    runs: join(sessionDir, "runs"),
    env: { SF_FOREMAN: JSON.stringify(context) },
    limitMs: LIMIT_MS,
  });
  if (last.stopReason !== "stop") throw new Error(`the model stopped with reason ${last.stopReason}`);
  const said = last.content.flatMap((part: { type: string; text?: string }) => (part.type === "text" ? [part.text] : []));
  return said.join("").trim().split("\n").at(-1)!.slice(0, 300);
}
