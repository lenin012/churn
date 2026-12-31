// The `churn` tools of a Codex worker (ADR 0120): an MCP server on stdio. It runs outside the worker's sandbox, so only
// what is written here bounds it. Each call runs `churn check` or `churn rm`, which keep their own rules.
import { type ChildProcess, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { actionTools, codexCheckEnvFile, type HookRules } from "@churn/agents";

const [churn, runDir] = process.argv.slice(2) as [string, string];
const read = (name: string) => JSON.parse(readFileSync(join(runDir, name), "utf8"));
const { actions }: HookRules = read("codex-rules.json");

const text = { type: "string" };
const tools: Record<string, { description: string; inputSchema: object }> = {
  churn_check: {
    description: "Runs `churn check`, with a check's name and the files to name for it.",
    inputSchema: {
      type: "object",
      properties: { check: text, files: { type: "array", items: text } },
      additionalProperties: false,
    },
  },
  churn_rm: {
    description: "Deletes one file of the worktree, as `churn rm <path>` does.",
    inputSchema: { type: "object", properties: { path: text }, required: ["path"], additionalProperties: false },
  },
};
const allowed = actionTools(actions);

/** A name that cannot be taken for an option. */
const isName = (value: unknown): value is string => typeof value === "string" && value !== "" && !value.startsWith("-");

/** The arguments of `churn` for a call, or a throw that says why it is refused. */
function commandOf(name: unknown, given: unknown, worktree: string): string[] {
  if (typeof name !== "string" || !allowed.includes(name)) throw new Error("there is no such tool");
  const input = given ?? {};
  if (typeof input !== "object" || Array.isArray(input)) throw new Error("the arguments are not an object");
  const known = Object.keys((tools[name]!.inputSchema as { properties: object }).properties);
  const unknown = Object.keys(input).filter((key) => !known.includes(key));
  if (unknown.length) throw new Error(`${name} takes no ${unknown.join(", ")}`);
  const { check, files = [], path } = input as Record<string, unknown>;

  if (name === "churn_rm") {
    if (typeof path !== "string" || path === "") throw new Error("`path` must name a file");
    return ["rm", resolve(worktree, path)];
  }
  if (check !== undefined && !isName(check)) throw new Error("`check` must be the name of a check");
  if (!Array.isArray(files) || !files.every(isName)) throw new Error("`files` must be a list of files");
  if (files.length && check === undefined) throw new Error("`files` needs `check`");
  if (check !== undefined && actions.check !== "any" && !(actions.check || []).includes(check)) {
    throw new Error(`this role may not name the check ${check}`);
  }
  return ["check", ...(check === undefined ? [] : [check]), ...files];
}

const answer = (message: object) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
// A client that has gone reads no more.
process.stdout.on("error", () => {});

const running = new Map<unknown, ChildProcess>();

function call(id: unknown, params: { name?: unknown; arguments?: unknown }) {
  const result = (output: string, isError: boolean) =>
    answer({ id, result: { content: [{ type: "text", text: output }], isError } });
  try {
    const { worktree } = read("attempt.json");
    const args = commandOf(params.name, params.arguments, worktree);
    const env = {
      ...process.env,
      CHURN_WORKER: "1",
      CHURN_ATTEMPT: runDir,
      CHURN_CHECK_ENV: readFileSync(codexCheckEnvFile(runDir), "utf8"),
    };
    const child = spawn(churn, args, { cwd: worktree, env, stdio: ["ignore", "pipe", "pipe"] });
    running.set(id, child);
    const chunks: Buffer[] = [];
    for (const stream of [child.stdout!, child.stderr!]) stream.on("data", (chunk) => chunks.push(chunk));
    child.on("error", () => chunks.push(Buffer.from("churn could not be run")));
    child.on("close", (code) => {
      // A cancelled call gets no answer.
      if (running.delete(id)) result(Buffer.concat(chunks).toString(), code !== 0);
    });
  } catch (error) {
    result((error as Error).message, true);
  }
}

const lines = createInterface({ input: process.stdin });
lines.on("line", (line) => {
  let message: any;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  const { id, method, params } = message ?? {};
  if (method === "notifications/cancelled") {
    running.get(params?.requestId)?.kill("SIGTERM");
    running.delete(params?.requestId);
  }
  // Notifications get no answer.
  if (id === undefined || typeof method !== "string") return;
  if (method === "initialize") {
    const info = { protocolVersion: params?.protocolVersion, capabilities: { tools: {} } };
    answer({ id, result: { ...info, serverInfo: { name: "churn", version: "1" } } });
  } else if (method === "ping") {
    answer({ id, result: {} });
  } else if (method === "tools/list") {
    answer({ id, result: { tools: allowed.map((name) => ({ name, ...tools[name] })) } });
  } else if (method === "tools/call") {
    call(id, params ?? {});
  } else {
    // Codex asks for `server/discover` first.
    answer({ id, error: { code: -32601, message: "Method not found" } });
  }
});
lines.on("close", () => {
  for (const child of running.values()) child.kill("SIGTERM");
  running.clear();
});
