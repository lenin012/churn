// The real daemon, hc, wt, and git, each in throwaway directories and a throwaway hc session.
// The stub agent stands in for a model.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { userInfo } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { after, before } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import type { Command, CommandResult, HcTerminal, ItemResponse, WorkItem } from "@sf/contracts";
import { createHcDriver } from "@sf/hc";
import { statePaths } from "@sf/journal";

const cli = fileURLToPath(new URL("../packages/cli/src/main.ts", import.meta.url));
const ownerDirs = [".config/software-factories", ".local/state/software-factories"].map((dir) => join(userInfo().homedir, dir));

export async function until<T>(found: () => T | Promise<T>, what: string, ms = 30_000, every = 20): Promise<Exclude<NonNullable<T>, false>> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await found();
    if (value) return value as Exclude<NonNullable<T>, false>;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await sleep(every);
  }
}

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  await new Promise((done) => server.close(done));
  return port;
}

/** Every terminal that was ever created in the session, removed ones too. */
export const created: HcTerminal[] = [];

export interface Suite {
  root: string;
  env: NodeJS.ProcessEnv;
  hc: ReturnType<typeof createHcDriver>;
}

/** One per test file: a short temp root (hc's socket path has a length limit), a temp HOME, and an hc session. */
export function suite(): Suite {
  const root = realpathSync(mkdtempSync("/tmp/sfe-"));
  const home = join(root, "h");
  mkdirSync(home);
  const session = `e2e${randomBytes(3).toString("hex")}`;
  // Nothing of the caller's hc terminal, factory directories, or worker mark may come along.
  for (const name of Object.keys(process.env)) if (/^(HC_|SF_|XDG_)/.test(name)) delete process.env[name];
  Object.assign(process.env, {
    HOME: home,
    HC_SESSION: session,
    PATH: `${dirname(process.execPath)}${delimiter}${process.env.PATH}`,
  });
  const env = { PATH: process.env.PATH, HOME: home, HC_SESSION: session };
  const hc = createHcDriver();
  const events = new AbortController();
  const ownerBefore = ownerDirs.map(existsSync);

  before(async () => {
    assert.deepEqual(await hc.list({}, { all: true }), [], "the hc session is not a new one");
    const stream = hc.events({}, events.signal)[Symbol.asyncIterator]();
    await stream.next();
    void (async () => {
      for (let next = await stream.next(); !next.done; next = await stream.next()) {
        if (next.value.type === "changed" && next.value.change === "created") created.push(next.value.terminal);
      }
    })();
  });

  after(async () => {
    for (const daemon of daemons) daemon.kill("SIGKILL");
    events.abort();
    for (const { address, state } of await hc.list({}, { all: true })) {
      if (state === "live") await hc.kill(address);
      await hc.rm(address);
    }
    await hc.close();
    // HC_SESSION is the one made above, so this stops only the server this file started.
    execFileSync("hc", ["server", "stop"], { env, stdio: "ignore" });
    rmSync(root, { recursive: true, force: true });
    assert.deepEqual(ownerDirs.map(existsSync), ownerBefore, "the owner's directories changed");
  });

  return { root, env, hc };
}

const daemons = new Set<ChildProcess>();

const factory = (id: string) => `schemaVersion: "0.2.0"
name: e2e
description: A factory for end-to-end tests.
codeForges: [github]
repositories:
  - owner: example
    name: e2e
workerDefaults:
  harness:
    type: stub
    model: none
  runner: local
x-sf:
  id: ${id}
  account: personal
  merge:
    policy: manual
    target: main
  checks:
    good:
      run: "sleep 1; ! grep -qs bad a.txt"
      timeoutMinutes: 1
blueprint:
  worker: foreman
  start:
    to: plan
  stages:
    plan:
      worker: planner
      prompt: Plan the work.
      to: implement
    implement:
      worker: implementer
      prompt: Do the work.
      x-sf:
        checks: [good]
      to: review
    review:
      worker: reviewer
      prompt: Review the work.
      gates:
        merge_approval:
          when: The reviewer approved.
          prompt: Merge this into main?
          outputs: "'merge' or 'revise'."
          x-sf:
            openOn: [approve]
            answers: [merge, revise]
      to:
        - stage: implement
          when: Changes are needed.
          x-sf:
            outcomes: [changes_requested, revise]
        - stage: merge
          when: The owner answered merge.
          x-sf:
            outcomes: [merge]
    merge:
      worker: foreman
      prompt: Merge the branch.
      x-sf:
        action: merge
      to: end
`;

const role = (workerRole: string, access: "read" | "write") => `---
description: The ${workerRole} of the test factory.
workerRole: ${workerRole}
x-sf:
  permissions:
    access: ${access}
---
Do what the brief says.
`;

/** A work item's body: the stub's script for each run. Later entries are per attempt. */
export function scripts(changes: Record<string, string[]> = {}): string {
  const all: Record<string, string[]> = {
    plan: ["sleep 1", "report done The plan."],
    implement: ["sleep 1", "write a.txt good", "report done Wrote a.txt."],
    review: ["sleep 1", "report approve Looks right."],
    ...changes,
  };
  return Object.entries(all)
    .map(([run, lines]) => `stub ${run}:\n${lines.join("\n")}`)
    .join("\n");
}

