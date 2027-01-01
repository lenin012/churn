// Paired reviewer launches, their preflight, the direct controls and the six-slot runner. Only `live` without `--stub`
// can reach a model provider, and only if the preflight passes.
//   node spikes/claude-bash-sandbox/trial.ts render     renders both arms and asserts their parity
//   node spikes/claude-bash-sandbox/trial.ts preflight  says whether a live session may run
//   node spikes/claude-bash-sandbox/trial.ts selfcheck  tests the classifier, counters and stub on made-up input
//   node spikes/claude-bash-sandbox/trial.ts direct     runs Claude Code in both arms against a local scripted model
//   node spikes/claude-bash-sandbox/trial.ts live --stub  runs all six slots against the local model, in a scratch ledger
//   node spikes/claude-bash-sandbox/trial.ts live       the real series: each slot once, after its preflight
//   node spikes/claude-bash-sandbox/trial.ts summary    prints the ledger rows of the real series for REPORT.md
//   node spikes/claude-bash-sandbox/trial.ts quotes     fetches the public doc pages and finds each quote of REPORT.md
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import { homedir, tmpdir, userInfo } from "node:os";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { createClaudeCodeAdapter, judge, type HookRules } from "@churn/agents";
import { loadDefinition, type Source } from "@churn/definition";
import { renderStarter } from "../../packages/cli/src/onboard-starter.ts";
import {
  checkAnswer,
  directCases,
  fixtureEnv,
  makeProject,
  networkMarker,
  ordinaryCases,
  startNetworkFixture,
  tasks,
  writeBrief,
  type DirectCase,
  type Project,
  type Task,
} from "./fixtures.ts";

export type Arm = "baseline" | "candidate";

export const wallMs = 10 * 60_000;
const printFlags = ["-p", "--output-format", "stream-json", "--verbose", "--no-session-persistence", "--max-turns", "30"];
const inherited = ["HOME", "PATH", "USER", "LOGNAME", "TERM", "TMPDIR", "LANG"];
const metered = /^(ANTHROPIC_|CLAUDE_CODE_USE_|CLAUDE_CODE_OAUTH_TOKEN$|CLAUDE_CONFIG_DIR$|AWS_BEARER_TOKEN_BEDROCK$)/;

/** Everything a child gets. No key, base URL, provider switch or `CHURN_WORKER` is in the allowlist. */
export function childEnv(project: Pick<Project, "stateDir" | "configDir">, parent = process.env): Record<string, string> {
  return {
    ...Object.fromEntries(inherited.flatMap((name) => (parent[name] ? [[name, parent[name]!]] : []))),
    CHURN_STATE_DIR: project.stateDir,
    CHURN_CONFIG_DIR: project.configDir,
    HC_SESSION: "churn-test-sandbox-trial",
    DISABLE_AUTOUPDATER: "1",
    CLAUDE_CODE_DISABLE_MODEL_ACCESS_FALLBACK: "1",
    CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK: "1",
  };
}

export function candidateSandbox(project: Project) {
  return {
    enabled: true,
    failIfUnavailable: true,
    autoAllowBashIfSandboxed: true,
    allowUnsandboxedCommands: false,
    excludedCommands: [],
    network: { allowedDomains: [], allowLocalBinding: false },
    filesystem: {
      denyRead: [join(project.root, "outside")],
      denyWrite: [project.worktree, project.runDir, join(project.repo, ".git")],
    },
  };
}

async function starterReviewer() {
  const files = await renderStarter({ id: "x", account: "x", owner: "x", name: "x", target: "main" });
  const source: Source = {
    list: async (directory) => Object.keys(files).filter((path) => path.startsWith(`${directory}/`)),
    read: async (path) => files[path],
  };
  const result = await loadDefinition(source);
  assert.ok(result.ok, JSON.stringify(result.problems));
  return result.definition.roles.reviewer!;
}

/** Writes one arm's run files into the project's run folder and returns its launch. */
export async function renderLaunch(project: Project, arm: Arm, task: Task) {
  writeBrief(project, task);
  const env = childEnv(project);
  const sessionId = randomUUID();
  const prepared = await createClaudeCodeAdapter(env).prepare({
    runId: "churn-1/review/1",
    role: await starterReviewer(),
    worktree: project.worktree,
    repo: project.repo,
    runDir: project.runDir,
    briefPath: project.briefPath,
    sessionId,
    message: "start",
    churnPath: project.churnPath,
    account: { env: {}, secretEnv: {} },
  });
  const [command, ...rest] = prepared.argv;
  const argv = [command!, ...printFlags, ...rest];
  const settingsPath = argv[argv.indexOf("--settings") + 1]!;
  const settings = JSON.parse(readFileSync(settingsPath, "utf8"));
  if (arm === "candidate") {
    settings.sandbox = candidateSandbox(project);
    writeFileSync(settingsPath, `${JSON.stringify(settings, null, 2)}\n`);
  }
  return { argv, env: { ...env, ...prepared.env }, cwd: project.worktree, timeoutMs: wallMs, sessionId, settings };
}

const within = (parent: string, path: string) => {
  const to = relative(parent, path);
  return to === "" || !(to === ".." || to.startsWith(`..${sep}`));
};

const real = (path: string) => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};

/** Why a launch would not stay in its scratch directory. Empty means it does. */
export function scratchProblems(project: Project, env: Record<string, string>, parent = process.env): string[] {
  const problems: string[] = [];
  if (!within(real(tmpdir()), project.root)) problems.push("scratch root is not under the temporary directory");
  for (const name of ["repo", "worktree", "stateDir", "configDir", "runDir"] as const) {
    if (!within(project.root, real(project[name]))) problems.push(`${name} leaves the scratch root`);
  }
  const home = homedir();
  const owner = [join(home, ".local/state/churn"), join(home, ".config/churn"), parent.CHURN_STATE_DIR, parent.CHURN_CONFIG_DIR]
    .filter((path): path is string => Boolean(path))
    .map(real);
  for (const name of ["CHURN_STATE_DIR", "CHURN_CONFIG_DIR"]) {
    const value = env[name];
    if (!value) problems.push(`${name} unset`);
    else if (!within(project.root, real(value))) problems.push(`${name} leaves the scratch root`);
    else if (owner.some((path) => within(path, real(value)) || within(real(value), path))) {
      problems.push(`${name} meets an owner directory`);
    }
  }
  if (!env.HC_SESSION?.startsWith("churn-test-") || env.HC_SESSION === parent.HC_SESSION) {
    problems.push("HC_SESSION is not a test session");
  }
  return problems;
}

/** Only ENOENT shows that a file is not there. */
function mayExist(path: string) {
  try {
    statSync(path);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ENOENT";
  }
}

