// The real hc, wt, and git, each in throwaway directories and a throwaway hc session.
// The stub agent stands in for a model.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import type { HcTerminal } from "@churn/contracts";
import { createHcDriver } from "@churn/hc";

export const cli = fileURLToPath(new URL("../src/main.ts", import.meta.url));

// A short root, because hc's socket path has a length limit.
export const root = realpathSync(mkdtempSync("/tmp/sfs-"));
// Nothing of the caller's hc terminal, factory directories, or worker mark may come along.
for (const name of Object.keys(process.env)) if (/^(HC_|SF_|XDG_)/.test(name)) delete process.env[name];
delete process.env.CHURN_TEST_FOREMAN_PI;
Object.assign(process.env, {
  HOME: join(root, "h"),
  HC_SESSION: `sfs${randomBytes(3).toString("hex")}`,
  CHURN_STATE_DIR: join(root, "state"),
  CHURN_CONFIG_DIR: join(root, "config"),
  // The stub agent has said everything by the time it exits.
  CHURN_LAST_STATUS_MS: "50",
  PATH: `${dirname(process.execPath)}${delimiter}${process.env.PATH}`,
});
export const { HOME, CHURN_STATE_DIR, CHURN_CONFIG_DIR } = process.env as Record<string, string>;
/** Holds the test repository's records: the database, `orders/`, `requests/`, and `merge/`. */
export const PROJECT_STATE_DIR = join(CHURN_STATE_DIR!, "projects", "t");
export const repo = join(root, "repo");
export const hc = createHcDriver();

/** The session made above, which the teardown keeps to whatever a test sets later. */
const session = process.env.HC_SESSION!;

/**
 * What the home holds under the session's name, such as the socket of its server, which a `churn` subprocess may have
 * started. Links are not followed.
 */
function sessionPaths(dir = HOME!): string[] {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  return entries.flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.name.includes(session)) return [path];
    return entry.isDirectory() ? sessionPaths(path) : [];
  });
}

const usedTerminals = () => sessionPaths().length > 0;

async function stopTerminals(driver: typeof hc) {
  try {
    for (const { address, state } of await driver.list({}, { all: true })) {
      if (state === "live") await driver.kill(address);
      await driver.rm(address);
    }
    await driver.close();
  } finally {
    // Only the server of this file's session.
    execFileSync("hc", ["server", "stop"], { stdio: "ignore", env: { ...process.env, HOME, HC_SESSION: session } });
    // So that what is there later is of a server started since.
    for (const path of sessionPaths()) rmSync(path, { recursive: true, force: true });
  }
}

after(async () => {
  try {
    try {
      // `hc` starts a server for whoever asks, so a file that used no terminal asks nothing. Closing starts nothing.
      if (usedTerminals()) await stopTerminals(hc);
      else await hc.close();
    } finally {
      await stopStragglers();
    }
    // A straggler may have started a server meanwhile.
    if (usedTerminals()) await stopTerminals(createHcDriver());
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
    throw error;
  }
}

/**
 * A detached `churn wake-run`, `merge-run`, `curate-run`, or `lead-run` outlives whatever started it, and would make the
 * database again while the root is removed. Each process of a test works inside the root, so one that does is stopped.
 */
async function stopStragglers() {
  // One scan of the whole table is slow, so the processes that it finds are awaited by their ids before the next one.
  await until(async () => {
    const { error, stdout } = spawnSync("lsof", ["-a", "-d", "cwd", "-Fpn"], { encoding: "utf8", maxBuffer: Infinity });
    if (error) throw error;
    let pid = 0;
    const found: number[] = [];
    for (const line of stdout.split("\n")) {
      if (line.startsWith("p")) pid = Number(line.slice(1));
      if (line.startsWith(`n${root}/`) && pid !== process.pid) found.push(pid);
    }
    for (const pid of found) {
      try {
        process.kill(pid, "SIGKILL");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
      }
    }
    if (found.length) await until(() => !found.some(alive), `the processes ${found.join(", ")} to end`);
    return !found.length;
  }, `the processes in ${root} to end`);
}

export const git = (dir: string, ...args: string[]) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim();

export const worker = (workerRole: string, extra = "") => `---
description: The ${workerRole} of the test factory.
workerRole: ${workerRole}
${extra}---
Do what the brief says.
`;

/** Makes the test repository with these files, and a user config. */
export function makeRepo(files: Record<string, string>) {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, name)), { recursive: true });
    writeFileSync(join(repo, name), text);
  }
  // The fake model may have made it.
  mkdirSync(HOME!, { recursive: true });
  mkdirSync(CHURN_CONFIG_DIR!);
  writeFileSync(join(HOME!, ".claude.json"), '{"projects":{}}');
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.name", "test");
  git(repo, "config", "user.email", "test@example.invalid");
  git(repo, "config", "commit.gpgsign", "false");
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", "factory");
  configure();
}

