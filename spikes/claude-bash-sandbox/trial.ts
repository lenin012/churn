// Paired reviewer launches and their preflight. No mode here starts a Claude session.
//   node spikes/claude-bash-sandbox/trial.ts render     renders both arms and asserts their parity
//   node spikes/claude-bash-sandbox/trial.ts preflight  says whether a live session may run
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir, userInfo } from "node:os";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { createClaudeCodeAdapter } from "@churn/agents";
import { loadDefinition, type Source } from "@churn/definition";
import { renderStarter } from "../../packages/cli/src/onboard-starter.ts";
import { makeProject, startNetworkFixture, tasks, writeBrief, type Project, type Task } from "./fixtures.ts";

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

/** Reasons from the parent environment and from settings files. Names only, never values. */
function overrideProblems(): string[] {
  const reasons = Object.keys(process.env)
    .filter((name) => metered.test(name))
    .map((name) => `environment ${name}`);
  const managed = "/Library/Application Support/ClaudeCode";
  const preferences = "/Library/Managed Preferences";
  const plist = "com.anthropic.claudecode.plist";
  const claudeDir = join(homedir(), ".claude");
  const sources = {
    "managed settings file": join(managed, "managed-settings.json"),
    "managed settings directory": join(managed, "managed-settings.d"),
    "machine managed preferences": join(preferences, plist),
    "user managed preferences": join(preferences, userInfo().username, plist),
    "cached server-managed settings": join(claudeDir, "remote-settings.json"),
  };
  for (const [label, path] of Object.entries(sources)) if (mayExist(path)) reasons.push(`${label} present`);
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

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const mode = process.argv[2];
  if (mode === "render") await render();
  else if (mode === "preflight") {
    const result = await withScratch((project) => preflight(project, childEnv(project)));
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.error("usage: trial.ts render|preflight");
    process.exitCode = 2;
  }
}