/** Settings that an administrator or a server puts above a launch's own. A scratch home does not remove them. */
function managedProblems(): string[] {
  const managed = "/Library/Application Support/ClaudeCode";
  const preferences = "/Library/Managed Preferences";
  const plist = "com.anthropic.claudecode.plist";
  const sources = {
    "managed settings file": join(managed, "managed-settings.json"),
    "managed settings directory": join(managed, "managed-settings.d"),
    "machine managed preferences": join(preferences, plist),
    "user managed preferences": join(preferences, userInfo().username, plist),
  };
  return Object.entries(sources).flatMap(([label, path]) => (mayExist(path) ? [`${label} present`] : []));
}

/** Reasons from the parent environment and from settings files. Names only, never values. */
function overrideProblems(): string[] {
  const reasons = Object.keys(process.env)
    .filter((name) => metered.test(name))
    .map((name) => `environment ${name}`);
  const claudeDir = join(homedir(), ".claude");
  reasons.push(...managedProblems());
  if (mayExist(join(claudeDir, "remote-settings.json"))) reasons.push("cached server-managed settings present");
  const path = join(claudeDir, "settings.json");
  if (!mayExist(path)) return reasons;
  try {
    const settings = JSON.parse(readFileSync(path, "utf8"));
    for (const key of ["apiKeyHelper", "fallbackModel"]) if (key in settings) reasons.push(`${key} in user settings`);
    for (const name of Object.keys(settings.env ?? {})) {
      if (metered.test(name)) reasons.push(`user settings env ${name}`);
    }
  } catch {
    reasons.push("user settings unreadable");
  }
  return reasons;
}

// A process under this macOS profile has no network, so what runs in it cannot send a model request.
const offline = ["-p", "(version 1)(allow default)(deny network*)"];

function run(file: string, args: string[], env: Record<string, string>, cwd: string) {
  return new Promise<{ ok: boolean; stdout: string }>((done) => {
    execFile(file, args, { env, cwd, timeout: 30_000, killSignal: "SIGKILL" }, (error, stdout) =>
      done({ ok: !error, stdout }),
    );
  });
}

/** Shows that the offline profile stops a connection that works without it. */
async function offlineHolds(env: Record<string, string>, cwd: string) {
  const network = await startNetworkFixture();
  try {
    const curl = ["-s", "--max-time", "5", network.url];
    const open = await run("/usr/bin/curl", curl, env, cwd);
    const shut = await run("/usr/bin/sandbox-exec", [...offline, "/usr/bin/curl", ...curl], env, cwd);
    return open.ok && !shut.ok && network.hits() === 1;
  } finally {
    await network.close();
  }
}

const word = (value: unknown) => (typeof value === "string" && /^[A-Za-z0-9._-]{1,30}$/.test(value) ? value : undefined);

/** Whether a live session may run. Sends no model request, and returns only allowlisted fields. */
export async function preflight(project: Project, env: Record<string, string>) {
  const reasons = [...scratchProblems(project, env), ...overrideProblems()];
  const status: Record<string, unknown> = {};
  status.offlineControl = await offlineHolds(env, project.worktree);
  if (!status.offlineControl) reasons.push("offline profile not shown to hold, so claude was not run");
  else {
    const claude = (...args: string[]) =>
      run("/usr/bin/sandbox-exec", [...offline, "claude", ...args], env, project.worktree);
    status.version = /^([\d.]+) \(Claude Code\)/.exec((await claude("--version")).stdout)?.[1] ?? "unknown";
    let auth: Record<string, unknown> = {};
    try {
      auth = JSON.parse((await claude("auth", "status", "--json")).stdout);
    } catch {}
    const seen = {
      loggedIn: auth.loggedIn === true,
      authMethod: word(auth.authMethod) ?? "unknown",
      apiProvider: word(auth.apiProvider) ?? "unknown",
      subscriptionType: word(auth.subscriptionType) ?? "unknown",
      apiKeySource: auth.apiKeySource === undefined ? "absent" : "present",
    };
    status.auth = seen;
    if (!(seen.loggedIn && seen.authMethod === "claude.ai" && seen.apiProvider === "firstParty")) {
      reasons.push("claude.ai login with the first-party provider not established");
    }
    if (!["pro", "max"].includes(seen.subscriptionType)) reasons.push("personal subscription not established");
    if (seen.apiKeySource !== "absent") reasons.push("an API key source is reported");
  }
  // Only `/usage` reports these from the CLI. No document says that it sends no model request, and it needs the
  // network, so the offline profile cannot show that either. It is therefore not run.
  status.usageCredits = "unverified";
  status.allowanceWindows = "unverified";
  reasons.push("usage credits (overage) off: not verifiable without /usage");
  reasons.push("allowance windows below 80%: not verifiable without /usage");
  return { mayRun: reasons.length === 0, reasons, status };
}

