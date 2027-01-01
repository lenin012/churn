// The `churn` tools of a Codex worker (ADR 0120): an MCP server on stdio. It runs outside the worker's sandbox, so only
// what is written here bounds it. Each call runs `churn check` or `churn rm`, which keep their own rules.
import { type ChildProcess, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { actionTools, codexCheckEnvFile, judge, type HookRules } from "@churn/agents";
import { filesTree } from "./checks.ts";
import { CheckProgress, RESPONSE_MS } from "./codex-check-progress.ts";
import { rmInWorktree } from "./rm.ts";

type Verdict = { output: string; isError: boolean; tree?: string };
type Pending = { verdict?: Verdict; dropped: boolean; attachments: Map<unknown, string | undefined>; observations: (string | undefined)[] };

/** Repeat calls share a running invocation, but completed results are retained only for the tree they checked. */
export class CheckVerdicts {
  private pending = new Map<string, Pending>();
  private observe: () => string | undefined;
  constructor(observe: () => string | undefined) { this.observe = observe; }
  private tree() { try { return this.observe(); } catch { return undefined; } }
  attach(key: string, id: unknown): { kind: "start" | "wait" | "result"; pending: Pending; verdict?: Verdict } {
    let pending = this.pending.get(key);
    let dropped = false;
    if (pending?.verdict) {
      const current = this.tree();
      const edited = pending.verdict.tree && pending.observations.some((observed) => observed !== undefined && observed !== pending!.verdict!.tree);
      this.pending.delete(key);
      if (!edited && pending.verdict.tree && current && pending.verdict.tree !== current) {
        pending = undefined;
        dropped = true;
      } else {
        return { kind: "result", pending, verdict: this.describe(pending, pending.verdict, current) };
      }
    }
    if (pending) {
      const observed = this.tree();
      pending.attachments.set(id, observed);
      pending.observations.push(observed);
      return { kind: "wait", pending };
    }
    pending = { dropped, attachments: new Map(), observations: [] };
    this.pending.set(key, pending);
    return { kind: "start", pending };
  }
  finish(key: string, pending: Pending, verdict: Verdict, ids: unknown[], owed: boolean): Map<unknown, Verdict> {
    const answers = new Map<unknown, Verdict>();
    for (const id of ids) answers.set(id, this.describe(pending, verdict, this.tree(), pending.attachments.get(id), pending.attachments.has(id)));
    if (this.pending.get(key) === pending) {
      if (owed && ids.length === 0) pending.verdict = verdict;
      else this.pending.delete(key);
    }
    return answers;
  }
  remove(key: string, pending: Pending) { if (this.pending.get(key) === pending) this.pending.delete(key); }
  private describe(pending: Pending, verdict: Verdict, current?: string, attached?: string, repeat = false): Verdict {
    const { tree } = verdict;
    let freshness = "Freshness unknown.";
    if (tree && current && (!repeat || attached !== undefined) && pending.observations.every((value) => value !== undefined)) {
      if (current === tree && (!repeat || attached === tree) && pending.observations.every((value) => value === tree)) freshness = "Verdict is current.";
      else {
        freshness = "This verdict is stale because the check ran on the files before the edit. Call `churn_check` again for a fresh run.";
      }
    }
    return { ...verdict, output: `${pending.dropped ? "The earlier verdict was dropped because the files changed.\n" : ""}${verdict.output}\nChecked tree: ${tree ?? "unknown or mixed"}. ${freshness}` };
  }
}

export function serve(options?: {
  read: (name: string) => any; launch: (args: string[]) => ChildProcess;
  observe: () => string | undefined; answer: (message: any) => void;
  now: () => number; setTimer: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimer: (timer: ReturnType<typeof setTimeout>) => void;
}) {

const [churn, runDir] = process.argv.slice(2) as [string, string];
const read = options?.read ?? ((name: string) => JSON.parse(readFileSync(join(runDir, name), "utf8")));
const rules: HookRules = read("codex-rules.json");
const { actions, isolatedRun } = rules;
if (isolatedRun && (!isolatedRun.id || !isolatedRun.worktree || isolatedRun.worktree !== rules.worktree)) {
  throw new Error("invalid isolated run identity or checkout");
}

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
const allowed = actionTools(isolatedRun
  ? { check: isolatedRun.checks ? actions.check : false, rm: actions.rm && rules.access === "write" }
  : actions);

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

const answer = options?.answer ?? ((message: object) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`));
// A client that has gone reads no more.
process.stdout.on("error", () => {});

type Invocation = {
  child?: ChildProcess;
  key?: string;
  chunks: Buffer[];
  owed: boolean;
  pending?: Pending;
  tree?: string;
  progress: CheckProgress;
  timers: Map<unknown, ReturnType<typeof setTimeout>>;
  description: string;
  cancelled?: boolean;
};
const running = new Map<unknown, Invocation>();
const verdicts = new CheckVerdicts(options?.observe ?? (() => filesTree(isolatedRun?.worktree ?? read("attempt.json").worktree, runDir)));
const now = options?.now ?? Date.now;
const setTimer = options?.setTimer ?? setTimeout;
const clearTimer = options?.clearTimer ?? clearTimeout;
let active: Invocation | undefined;
const result = (id: unknown, output: string, isError: boolean) =>
  answer({ id, result: { content: [{ type: "text", text: output }], isError } });
function deadline(invocation: Invocation, id: unknown, args: unknown) {
  running.set(id, invocation);
  invocation.timers.set(id, setTimer(() => {
    invocation.timers.delete(id);
    running.delete(id);
    invocation.owed = true;
    result(id, invocation.progress.render(now(), args), false);
  }, RESPONSE_MS));
}
function clearDeadlines(invocation: Invocation) {
  for (const timer of invocation.timers.values()) clearTimer(timer);
  invocation.timers.clear();
}

function call(id: unknown, params: { name?: unknown; arguments?: unknown }) {
  try {
    const worktree = isolatedRun?.worktree ?? read("attempt.json").worktree;
    const args = commandOf(params.name, params.arguments, worktree);
    // An isolated run has no attempt whose rules `churn rm` could keep.
    if (isolatedRun && params.name === "churn_rm") {
      const path = args[1]!;
      if (/[\r\n]/.test(path)) throw new Error("invalid file path");
      const problem = judge(rules, { tool_name: "apply_patch", cwd: worktree,
        tool_input: { command: `*** Begin Patch\n*** Delete File: ${path}\n*** End Patch` } });
      if (problem) throw new Error(problem);
      void rmInWorktree(path, worktree, async () => {}).then(
        () => result(id, `removed ${path}`, false),
        (error: Error) => result(id, error.message, true),
      );
      return;
    }
    const key = params.name === "churn_check" ? JSON.stringify(args) : undefined;
    if (key && active && (active.key !== key || active.cancelled)) {
      const retry = active.cancelled ? "the cancelled child exits" : "collecting the original verdict";
      result(id, `Check ${active.progress.name ?? active.description} is active. The requested check was neither queued nor started; retry after ${retry}.`, true);
      return;
    }
    const start = () => {
      if (options) return options.launch(args);
      const env = {
        ...process.env,
        CHURN_WORKER: "1",
        CHURN_ATTEMPT: runDir,
        CHURN_CHECK_ENV: readFileSync(codexCheckEnvFile(runDir), "utf8"),
      };
      return spawn(churn, args, { cwd: worktree, env, stdio: ["ignore", "pipe", "pipe", ...(key ? ["ipc" as const] : [])] });
    };
    const selected = key === undefined ? undefined : verdicts.attach(key, id);
    if (selected?.kind === "result") {
      result(id, selected.verdict!.output, selected.verdict!.isError);
      return;
    }
    if (selected?.kind === "wait") {
      deadline(active!, id, params.arguments);
      return;
    }
    const invocation: Invocation = { key, chunks: [], owed: false, pending: selected?.pending,
      progress: new CheckProgress(now()), timers: new Map(), description: JSON.stringify(params.arguments ?? {}) };
    const current = invocation;
    if (key) { active = current; deadline(current, id, params.arguments); }
    else running.set(id, current);
    let child: ChildProcess;
    try { child = start(); current.child = child; }
    catch (error) {
      clearDeadlines(current);
      running.delete(id);
      if (key && selected) verdicts.remove(key, selected.pending);
      if (active === current) active = undefined;
      throw error;
    }
    for (const stream of [child.stdout!, child.stderr!]) stream.on("data", (chunk: Buffer) => { current.chunks.push(chunk); });
    child.on("error", () => invocation.chunks.push(Buffer.from("churn could not be run")));
    child.on("message", (message: any) => {
      if (message?.type === "check-output" && message.name === current.progress.name && typeof message.data === "string") {
        current.progress.output(Buffer.from(message.data, "base64"));
        return;
      }
      if (message?.type === "checked-tree") {
        invocation.tree = typeof message.tree === "string" ? message.tree : undefined;
        return;
      }
      if (message?.type === "check-current" && typeof message.name === "string") invocation.progress.current(message.name);
      if (message?.type === "check-executing") invocation.progress.phase = "executing";
    });
    child.on("close", (code) => {
      const waiting = key ? [...invocation.timers.keys()] : [id].filter((request) => running.get(request) === invocation);
      clearDeadlines(invocation);
      if (active === invocation) active = undefined;
      const output = Buffer.concat(invocation.chunks).toString();
      const answers = key && invocation.pending
        ? verdicts.finish(key, invocation.pending, { output, isError: code !== 0, tree: invocation.tree }, waiting, invocation.owed)
        : undefined;
      for (const request of waiting) {
        const verdict = answers?.get(request);
        result(request, verdict?.output ?? output, verdict?.isError ?? code !== 0);
        running.delete(request);
      }
    });
  } catch (error) {
    result(id, (error as Error).message, true);
  }
}

function receive(line: string) {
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
      invocation.cancelled = true;
      if (invocation.key && invocation.pending) verdicts.remove(invocation.key, invocation.pending);
      invocation.child?.kill("SIGTERM");
      const requests = invocation.key ? [...invocation.timers.keys()] : [params?.requestId];
      for (const request of requests) {
        if (request !== params?.requestId) result(request, "Check cancelled.", true);
        running.delete(request);
      }
      clearDeadlines(invocation);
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
}
function disconnect() {
  const invocations = new Set(running.values());
  if (active) invocations.add(active);
  for (const invocation of invocations) invocation.child?.kill("SIGTERM");
  for (const invocation of invocations) {
    for (const timer of invocation.timers.values()) clearTimer(timer);
  }
}
if (!options) {
  const lines = createInterface({ input: process.stdin });
  lines.on("line", receive);
  lines.on("close", disconnect);
}
return { receive, disconnect };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) serve();
