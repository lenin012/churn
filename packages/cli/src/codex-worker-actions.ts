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
    description: "Runs `churn check`, with a check's name and files. If still running, repeat the same call for its verdict.",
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

type Invocation = {
  child: ChildProcess;
  waiting: Set<unknown>;
  ids: Set<unknown>;
  chunks: Buffer[];
  owed: boolean;
  result?: { output: string; isError: boolean };
};
const running = new Map<unknown, Invocation>();
const checks = new Map<string, Invocation>();
const result = (id: unknown, output: string, isError: boolean) =>
  answer({ id, result: { content: [{ type: "text", text: output }], isError } });

function call(id: unknown, params: { name?: unknown; arguments?: unknown }) {
  try {
    const { worktree } = read("attempt.json");
    const args = commandOf(params.name, params.arguments, worktree);
    const key = params.name === "churn_check" ? JSON.stringify(args) : undefined;
    const existing = key === undefined ? undefined : checks.get(key);
    if (existing) {
      if (existing.result) {
        result(id, existing.result.output, existing.result.isError);
        checks.delete(key!);
      } else {
        existing.waiting.add(id);
        existing.ids.add(id);
        running.set(id, existing);
      }
      return;
    }
    const env = {
      ...process.env,
      CHURN_WORKER: "1",
      CHURN_ATTEMPT: runDir,
      CHURN_CHECK_ENV: readFileSync(codexCheckEnvFile(runDir), "utf8"),
    };
    const child = spawn(churn, args, { cwd: worktree, env, stdio: ["ignore", "pipe", "pipe", ...(key ? ["ipc" as const] : [])] });
    const invocation: Invocation = { child, waiting: new Set([id]), ids: new Set([id]), chunks: [], owed: false };
    running.set(id, invocation);
    for (const stream of [child.stdout!, child.stderr!]) stream.on("data", (chunk) => invocation.chunks.push(chunk));
    child.on("error", () => invocation.chunks.push(Buffer.from("churn could not be run")));
    child.on("message", (message: any) => {
      if (message?.type !== "check-in" || typeof message.name !== "string" || typeof message.elapsedMs !== "number") return;
      const next = invocation.waiting.values().next();
      if (next.done) return;
      invocation.waiting.delete(next.value);
      invocation.owed = true;
      if (key && !checks.has(key)) checks.set(key, invocation);
      result(next.value, `Check ${message.name} is still running after ${Math.round(message.elapsedMs / 1000)} seconds. Repeat churn_check with the same arguments ${JSON.stringify(params.arguments ?? {})} for the verdict.`, false);
    });
    child.on("close", (code) => {
      const output = Buffer.concat(invocation.chunks).toString();
      for (const waiting of invocation.waiting) result(waiting, output, code !== 0);
      for (const request of invocation.ids) running.delete(request);
      if (key && checks.get(key) === invocation) {
        if (invocation.owed && invocation.waiting.size === 0) invocation.result = { output, isError: code !== 0 };
        else checks.delete(key);
      }
    });
  } catch (error) {
    result(id, (error as Error).message, true);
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
    const invocation = running.get(params?.requestId);
    if (invocation) {
      for (const [key, check] of checks) if (check === invocation) checks.delete(key);
      invocation.child.kill("SIGTERM");
      for (const request of invocation.waiting) {
        if (request !== params?.requestId) result(request, "Check cancelled.", true);
      }
      for (const request of invocation.ids) running.delete(request);
      invocation.waiting.clear();
      invocation.owed = false;
    }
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
  for (const invocation of running.values()) invocation.child.kill("SIGTERM");
  running.clear();
});