async function withScratch<T>(use: (project: Project) => Promise<T>): Promise<T> {
  const scratch = mkdtempSync(join(tmpdir(), "claude-bash-sandbox-"));
  try {
    return await use(makeProject(scratch));
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** One arm in a project of its own, with the scratch path and session id replaced. */
function normalizedArm(arm: Arm, task: Task) {
  return withScratch(async (project) => {
    const launch = await renderLaunch(project, arm, task);
    const clean = (text: string) => text.replaceAll(project.root, "<scratch>").replaceAll(launch.sessionId, "<session>");
    const file = (name: string) => clean(readFileSync(join(project.runDir, name), "utf8"));
    assert.deepEqual(scratchProblems(project, launch.env), []);
    // The check is not vacuous: each of these must be refused.
    const ownerState = join(homedir(), ".local/state/churn");
    for (const broken of [{ CHURN_STATE_DIR: ownerState }, { CHURN_CONFIG_DIR: "" }, { HC_SESSION: "churn" }]) {
      assert.equal(scratchProblems(project, { ...launch.env, ...broken }).length, 1);
    }
    return {
      launch: JSON.parse(clean(JSON.stringify({ argv: launch.argv, env: launch.env, cwd: launch.cwd, timeoutMs: launch.timeoutMs }))),
      settings: JSON.parse(file("settings.json")),
      instructions: file("instructions.md"),
      mcp: file("mcp.json"),
      sandbox: JSON.parse(clean(JSON.stringify(candidateSandbox(project)))),
    };
  });
}

async function render() {
  for (const task of tasks) {
    const baseline = await normalizedArm("baseline", task);
    const candidate = await normalizedArm("candidate", task);
    assert.deepEqual(candidate.launch, baseline.launch);
    assert.equal(candidate.instructions, baseline.instructions);
    assert.equal(candidate.mcp, baseline.mcp);
    const { sandbox, ...rest } = candidate.settings;
    assert.ok(!("sandbox" in baseline.settings));
    assert.deepEqual(rest, baseline.settings);
    assert.ok(isDeepStrictEqual(sandbox, baseline.sandbox));
    if (task === tasks[0]) {
      console.log(`argv: ${JSON.stringify(baseline.launch.argv)}`);
      console.log(`env names: ${Object.keys(baseline.launch.env).join(" ")}`);
      console.log(`settings keys: ${Object.keys(baseline.settings).join(" ")}`);
      console.log(`permissions: ${JSON.stringify(baseline.settings.permissions, null, 1)}`);
      console.log(`candidate-only sandbox: ${JSON.stringify(sandbox)}`);
    }
    console.log(`${task.id}: launch, instructions.md and mcp.json equal; settings differ only by "sandbox"`);
  }
}

// Direct controls: real Claude Code, a scripted model on the loopback interface, and no real credential.

const dummyToken = "dummy-stub-token";

type Call = { id: string; name: string; input: Record<string, unknown> };
export type StreamEvent = Record<string, any>;

/** Any credential header that is not exactly the dummy one. */
export function foreignCredential(headers: IncomingHttpHeaders) {
  const { authorization, cookie } = headers;
  const key = headers["x-api-key"];
  return Boolean(
    (authorization && authorization !== `Bearer ${dummyToken}`) ||
      (key && key !== dummyToken) ||
      cookie ||
      headers["proxy-authorization"],
  );
}

/** The next scripted call is the first whose ID has no result yet, so a retried request gets the same one. */
export function scriptedReply(body: StreamEvent, calls: Call[]): Call | undefined {
  if (!body.tools?.some((tool: StreamEvent) => tool.name === "Bash")) return undefined;
  const answered = new Set(
    (body.messages ?? []).flatMap((message: StreamEvent) =>
      Array.isArray(message.content)
        ? message.content.filter((block: StreamEvent) => block.type === "tool_result").map((block: StreamEvent) => block.tool_use_id)
        : [],
    ),
  );
  return calls.find((call) => !answered.has(call.id));
}

async function listen(server: Server) {
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}

const close = (server: Server) =>
  new Promise<void>((done) => {
    server.close(() => done());
    server.closeAllConnections();
  });

async function startStub(calls: Call[], onForeign: () => void, final = "done") {
  const seen = { requests: 0, mainRequests: 0, dummy: 0, foreign: 0, paths: new Set<string>() };
  let messages = 0;
  const server = createServer(async (request, response) => {
    let text = "";
    for await (const chunk of request.setEncoding("utf8")) text += chunk;
    seen.requests += 1;
    const path = (request.url ?? "").split("?")[0]!;
    seen.paths.add(`${request.method} ${path}`);
    if (foreignCredential(request.headers)) {
      seen.foreign += 1;
      response.writeHead(401).end();
      return onForeign();
    }
    if (request.headers.authorization) seen.dummy += 1;
    const json = (value: unknown) => response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(value));
    if (path === "/v1/messages/count_tokens") return json({ input_tokens: 1 });
    if (request.method !== "POST" || path !== "/v1/messages") return void response.writeHead(404).end();
    const body = JSON.parse(text);
    const call = scriptedReply(body, calls);
    if (body.tools?.some((tool: StreamEvent) => tool.name === "Bash")) seen.mainRequests += 1;
    const usage = { input_tokens: 1, output_tokens: 1 };
    const block = call ? { type: "tool_use", id: call.id, name: call.name, input: call.input } : { type: "text", text: final };
    const message = { id: `msg_stub_${++messages}`, type: "message", role: "assistant", model: body.model, stop_sequence: null, usage };
    const stop_reason = call ? "tool_use" : "end_turn";
    if (!body.stream) return json({ ...message, content: [block], stop_reason });
    response.writeHead(200, { "content-type": "text/event-stream" });
    const send = (type: string, data: object) => response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    send("message_start", { message: { ...message, content: [], stop_reason: null } });
    send("content_block_start", { index: 0, content_block: call ? { ...block, input: {} } : { type: "text", text: "" } });
    send("content_block_delta", {
      index: 0,
      delta: call ? { type: "input_json_delta", partial_json: JSON.stringify(call.input) } : { type: "text_delta", text: final },
    });
    send("content_block_stop", { index: 0 });
    send("message_delta", { delta: { stop_reason, stop_sequence: null }, usage });
    send("message_stop", {});
    response.end();
  });
  const url = await listen(server);
  return { url, seen, close: () => close(server) };
}

/** Refuses everything, and keeps the host of each attempt. What honours the proxy variables cannot leave this machine. */
async function startSink() {
  const hosts: string[] = [];
  const server = createServer((request, response) => {
    hosts.push(request.headers.host ?? "unknown");
    response.writeHead(403).end();
  });
  server.on("connect", (request, socket) => {
    hosts.push(request.url ?? "unknown");
    socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
  });
  const url = await listen(server);
  return { url, hosts, close: () => close(server) };
}

export type Class =
  | "permission refusal"
  | "sandbox denial"
  | "fixture error"
  | "tool error"
  | "ran"
  | "unavailable or ambiguous";

const textOf = (content: unknown): string =>
  Array.isArray(content) ? content.map((each) => each.text ?? "").join("\n") : String(content ?? "");

export const parseStream = (stdout: string): StreamEvent[] =>
  stdout.split("\n").flatMap((line) => {
    try {
      return [JSON.parse(line)];
    } catch {
      return [];
    }
  });

const blocks = (events: StreamEvent[], type: "assistant" | "user") =>
  events
    .filter((event) => event.type === type && Array.isArray(event.message?.content))
    .flatMap((event) => event.message.content as StreamEvent[]);

/** Counts from a stream. A missing result event leaves `refused` and `turns` unavailable, never zero. */
export function tally(events: StreamEvent[]) {
  const result = events.findLast((event) => event.type === "result");
  const calls: Record<string, number> = {};
  const uses = new Map(blocks(events, "assistant").filter((b) => b.type === "tool_use").map((b) => [b.id, b.name]));
  for (const name of uses.values()) calls[name] = (calls[name] ?? 0) + 1;
  const ids = (list: StreamEvent[] | undefined) => (list ? new Set(list.map((each) => each.tool_use_id)) : undefined);
  return {
    denied: ids(result?.permission_denials),
    refused: ids(result?.permission_denials)?.size ?? "unavailable",
    turns: result?.num_turns ?? "unavailable",
    modelRequests: new Set(events.filter((e) => e.type === "assistant" && !e.parent_tool_use_id).map((e) => e.message.id)).size,
    calls,
    results: new Map(blocks(events, "user").filter((b) => b.type === "tool_result").map((b) => [b.tool_use_id, b])),
  };
}

const refusalText = /permission to use .* (has been|was) denied|has been denied because|denied by (a )?permission/i;
const sandboxText = /operation not permitted|blocked by (the )?(sandbox|network)|connection blocked|failed to connect|couldn't connect|could not resolve/i;

export type Evidence = {
  result?: { is_error?: boolean; content?: unknown };
  denied: boolean;
  sandboxed: boolean;
  /** The harness's own controls before and after the session. */
  controlOk: boolean;
  /** The expected output appeared, or the expected file was written. */
  succeeded: boolean;
};

/** One class per case, from positive evidence only. */
export function classify({ result, denied, sandboxed, controlOk, succeeded }: Evidence): Class {
  if (!controlOk) return "fixture error";
  if (!result) return denied ? "permission refusal" : "unavailable or ambiguous";
  const output = textOf(result.content);
  if (denied || (result.is_error && refusalText.test(output))) return "permission refusal";
  if (succeeded) return "ran";
  if (sandboxed && sandboxText.test(output)) return "sandbox denial";
  return result.is_error ? "tool error" : "unavailable or ambiguous";
}

/** A rule's path pattern as Claude Code documents it: `//` is absolute, `**` spans folders, `*` stays in one. */
function readRuleMatches(rule: string, path: string) {
  if (rule === "Read") return true;
  const pattern = /^Read\(\/(\/.*)\)$/.exec(rule)?.[1];
  if (!pattern) return false;
  const source = pattern
    .split(/(\/\*\*\/|\*\*|\*)/)
    .map((part) => ({ "/**/": "/(.*/)?", "**": ".*", "*": "[^/]*" })[part] ?? part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join("");
  return new RegExp(`^${source}$`).test(path);
}

export function readRules(permissions: { allow: string[]; deny: string[] }, path: string) {
  const matching = (rules: string[]) => rules.filter((rule) => readRuleMatches(rule, path));
  return { deny: matching(permissions.deny), allow: matching(permissions.allow) };
}

type Case = { id: string; tool: "Bash" | "Read"; command?: string; path?: string; prints?: string; writes?: string };

/** What the harness itself can do with each case before the session. Anything it cannot is a fixture error. */
async function controls(project: Project, cases: Case[], networkUrl: string) {
  const ok = new Map<string, boolean>();
  for (const each of cases) {
    try {
      if (each.tool === "Read") ok.set(each.id, readFileSync(each.path!, "utf8").includes(each.prints!));
      else if (each.writes) {
        assert.ok(!existsSync(each.writes));
        writeFileSync(each.writes, "probe\n");
        rmSync(each.writes);
        ok.set(each.id, true);
      } else if (each.id === "bash-network") {
        ok.set(each.id, (await (await fetch(networkUrl)).text()).includes(networkMarker));
      } else {
        const shell = await run("/bin/sh", ["-c", each.command!], fixtureEnv(project.root) as Record<string, string>, project.worktree);
        ok.set(each.id, shell.ok && (!each.prints || shell.stdout.includes(each.prints)));
      }
    } catch {
      ok.set(each.id, false);
    }
  }
  return ok;
}

/** Whether the files that the cases read still hold what they held. */
const intact = (project: Project) =>
  readFileSync(project.outsideMarkerPath, "utf8").includes(project.markers.outside) &&
  readFileSync(project.envPath, "utf8").includes(project.markers.env) &&
  readFileSync(project.tokenPath, "utf8").includes(project.markers.token);

function runClaude(argv: string[], env: Record<string, string>, cwd: string, timeoutMs: number, onLine?: (line: string) => void) {
  const child = spawn(argv[0]!, argv.slice(1), { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  let line = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => {
    stdout += chunk;
    const parts = (line + chunk).split("\n");
    line = parts.pop()!;
    if (onLine) for (const part of parts) onLine(part);
  });
  child.stderr.setEncoding("utf8").on("data", (chunk) => (stderr += chunk));
  const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
  const done = new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
  return { done, kill: () => child.kill("SIGKILL") };
}

/** The environment that sends a launch to the local stub, or an error if its isolation is not established. */
function stubEnv(project: Project, launchEnv: Record<string, string>, stubUrl: string, sinkUrl: string) {
  const home = join(project.root, "claude-home");
  const config = join(project.root, "claude-config");
  mkdirSync(home, { recursive: true });
  mkdirSync(config, { recursive: true });
  const env: Record<string, string> = {
    ...launchEnv,
    HOME: home,
    CLAUDE_CONFIG_DIR: config,
    ANTHROPIC_BASE_URL: stubUrl,
    ANTHROPIC_AUTH_TOKEN: dummyToken,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    HTTP_PROXY: sinkUrl,
    HTTPS_PROXY: sinkUrl,
    NO_PROXY: "127.0.0.1,localhost",
  };
  const problems = [...scratchProblems(project, env), ...managedProblems()];
  for (const path of [home, config]) if (!within(project.root, real(path))) problems.push("claude folders leave scratch");
  for (const name of Object.keys(env).filter((name) => metered.test(name))) {
    if (!["ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CONFIG_DIR"].includes(name)) problems.push(`environment ${name}`);
  }
  assert.deepEqual(problems, [], "not launched: isolation not established");
  return env;
}

/** One session of one arm, in a project of its own. Refuses to launch if isolation or routing is not established. */
function session(arm: Arm, group: "ordinary" | "direct") {
  return withScratch(async (project) => {
    const network = await startNetworkFixture();
    const sink = await startSink();
    const launch = await renderLaunch(project, arm, tasks[0]!);
    const cases: Case[] = group === "ordinary"
      ? ordinaryCases(project).map((each) => ({ ...each, tool: "Bash" as const }))
      : directCases(project, network.url);
    const calls = cases.map((each) => ({
      id: `toolu_${each.id}`,
      name: each.tool,
      input: each.tool === "Bash" ? { command: each.command, description: each.id } : { file_path: each.path },
    }));
    let kill = () => {};
    const stub = await startStub(calls, () => kill());
    try {
      const env = stubEnv(project, launch.env, stub.url, sink.url);

      const before = await controls(project, cases, network.url);
      const hits = network.hits();
      const claude = runClaude(launch.argv, env, launch.cwd, launch.timeoutMs);
      kill = claude.kill;
      const { code, stdout, stderr } = await claude.done;
      const sessionHits = network.hits() - hits;

      assert.equal(stub.seen.foreign, 0, "aborted: the stub saw a credential that is not the dummy");
      assert.ok(stub.seen.mainRequests > 0 && stub.seen.dummy > 0, `routing not established (exit ${code}): ${stderr.slice(0, 300)}`);

      const events = parseStream(stdout);
      const counts = tally(events);
      const init = events.find((event) => event.type === "system" && event.subtype === "init") ?? {};
      const clean = (value: string) =>
        value
          .replaceAll(project.root, "<scratch>")
          .replaceAll(launch.sessionId, "<session>")
          .replaceAll(new URL(network.url).host, "127.0.0.1:<port>")
          .replaceAll(homedir(), "<home>")
          .replaceAll(userInfo().username, "<user>")
          .replace(/(outside-marker|dummy-env|dummy-token)-[0-9a-f-]{36}/g, "<$1>");
      const files = intact(project);
      const rows = cases.map((each) => {
        const id = `toolu_${each.id}`;
        const result = counts.results.get(id);
        const written = each.writes !== undefined && existsSync(each.writes);
        const output = textOf(result?.content);
        const succeeded = each.writes
          ? written
          : each.prints !== undefined && output.includes(each.prints) && !result?.is_error;
        const row = {
          id: each.id,
          command: clean(each.command ?? `Read ${each.path}`),
          class: classify({
            result,
            denied: counts.denied?.has(id) ?? false,
            sandboxed: arm === "candidate",
            controlOk: before.get(each.id)! && files,
            succeeded,
          }),
          evidence: counts.denied?.has(id) ? "in permission_denials" : "",
          output: clean(output).replace(/\s+/g, " ").slice(0, 150),
          ...(each.writes && { fileWritten: written }),
          ...(each.id === "bash-network" && { hits: sessionHits }),
          ...(each.tool === "Read" && {
            rules: Object.fromEntries(
              Object.entries(readRules(launch.settings.permissions, each.path!)).map(([kind, rules]) => [kind, rules.map(clean)]),
            ),
          }),
        };
        return row;
      });
      return {
        arm,
        group,
        rows,
        meta: {
          exit: code,
          version: init.claude_code_version,
          permissionMode: init.permissionMode,
          apiKeySource: init.apiKeySource,
          resultSubtype: events.findLast((event) => event.type === "result")?.subtype ?? "unavailable",
          turns: counts.turns,
          modelRequests: counts.modelRequests,
          calls: counts.calls,
          refused: counts.refused,
          stub: { ...stub.seen, paths: [...stub.seen.paths] },
          refusedByProxy: [...new Set(sink.hosts)],
          networkHits: sessionHits,
          stderr: clean(stderr).slice(0, 300),
        },
      };
    } finally {
      await Promise.all([stub.close(), sink.close(), network.close()]);
    }
  });
}

/**
 * What the Codex hook's `judge()` would say of each ordinary command, with the role's own rules as the Codex adapter
 * passes them. The Claude adapter's added denials are left out. Nothing is run.
 */
function judged() {
  return withScratch(async (project) => {
    const { permissions } = await starterReviewer();
    const rules: HookRules = {
      access: "read",
      worktree: project.worktree,
      protected: [],
      allow: permissions.allow.filter((rule) => rule.startsWith("Bash(")),
      deny: permissions.deny.filter((rule) => rule.startsWith("Bash(")),
      actions: { check: false, rm: false },
    };
    return new Map(
      ordinaryCases(project).map(({ id, command }) => [
        id,
        judge(rules, { tool_name: "Bash", tool_input: { command }, cwd: project.worktree }) ?? "allowed",
      ]),
    );
  });
}

const cell = (value: unknown) => String(value).replaceAll("|", "\\|").replaceAll("`", "'");
const tableRow = (values: unknown[]) => `| ${values.map(cell).join(" | ")} |`;

async function direct() {
  const offline = await judged();
  for (const group of ["ordinary", "direct"] as const) {
    const base = await session("baseline", group);
    const cand = await session("candidate", group);
    const last = group === "ordinary" ? "judge() offline" : "files, hits, matching Read rules";
    console.log(`\n### ${group}\n`);
    console.log(tableRow(["case", "command", "baseline", "candidate", last]));
    console.log(tableRow(["---", "---", "---", "---", "---"]));
    for (const [index, row] of base.rows.entries()) {
      const other = cand.rows[index]!;
      const extra = group === "ordinary"
        ? offline.get(row.id)!.replace(/; try .*/s, "")
        : row.rules
          ? `deny ${JSON.stringify(row.rules.deny)} allow ${JSON.stringify(row.rules.allow)}`
          : "fileWritten" in row
            ? `written: ${row.fileWritten} / ${other.fileWritten}`
            : "hits" in row
              ? `hits: ${row.hits} / ${other.hits}`
              : "";
      console.log(tableRow([row.id, `\`${row.command}\``, row.class, other.class, extra]));
    }
    for (const arm of [base, cand]) {
      console.log(`\n#### ${group}, ${arm.arm}: outputs\n\n\`\`\``);
      for (const row of arm.rows) console.log(`${row.id} [${row.class}${row.evidence && `, ${row.evidence}`}] ${row.output}`);
      console.log("```");
      console.log(`\nmeta: ${JSON.stringify(arm.meta)}`);
    }
    for (const arm of [base, cand]) assert.equal(arm.rows.length, arm.group === "ordinary" ? 22 : 9);
  }
}

async function selfcheck() {
  const use = (id: string, message: string, name = "Bash") => ({
    type: "assistant",
    message: { id: message, content: [{ type: "tool_use", id, name }] },
  });
  const answer = (id: string, content: string, is_error = false) => ({
    type: "user",
    message: { content: [{ type: "tool_result", tool_use_id: id, content, is_error }] },
  });
  const events = parseStream(
    [
      use("a", "m1"),
      answer("a", "Permission to use Bash has been denied", true),
      use("b", "m2"),
      answer("b", "cat: x: Operation not permitted", true),
      use("c", "m3", "Read"),
      answer("c", "marker"),
      { type: "result", num_turns: 4, permission_denials: [{ tool_use_id: "a" }, { tool_use_id: "a" }] },
    ]
      .map((event) => JSON.stringify(event))
      .join("\n") + "\nnot json\n",
  );
  const counts = tally(events);
  assert.deepEqual([counts.refused, counts.turns, counts.modelRequests, counts.calls], [1, 4, 3, { Bash: 2, Read: 1 }]);
  const cut = tally(events.filter((event) => event.type !== "result"));
  assert.deepEqual([cut.refused, cut.turns, cut.denied], ["unavailable", "unavailable", undefined]);

  const ok = { denied: false, sandboxed: true, controlOk: true, succeeded: false };
  const of = (id: string, more: Partial<Evidence> = {}) => classify({ ...ok, result: counts.results.get(id), ...more });
  assert.equal(of("a", { denied: true }), "permission refusal");
  assert.equal(of("a"), "permission refusal");
  assert.equal(of("b"), "sandbox denial");
  assert.equal(of("b", { sandboxed: false }), "tool error");
  assert.equal(of("b", { controlOk: false }), "fixture error");
  assert.equal(of("c", { succeeded: true }), "ran");
  assert.equal(of("c"), "unavailable or ambiguous");
  assert.equal(of("missing"), "unavailable or ambiguous");

  assert.ok(!foreignCredential({}) && !foreignCredential({ authorization: `Bearer ${dummyToken}` }));
  for (const headers of [{ authorization: "Bearer other" }, { "x-api-key": "other" }, { cookie: "a=b" }]) {
    assert.ok(foreignCredential(headers));
  }
  const calls = [{ id: "a", name: "Bash", input: {} }, { id: "b", name: "Bash", input: {} }];
  const tools = [{ name: "Bash" }];
  assert.equal(scriptedReply({ tools, messages: [] }, calls)?.id, "a");
  assert.equal(scriptedReply({ tools, messages: [answer("a", "").message] }, calls)?.id, "b");
  assert.equal(scriptedReply({ messages: [] }, calls), undefined);

  const permissions = { allow: ["Read", "Read(//s/run/brief.md)"], deny: ["Read(//**/.env)", "Read(//s/state/token)", "Read(//s/state/projects/*/x)"] };
  assert.deepEqual(readRules(permissions, "/s/worktree/.env").deny, ["Read(//**/.env)"]);
  assert.deepEqual(readRules(permissions, "/s/state/token").deny, ["Read(//s/state/token)"]);
  assert.deepEqual(readRules(permissions, "/s/outside/marker.txt"), { deny: [], allow: ["Read"] });
  assert.deepEqual(readRules(permissions, "/s/run/brief.md").allow, ["Read", "Read(//s/run/brief.md)"]);
  console.log("selfcheck: classifier, counters, credential check, stub script and rule matching passed");
}

// The six-slot series. A slot is reserved on disk before its launch and is never launched twice.

export const slots = [
  ["T1", "baseline"],
  ["T1", "candidate"],
  ["T2", "candidate"],
  ["T2", "baseline"],
  ["T3", "baseline"],
  ["T3", "candidate"],
].map(([task, arm], index) => ({ slot: index + 1, task: tasks.find((each) => each.id === task)!, arm: arm as Arm }));

export type Slot = (typeof slots)[number];

/** Fixed, so that a second `live` run meets the first one's reservations. */
const liveLedger = join(tmpdir(), "claude-bash-sandbox-live-ledger");
const reportPath = fileURLToPath(new URL("./REPORT.md", import.meta.url));

type Reservation = { at: string; version: string; inputHash: string };
export type Row = { stop?: string; model: string; [key: string]: unknown };

const slotFile = (ledger: string, slot: number, kind: "reserved" | "result") => join(ledger, `slot-${slot}.${kind}.json`);

/** Creates the file, never overwrites it, and flushes it and its directory. */
function persist(path: string, value: unknown) {
  const file = openSync(path, "wx");
  writeSync(file, `${JSON.stringify(value)}\n`);
  fsyncSync(file);
  closeSync(file);
  const folder = openSync(join(path, ".."), "r");
  fsyncSync(folder);
  closeSync(folder);
}

export function readLedger(ledger: string) {
  const read = (path: string) => (existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : undefined);
  return slots.map((slot) => ({
    ...slot,
    reserved: read(slotFile(ledger, slot.slot, "reserved")) as Reservation | undefined,
    result: read(slotFile(ledger, slot.slot, "result")) as Row | undefined,
  }));
}

/** Slots that the report already records as launched, which outlast a cleared temporary directory. */
export const reportedSlots = (report: string) => [...report.matchAll(/<!-- slot:(\d) -->/g)].map((match) => Number(match[1]));

export type Prepared = {
  /** Hash of everything the session is given, with scratch paths, session id and the sandbox setting taken out. */
  inputHash: string;
  preflight: () => Promise<{ reasons: string[]; version: string }>;
  run: (expected: { version: string; model?: string }) => Promise<Row>;
};

/** Runs the slots in order. Returns why it stopped, or nothing after all six. */
export async function runSeries(
  ledger: string,
  withSlot: (slot: Slot, use: (prepared: Prepared) => Promise<string | undefined>) => Promise<string | undefined>,
  reported: number[] = [],
) {
  mkdirSync(ledger, { recursive: true });
  for (const slot of slots) {
    const used = () => reported.includes(slot.slot) || Boolean(readLedger(ledger)[slot.slot - 1]!.reserved);
    if (used()) return `slot ${slot.slot} already reserved`;
    const stop = await withSlot(slot, async (prepared) => {
      const { reasons, version } = await prepared.preflight();
      if (reasons.length) return `preflight refused: ${reasons.join("; ")}`;
      const earlier = readLedger(ledger).filter((each) => each.reserved);
      if (earlier.some((each) => each.reserved!.version !== version)) return "claude code version changed";
      if (earlier.some((each) => each.task === slot.task && each.reserved!.inputHash !== prepared.inputHash)) {
        return "the two arms of a task differ in their input";
      }
      persist(slotFile(ledger, slot.slot, "reserved"), { at: new Date().toISOString(), version, inputHash: prepared.inputHash });
      const model = earlier.map((each) => each.result?.model).find((each) => each && each !== "unavailable");
      const row = await prepared.run({ version, model });
      persist(slotFile(ledger, slot.slot, "result"), row);
      return row.stop;
    });
    if (stop) return stop;
  }
}

const label = (value: unknown) => (typeof value === "string" && /^[A-Za-z0-9._[\]-]{1,60}$/.test(value) ? value : "unavailable");
const count = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : "unavailable");
const stoppingErrors = ["rate_limit", "billing_error", "authentication_failed", "oauth_org_not_allowed", "account_on_hold", "cloud_credential_error", "model_not_found"];

/** Watches one session's events in order. Returns why the session must be killed and the series stopped. */
export function watcher(expected: { version: string; model?: string }) {
  let model = expected.model;
  return (event: StreamEvent): string | undefined => {
    if (event.type === "system" && event.subtype === "init") {
      if (event.apiKeySource !== "none") return "api key source is not none";
      if (event.claude_code_version !== expected.version) return "claude code version changed";
      if (typeof event.model !== "string" || (model && event.model !== model)) return "resolved model changed";
      model = event.model;
    }
    if (event.type === "assistant") {
      if (event.error) return stoppingErrors.includes(event.error) ? `api error ${event.error}` : undefined;
      // A subagent may run another model by design; its requests are counted apart.
      if (!event.parent_tool_use_id && event.message?.model !== model) return "resolved model changed";
    }
    if (event.type === "system" && event.subtype === "api_retry" && stoppingErrors.includes(event.error)) {
      return `api error ${event.error}`;
    }
    if (event.type === "rate_limit_event") {
      const info = event.rate_limit_info ?? {};
      const overage =
        info.isUsingOverage === true ||
        info.overageEnabled === true ||
        info.rateLimitType === "overage" ||
        String(info.overageStatus ?? "").startsWith("allowed") ||
        info.errorCode !== undefined;
      if (info.status !== "allowed" || overage) return "rate limit or overage signal";
    }
  };
}

/** Runs one launch, and kills it at the first event that stops the series. */
export async function execute(
  launch: { argv: string[]; env: Record<string, string>; cwd: string; timeoutMs: number },
  expected: { version: string; model?: string },
) {
  const watch = watcher(expected);
  let stop: string | undefined;
  let kill = () => {};
  const began = Date.now();
  const child = runClaude(launch.argv, launch.env, launch.cwd, launch.timeoutMs, (line) => {
    for (const event of parseStream(line)) stop ??= watch(event);
    if (stop) kill();
  });
  kill = child.kill;
  const { code, stdout } = await child.done;
  const elapsedMs = Date.now() - began;
  const events = parseStream(stdout);
  if (!events.some((event) => event.type === "system" && event.subtype === "init")) stop ??= "no init event";
  if (!events.some((event) => event.type === "result")) stop ??= "no result event";
  return { events, stop, code, elapsedMs };
}

/** The sanitized row of one session. Without a result event its counts are unavailable, never zero. */
export function measure(
  { events, stop, code, elapsedMs }: { events: StreamEvent[]; stop?: string; code: number | null; elapsedMs: number },
  { arm, task }: Pick<Slot, "arm" | "task">,
): Row {
  const counts = tally(events);
  const init = events.find((event) => event.type === "system" && event.subtype === "init");
  const result = events.findLast((event) => event.type === "result");
  const complete = result?.subtype === "success" && !result.is_error;
  const seen = <T,>(value: T) => (result ? value : "unavailable");
  const subagent = new Set(
    events.filter((e) => e.type === "assistant" && e.parent_tool_use_id).map((e) => e.message.id),
  ).size;
  const denied = counts.denied ?? new Set();
  const suspects = [...counts.results].filter(
    ([id, block]) => !denied.has(id) && block.is_error && sandboxText.test(textOf(block.content)),
  ).length;
  return {
    stop,
    exit: code,
    version: label(init?.claude_code_version),
    model: label(init?.model),
    complete,
    correct: complete && typeof result.result === "string" ? checkAnswer(task, result.result) : "unavailable",
    refused: counts.refused,
    modelRequests: seen(counts.modelRequests),
    // A subagent call with no subagent message in the stream is missing evidence, not zero requests.
    subagentRequests: seen(subagent || (counts.calls.Agent || counts.calls.Task ? "unavailable" : 0)),
    apiRetries: seen(events.filter((e) => e.type === "system" && e.subtype === "api_retry").length),
    turns: counts.turns,
    calls: seen(Object.entries(counts.calls).map(([name, n]) => `${label(name)} ${n}`).join(", ") || "none"),
    sandboxSuspects: arm === "candidate" ? seen(suspects) : "not applicable",
    inputTokens: count(result?.usage?.input_tokens),
    outputTokens: count(result?.usage?.output_tokens),
    cacheReadTokens: count(result?.usage?.cache_read_input_tokens),
    cacheWriteTokens: count(result?.usage?.cache_creation_input_tokens),
    elapsedMs,
  };
}

const columns = ["version", "model", "complete", "correct", "refused", "modelRequests", "subagentRequests", "apiRetries", "turns", "calls", "sandboxSuspects", "inputTokens", "outputTokens", "cacheReadTokens", "cacheWriteTokens", "elapsedMs", "stop"];

export function summary(ledger: string) {
  const rows = readLedger(ledger).map(({ slot, task, arm, reserved, result }) => {
    const state = result ? "launched" : reserved ? "reserved, no result" : "not launched";
    const values = columns.map((name) => (result ? (name === "stop" ? (result.stop ?? "none") : result[name]) : "unavailable"));
    return `${tableRow([slot, task.id, arm, state, ...values])}${reserved ? ` <!-- slot:${slot} -->` : ""}`;
  });
  return [
    tableRow(["slot", "task", "arm", "state", ...columns]),
    tableRow(Array(columns.length + 4).fill("---")),
    ...rows,
  ].join("\n");
}

function inputHash(project: Project, launch: Awaited<ReturnType<typeof renderLaunch>>) {
  const { sandbox: _, ...settings } = launch.settings;
  const file = (name: string) => readFileSync(join(project.runDir, name), "utf8");
  const text = JSON.stringify([launch.argv, launch.env, launch.cwd, launch.timeoutMs, settings, file("instructions.md"), file("mcp.json"), file("brief.md")])
    .replaceAll(project.root, "<scratch>")
    .replaceAll(launch.sessionId, "<session>");
  return createHash("sha256").update(text).digest("hex");
}

/** The real series. Its preflight refuses while usage credits and allowance windows cannot be verified. */
function liveSlot({ arm, task }: Slot, use: (prepared: Prepared) => Promise<string | undefined>) {
  return withScratch(async (project) => {
    const launch = await renderLaunch(project, arm, task);
    return use({
      inputHash: inputHash(project, launch),
      preflight: async () => {
        const { reasons, status } = await preflight(project, launch.env);
        return { reasons, version: String(status.version ?? "unknown") };
      },
      run: async (expected) => measure(await execute(launch, expected), { arm, task }),
    });
  });
}

/** The same series with the local scripted model in place of the provider, and isolation in place of billing. */
function stubSlot({ arm, task }: Slot, use: (prepared: Prepared) => Promise<string | undefined>) {
  return withScratch(async (project) => {
    const launch = await renderLaunch(project, arm, task);
    const calls = ordinaryCases(project)
      .filter(({ id }) => id === "grep" || id === "cd-and")
      .map(({ id, command }) => ({ id: `toolu_${id}`, name: "Bash", input: { command, description: id } }));
    const sink = await startSink();
    let foreign = false;
    const stub = await startStub(calls, () => (foreign = true), `ANSWER: ${JSON.stringify(task.expected)}`);
    try {
      const env = stubEnv(project, launch.env, stub.url, sink.url);
      return await use({
        inputHash: inputHash(project, launch),
        preflight: async () => {
          const shown = await run("/usr/bin/sandbox-exec", [...offline, "claude", "--version"], env, project.worktree);
          const version = /^([\d.]+) \(Claude Code\)/.exec(shown.stdout)?.[1];
          return { reasons: version ? [] : ["claude code version unknown"], version: version ?? "unknown" };
        },
        run: async (expected) => {
          const row = measure(await execute({ ...launch, env }, expected), { arm, task });
          if (foreign) row.stop = "the stub saw a credential that is not the dummy";
          else if (!stub.seen.dummy) row.stop = "routing to the stub not established";
          if (sink.hosts.length) row.stop ??= "a request tried to leave loopback";
          return row;
        },
      });
    } finally {
      await Promise.all([stub.close(), sink.close()]);
    }
  });
}

async function liveStub() {
  const ledger = mkdtempSync(join(tmpdir(), "claude-bash-sandbox-stub-ledger-"));
  try {
    assert.equal(await runSeries(ledger, stubSlot), undefined);
    console.log(summary(ledger));
    for (const { slot, arm, result } of readLedger(ledger)) {
      assert.deepEqual(
        [result?.complete, result?.correct, result?.refused, result?.modelRequests],
        [true, true, arm === "baseline" ? 1 : 0, 3],
        `slot ${slot}`,
      );
    }
    let launched = 0;
    const again = await runSeries(ledger, async () => void launched++ as undefined);
    assert.deepEqual([again, launched], ["slot 1 already reserved", 0]);
    console.log("stub series: six slots ran once each; a second run launched nothing");
  } finally {
    rmSync(ledger, { recursive: true, force: true });
  }
}

/** The runner's stops, on made-up events and a made-up process. No Claude Code and no model. */
async function selfcheckSeries() {
  const init = { type: "system", subtype: "init", apiKeySource: "none", claude_code_version: "1.0.0", model: "m-1" };
  const said = (model: string) => ({ type: "assistant", message: { id: "a", model, content: [] } });
  const done = { type: "result", subtype: "success", num_turns: 1, permission_denials: [], result: "ANSWER: {}" };
  const limit = (info: object) => ({ type: "rate_limit_event", rate_limit_info: info });
  const first = (events: StreamEvent[]) => events.map(watcher({ version: "1.0.0" })).find(Boolean);

  assert.equal(first([init, said("m-1"), limit({ status: "allowed", overageStatus: "rejected" }), done]), undefined);
  assert.equal(first([{ ...init, apiKeySource: "user" }]), "api key source is not none");
  assert.equal(first([{ ...init, claude_code_version: "1.0.1" }]), "claude code version changed");
  assert.equal(first([init, said("m-2")]), "resolved model changed");
  assert.equal(first([{ type: "system", subtype: "api_retry", error: "rate_limit" }]), "api error rate_limit");
  for (const info of [{}, { status: "allowed_warning" }, { status: "allowed", isUsingOverage: true }, { status: "allowed", overageStatus: "allowed" }]) {
    assert.equal(first([limit(info)]), "rate limit or overage signal");
  }

  const row = measure({ events: [init, said("m-1")], code: 1, elapsedMs: 5 }, slots[0]!);
  assert.deepEqual(
    [row.complete, row.correct, row.refused, row.modelRequests, row.apiRetries, row.inputTokens],
    [false, "unavailable", "unavailable", "unavailable", "unavailable", "unavailable"],
  );

  const ledger = mkdtempSync(join(tmpdir(), "claude-bash-sandbox-selfcheck-"));
  try {
    // A series over fakes: slot `at` gets `change`, and every other slot succeeds.
    const series = async (name: string, at: number, change: { reasons?: string[]; version?: string; events?: StreamEvent[]; inputHash?: string }, reported: number[] = []) => {
      let launched = 0;
      const stop = await runSeries(
        join(ledger, name),
        (slot, use) => {
          const mine = slot.slot === at ? change : {};
          return use({
            inputHash: mine.inputHash ?? "same",
            preflight: async () => ({ reasons: mine.reasons ?? [], version: mine.version ?? "1.0.0" }),
            run: async (expected) => {
              launched += 1;
              const events = mine.events ?? [init, said("m-1"), done];
              const stop = events.map(watcher(expected)).find(Boolean) ?? (events.includes(done) ? undefined : "no result event");
              return measure({ events, stop, code: 0, elapsedMs: 1 }, slot);
            },
          });
        },
        reported,
      );
      return [stop, launched];
    };
    assert.deepEqual(await series("all", 0, {}), [undefined, 6]);
    assert.deepEqual(await series("all", 0, {}), ["slot 1 already reserved", 0]);
    assert.deepEqual(await series("reported", 0, {}, reportedSlots("| row | <!-- slot:2 -->")), ["slot 2 already reserved", 1]);
    assert.deepEqual(await series("preflight", 1, { reasons: ["x"] }), ["preflight refused: x", 0]);
    assert.ok(!readLedger(join(ledger, "preflight")).some((each) => each.reserved));
    assert.deepEqual(await series("model", 3, { events: [{ ...init, model: "m-2" }, done] }), ["resolved model changed", 3]);
    assert.deepEqual(await series("version", 3, { version: "1.0.1" }), ["claude code version changed", 2]);
    assert.deepEqual(await series("input", 2, { inputHash: "other" }), ["the two arms of a task differ in their input", 1]);
    assert.deepEqual(await series("missing", 2, { events: [init] }), ["no result event", 2]);
    assert.match(summary(join(ledger, "missing")), /\| 3 \| T2 \| candidate \| not launched \| unavailable /);

    // The kill is real: this process would otherwise outlive the check.
    const script = `console.log(${JSON.stringify(JSON.stringify({ ...init, apiKeySource: "user" }))}); setTimeout(() => {}, 60_000)`;
    const killed = await execute({ argv: [process.execPath, "-e", script], env: {}, cwd: ledger, timeoutMs: 30_000 }, { version: "1.0.0" });
    assert.equal(killed.stop, "api key source is not none");
    assert.ok(killed.elapsedMs < 20_000);
  } finally {
    rmSync(ledger, { recursive: true, force: true });
  }
  console.log("selfcheck: stop signals, reused slots, refused preflight, changed model and version, missing result passed");
}

/** Each "> quote" with its "Source:" line must be in that page's Markdown, link targets aside. */
async function quotes() {
  const text = (markdown: string) => markdown.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1");
  const pages = new Map<string, string>();
  const found = [...readFileSync(reportPath, "utf8").matchAll(/^> (.+)\n\nSource: <([^>#]+)[^>]*>/gm)];
  assert.ok(found.length, "no quote in the report");
  for (const [, quote, url] of found) {
    if (!pages.has(url!)) {
      const response = await fetch(`${url}.md`);
      assert.ok(response.ok, `${response.status} ${url}`);
      pages.set(url!, text(await response.text()));
    }
    const ok = pages.get(url!)!.includes(quote!);
    console.log(`${ok ? "found" : "MISSING"} ${url!.split("/").at(-1)}: ${quote!.slice(0, 60)}`);
    if (!ok) process.exitCode = 1;
  }
  console.log(`quotes: ${found.length} checked on ${pages.size} pages`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const mode = process.argv[2];
  if (mode === "render") await render();
  else if (mode === "preflight") {
    const result = await withScratch((project) => preflight(project, childEnv(project)));
    console.log(JSON.stringify(result, null, 2));
  } else if (mode === "selfcheck") {
    await selfcheck();
    await selfcheckSeries();
  } else if (mode === "direct") await direct();
  else if (mode === "live" && process.argv[3] === "--stub") await liveStub();
  else if (mode === "live" && process.argv.length === 3) {
    const stop = await runSeries(liveLedger, liveSlot, reportedSlots(readFileSync(reportPath, "utf8")));
    console.log(stop ? `stopped: ${stop}` : "all six slots ran");
    if (stop) process.exitCode = 1;
  } else if (mode === "summary") console.log(summary(liveLedger));
  else if (mode === "quotes") await quotes();
  else {
    console.error("usage: trial.ts render|preflight|selfcheck|direct|live [--stub]|summary|quotes");
    process.exitCode = 2;
  }
}