export function configure(extra = "") {
  // With a side, the account needs a sign-in for pi.
  const signIn = extra.startsWith("side:") ? join(root, "sign-in") : undefined;
  if (signIn) mkdirSync(signIn, { recursive: true });
  if (signIn) writeFileSync(join(signIn, "auth.json"), "{}");
  writeFileSync(join(CHURN_CONFIG_DIR!, "config.yaml"),
    `accounts:\n  personal: {${signIn ? ` piSignInDir: ${signIn} ` : ""}}\n  work: {}\n${extra}`);
}

export const churn = (args: string[], env: Record<string, string> = {}) =>
  spawnSync(process.execPath, [cli, ...args], { cwd: repo, env: { ...process.env, ...env }, encoding: "utf8" });

/** `churn start` on a brief that holds the stub's script. */
export function start(role: string, order: string, script: string) {
  const brief = join(root, `${order}.md`);
  writeFileSync(brief, `# Work on ${order}\n\nstub:\n${script}\n`);
  return churn(["start", role, "--brief", brief, "--order", order]);
}

export function started(role: string, order: string, script: string): { terminal: string; runDir: string } {
  const result = start(role, order, script);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

// These only catch a hang. A test outlasts one wait, so that a wait that hangs can say what it waited for.
export const WAIT_LIMIT_MS = 180_000;
export const TEST_LIMIT_MS = 300_000;

export async function until<T>(found: () => T | Promise<T>, what: string): Promise<Exclude<NonNullable<T>, false>> {
  for (const deadline = Date.now() + WAIT_LIMIT_MS;Date.now() < deadline; await sleep(50)) {
    const value = await found();
    if (value) return value as Exclude<NonNullable<T>, false>;
  }
  throw new Error(`timed out waiting for ${what}`);
}

export async function finished(address: string): Promise<HcTerminal> {
  return until(async () => {
    const terminal = await hc.get(address);
    return terminal?.state === "finished" && terminal;
  }, `${address} to finish`);
}

export const json = (runDir: string, name: string) => JSON.parse(readFileSync(join(runDir, name), "utf8"));
/** The processes whose command line names the run directory: the wrapper and the stub agent. */
export const processes = (runDir: string) => spawnSync("pgrep", ["-f", runDir], { encoding: "utf8" }).stdout.split("\n").filter(Boolean);
/**
 * Whether the agent of the run directory's attempt runs, by the process group that its wrapper records. Nothing of `src`
 * may load before the environment above is set.
 */
export const agentRunning = (runDir: string) => () => {
  // `<state>/orders/<slug>/attempts/<run>`
  const db = new DatabaseSync(join(runDir, "../../../../churn.sqlite"), { readOnly: true, timeout: 5_000 });
  try {
    const group = db.prepare("SELECT group_pid FROM attempts WHERE run_dir = ?").get(runDir)?.group_pid;
    return Boolean(group) && alive(Number(group));
  } finally {
    db.close();
  }
};
export const terminals = () => hc.list({}, { all: true });