/** A registered checkout with its own state, config, port, and daemon. */
export async function world({ root, env: base }: Suite) {
  const dir = mkdtempSync(join(root, "w-"));
  const [repo, state, config] = [join(dir, "repo"), join(dir, "state"), join(dir, "config")];
  const env: NodeJS.ProcessEnv = { ...base, SF_STATE_DIR: state, SF_CONFIG_DIR: config };
  const paths = statePaths(env);

  const files = {
    ".factory/factory.yaml": factory("e2e"),
    ".factory/runners/local.yaml": "description: This machine.\nplatform:\n  os: macos\n  arch: aarch64\nsetupCommands:\n  - sleep 1\n",
    ".factory/workers/foreman/worker.md": "---\ndescription: The foreman.\nworkerRole: foreman\n---\nTalk.\n",
    ".factory/workers/planner/worker.md": role("spec", "read"),
    ".factory/workers/implementer/worker.md": role("implement", "write"),
    ".factory/workers/reviewer/worker.md": role("review", "read"),
    "README.md": "test\n",
  };
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, name)), { recursive: true });
    writeFileSync(join(repo, name), text);
  }
  mkdirSync(config);

  const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { env, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.name", "e2e");
  git("config", "user.email", "e2e@example.invalid");
  git("config", "commit.gpgsign", "false");
  git("add", ".");
  git("commit", "-q", "-m", "factory");
  const base_ = git("rev-parse", "HEAD");

  const port = await freePort();
  const configure = (extra = "") =>
    writeFileSync(join(config, "config.yaml"), `port: ${port}\naccounts:\n  personal: {}\n  work: {}\nfactories:\n  - path: ${repo}\n${extra}`);
  configure();

  const sf = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { env, cwd: repo, encoding: "utf8" });

  let daemon: ChildProcess;
  let log = "";

  async function start() {
    const child = spawn(process.execPath, [cli, "daemon", "run"], { env, cwd: dir });
    daemon = child;
    daemons.add(child);
    let output = "";
    for (const stream of [child.stdout!, child.stderr!]) {
      stream.on("data", (chunk) => {
        output += chunk;
        log += chunk;
      });
    }
    await until(() => output.includes("listens on") || child.exitCode !== null, "the daemon to listen");
    assert.match(output, /listens on/);
  }

  async function stop(signal: NodeJS.Signals = "SIGTERM") {
    if (daemon.exitCode === null && daemon.signalCode === null) {
      const exit = new Promise((done) => daemon.once("close", done));
      daemon.kill(signal);
      await exit;
    }
    daemons.delete(daemon);
  }

  async function request(path: string, body?: unknown): Promise<Response> {
    const token = readFileSync(paths.token, "utf8").trim();
    return fetch(`http://127.0.0.1:${port}${path}`, {
      headers: { authorization: `Bearer ${token}` },
      ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }),
    });
  }

  async function get<T>(path: string): Promise<T> {
    const response = await request(path);
    assert.equal(response.status, 200, path);
    return (await response.json()) as T;
  }

  const execute = async (command: Command, id: string = randomUUID()) =>
    (await (await request("/api/commands", { id, command })).json()) as CommandResult;

  const item = async (id = "e2e-1") => (await get<ItemResponse>(`/api/items/${id}`)).item;

  async function create(body: string, title = "Write a file"): Promise<string> {
    const result = await execute({ type: "work.create", factory: "e2e", title, body });
    assert.ok(result.ok, JSON.stringify(result));
    return result.item!;
  }

  /** Waits for the item, and fails at once if it is blocked instead. */
  async function reach(status: WorkItem["status"], id = "e2e-1"): Promise<WorkItem> {
    return until(async () => {
      const found = await item(id);
      if (found.status === status) return found;
      assert.notEqual(found.status, "blocked", `${id}: ${JSON.stringify(found.attention)}`);
      return undefined;
    }, `${id} to be ${status}`);
  }

  async function answer(answer: string, id = "e2e-1", commandId: string = randomUUID()): Promise<CommandResult> {
    const { attention } = await item(id);
    assert.equal(attention?.kind, "gate");
    return execute({ type: "gate.answer", item: id, key: attention.key, answer }, commandId);
  }

  /** Applies the definition with the real CLI and starts the daemon. */
  async function open() {
    await start();
    const applied = sf("apply");
    assert.equal(applied.status, 0, applied.stderr);
  }

  /** Commits on the default branch since the factory was committed. */
  const landed = () => git("log", "--format=%B%x00", `${base_}..main`).split("\0").map((message) => message.trim()).filter(Boolean);

  const terminals = () => created.filter((terminal) => terminal.labels["sf.state"] === state);
  const brief = (runId: string) => readFileSync(paths.brief(runId), "utf8");

  /** After the item is merged: no terminal, worktree, branch, or process of it remains. */
  async function nothingLeft(hc: Suite["hc"]) {
    await until(async () => (await hc.list({ "sf.state": state }, { all: true })).length === 0, "the terminals to be removed", 5_000);
    assert.equal(git("worktree", "list", "--porcelain").match(/^worktree /gm)!.length, 1);
    assert.equal(git("branch", "--list", "sf/*"), "");
    assert.deepEqual(readdirSync(dir).sort(), ["config", "repo", "state"]);
    assert.equal(git("status", "--porcelain"), "");
    await stop();
    await until(() => spawnSync("pgrep", ["-f", dir]).status === 1, "the processes to end", 5_000);
  }

  return {
    dir, repo, state, env, paths, git, configure, sf, start, stop, open, request, get, execute, item, create, reach, answer, landed,
    terminals, brief, nothingLeft,
    base: base_,
    log: () => log,
    daemonAlive: () => daemon.exitCode === null && daemon.signalCode === null,
  };
}

export type World = Awaited<ReturnType<typeof world>>;
