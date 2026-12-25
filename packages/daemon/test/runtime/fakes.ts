import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import {
  HcError,
  type AgentAdapter,
  type CheckRecord,
  type Engine,
  type FactoryDefinition,
  type HcDriver,
  type HcEvent,
  type HcRunRequest,
  type HcTerminal,
  type MergeResult,
  type Role,
  type RunRequest,
  type WorkItem,
  type WtDriver,
  type Worktree,
} from "@sf/contracts";
import { saveDefinition, writeFileAtomic } from "@sf/journal";
import { createContext, createEffects, type Timing } from "../../src/runtime/index.ts";

export class FakeHc implements HcDriver {
  terminals = new Map<string, HcTerminal>();
  requests: HcRunRequest[] = [];
  typed: string[] = [];
  pressed: string[][] = [];
  killed: string[] = [];
  screen = "the screen";
  /** Called once per `run`; throwing "disconnected" after `start` is true leaves the terminal. */
  disconnect?: { started: boolean };
  onRun: (terminal: HcTerminal) => void = () => {};
  onKeys: (terminal: HcTerminal) => void = () => {};
  onSend: () => void = () => {};
  /** The next kill ends the program, and the connection drops before the reply. */
  killDisconnects = false;
  private listeners = new Set<(event: HcEvent) => void>();
  private last = 0;

  async run(request: HcRunRequest) {
    const disconnect = this.disconnect;
    delete this.disconnect;
    if (disconnect && !disconnect.started) throw new HcError("disconnected", "gone");
    if ([...this.terminals.values()].some((t) => t.name === request.name)) throw new HcError("name_taken", request.name);
    this.requests.push(request);
    const terminal: HcTerminal = {
      address: `t${++this.last}`,
      name: request.name,
      labels: request.labels,
      cwd: request.cwd,
      state: "live",
      status: null,
      turn: 0,
      exit_code: null,
      signal: null,
      reason: null,
      created_ms: Date.now(),
      finished_ms: null,
    };
    this.terminals.set(terminal.address, terminal);
    this.emit({ type: "changed", terminal, change: "created" });
    this.onRun(terminal);
    if (disconnect) throw new HcError("disconnected", "gone");
    return terminal;
  }

  set(address: string, patch: Partial<HcTerminal>, change = "status") {
    const terminal = { ...this.terminals.get(address)!, ...patch };
    this.terminals.set(address, terminal);
    this.emit({ type: "changed", terminal, change });
  }
  status(address: string, state: "idle" | "working" | "done" | "blocked" | "error", turn?: number, kind?: string) {
    this.set(address, { status: { state, ...(kind ? { kind } : {}) }, ...(turn === undefined ? {} : { turn }) });
  }
  finish(address: string, exitCode: number | null = 0, reason = "exited") {
    const patch = { state: "finished" as const, status: null, exit_code: exitCode, reason, finished_ms: Date.now() };
    this.set(address, patch, "finished");
  }
  emit(event: HcEvent) {
    for (const listener of this.listeners) listener(event);
  }

  async list(labels: Record<string, string>, options: { all?: boolean } = {}) {
    return [...this.terminals.values()].filter(
      (t) => (options.all || t.state === "live") && Object.entries(labels).every(([k, v]) => t.labels[k] === v),
    );
  }
  async get(address: string) {
    return this.terminals.get(address);
  }
  async read() {
    return this.screen;
  }
  async sendWhileWorking(address: string, text: string) {
    if (this.terminals.get(address)?.status?.state !== "working") throw new HcError("status_mismatch", "not working");
    this.onSend();
    this.typed.push(text);
    return { turn: 1 };
  }
  async keys(address: string, keys: string[]) {
    // hc presses only after the program has been quiet.
    await sleep(10);
    this.pressed.push(keys);
    this.onKeys(this.terminals.get(address)!);
  }
  async interrupt() {
    return { outcome: "interrupted" };
  }
  async kill(address: string) {
    this.killed.push(address);
    if (this.terminals.get(address)!.state === "live") this.finish(address, null, "killed");
    if (this.killDisconnects) {
      this.killDisconnects = false;
      throw new HcError("disconnected", "gone");
    }
  }
  async rm(address: string) {
    this.terminals.delete(address);
  }
  async *events(labels: Record<string, string>, signal: AbortSignal) {
    const matches = (t: HcTerminal) => Object.entries(labels).every(([k, v]) => t.labels[k] === v);
    const pending: HcEvent[] = [{ type: "snapshot", terminals: [...this.terminals.values()].filter(matches) }];
    let wake = () => {};
    const listener = (event: HcEvent) => {
      if (event.type === "changed" && !matches(event.terminal)) return;
      pending.push(event);
      wake();
    };
    this.listeners.add(listener);
    signal.addEventListener("abort", () => wake());
    while (!signal.aborted) {
      if (pending.length) yield pending.shift()!;
      else await new Promise<void>((resolve) => (wake = resolve));
    }
    this.listeners.delete(listener);
  }
  async close() {}
}

export class FakeWt implements WtDriver {
  worktrees = new Map<string, Worktree>();
  hookRuns = 0;
  hookFails = false;
  branchKept = false;
  changed: string[] = [];
  /** Commits the target holds. */
  landed = new Set<string>();
  merges = 0;
  mergeResult: MergeResult = { status: "merged", targetHead: "squashed" };
  /** The target has commits that the next rebase puts the branch on. */
  targetMoved = false;
  conflicts: string[] = [];
  /** Paths that others landed: they show when a branch is compared with anything but the target. */
  upstream: string[] = [];
  /** The message of each commit, per worktree path. */
  commits = new Map<string, string[]>();
  /** The message of each commit that landed. */
  landedMessages: string[] = [];
  private root: string;
  constructor(root: string) {
    this.root = root;
  }

  async ensure(_repo: string, branch: string, base: string) {
    const existing = this.worktrees.get(branch);
    if (existing) return existing;
    const path = join(this.root, branch.replaceAll("/", "-"));
    mkdirSync(path, { recursive: true });
    const worktree = { branch, path, head: base, dirty: false };
    this.worktrees.set(branch, worktree);
    this.hookRuns++;
    if (this.hookFails) {
      this.hookFails = false;
      throw new Error("pre-start failed");
    }
    return worktree;
  }
  async find(_repo: string, branch: string) {
    return this.worktrees.get(branch);
  }
  private at(path: string) {
    return [...this.worktrees.values()].find((w) => w.path === path)!;
  }
  async commit(worktree: string, message: string) {
    const found = this.at(worktree);
    this.commits.set(worktree, [...(this.commits.get(worktree) ?? []), message]);
    found.head = `${found.branch}-work`;
    return { head: found.head, committed: true };
  }
  async rebase(worktree: string) {
    if (this.conflicts.length > 0) return { status: "conflict" as const, files: this.conflicts };
    const found = this.at(worktree);
    const before = found.head;
    // A head the target holds is fast-forwarded to the target's.
    if (this.landed.has(before)) found.head = [...this.landed].at(-1)!;
    else if (this.targetMoved) found.head = `${before}-rebased`;
    this.targetMoved = false;
    return { status: found.head === before ? ("unchanged" as const) : ("rebased" as const), head: found.head };
  }
  async merge(_repo: string, branch: string, _target: string, message: string) {
    this.merges++;
    if (this.mergeResult.status === "merged") {
      const worktree = this.worktrees.get(branch)!;
      const commits = this.commits.get(worktree.path) ?? [];
      // Several commits are squashed under `message`; one is fast-forwarded and keeps its own.
      this.landedMessages.push(commits.length === 1 ? commits[0]! : message);
      this.landed.add(worktree.head).add(this.mergeResult.targetHead);
      worktree.head = this.mergeResult.targetHead;
    }
    return this.mergeResult;
  }
  async remove(_repo: string, branch: string) {
    const worktree = this.worktrees.get(branch);
    if (worktree?.dirty) throw new Error("the worktree is dirty");
    // wt keeps a branch whose head the default branch does not hold.
    const unmerged = worktree !== undefined && worktree.head !== "base" && !this.landed.has(worktree.head);
    if (this.branchKept || unmerged) return { removed: true, branchKept: true };
    this.worktrees.delete(branch);
    return { removed: Boolean(worktree), branchKept: false };
  }
  async resolve() {
    return [...this.landed].at(-1) ?? "base";
  }
  async isAncestor(_repo: string, ancestor: string) {
    return this.landed.has(ancestor);
  }
  async changedPaths(_worktree: string, base: string) {
    return base === "main" ? this.changed : [...this.changed, ...this.upstream];
  }
  async diff(_worktree: string, base: string) {
    return base === "main" ? "the diff" : "the diff with upstream changes";
  }
}

export const adapter: AgentAdapter = {
  harness: "stub",
  async prepare({ sessionId, runDir }) {
    return { argv: ["agent", sessionId], env: { SF_STATE_DIR: "from-adapter" }, transcriptPath: join(runDir, "t.jsonl") };
  },
  async direction(path) {
    return { todos: [], lastMessage: path, recentTools: [], denied: [] };
  },
  async isTrusted() {
    return undefined;
  },
};

const role = (name: string, secrets: string[] = []): Role => ({
  name,
  kind: "implement",
  instructions: "",
  harness: { type: "stub", model: "none" },
  guidance: [],
  secrets,
  permissions: { access: "write", unlisted: "deny", allow: [], deny: [] },
  mcpServers: {},
  skills: [],
  setupCommands: [],
});

export const definition: FactoryDefinition = {
  id: "sf",
  name: "Software factories",
  account: "work",
  repository: { owner: "o", name: "r" },
  merge: { policy: "auto", target: "main" },
  limits: { workers: 3, attempts: 3 },
  protectedPaths: [".github/", "*.lock", "/docs/adr/**"],
  checks: { test: { run: "npm test", timeoutMinutes: 1, required: true } },
  roles: { implementer: role("implementer", ["npm-token", "other"]) },
  foreman: "implementer",
  start: "implement",
  stages: {
    implement: {
      name: "implement",
      action: "work",
      role: "implementer",
      prompt: "Do it.",
      checks: ["test"],
      attempts: 3,
      to: [{ to: "land", outcomes: ["done"] }],
    },
    land: {
      name: "land",
      action: "merge",
      role: "implementer",
      prompt: "",
      checks: [],
      attempts: 3,
      to: [{ to: "end", outcomes: ["done"] }],
    },
  },
  suites: {},
};

export const HASH = "hash1";
export const SECRET = "s3cr3t-value";

export function tempRoot(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sf-runtime-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

/** Temp state, config, and checkout, with fake drivers. */
export async function world(t: TestContext, options: { root?: string; timing?: Partial<Timing>; trees?: string } = {}) {
  const root = options.root ?? tempRoot(t);
  const env = { SF_STATE_DIR: join(root, "state"), SF_CONFIG_DIR: join(root, "config"), NPM_TOKEN: SECRET };
  const repo = join(root, "repo");
  mkdirSync(join(repo, ".factory"), { recursive: true });
  writeFileSync(join(repo, ".factory/factory.yaml"), "name: Software factories\nx-sf:\n  id: sf\n");
  mkdirSync(env.SF_CONFIG_DIR, { recursive: true });
  writeFileSync(
    join(env.SF_CONFIG_DIR, "config.yaml"),
    `factories:\n  - path: ${repo}\naccounts:\n  work: {}\n  personal: {}\n${options.trees ?? ""}` +
      `secrets:\n  npm-token:\n    env: NPM_TOKEN\n  other:\n    env: NPM_TOKEN\n`,
  );
  const hc = new FakeHc();
  const wt = new FakeWt(join(root, "worktrees"));
  const logged: string[] = [];
  const context = createContext({
    env,
    hc,
    wt,
    adapters: [adapter],
    treeOf: async () => "tree",
    log: (message) => logged.push(message),
    timing: { noReportMs: 30, notStartedMs: 60_000, compareMs: 600_000, keysWaitMs: 120, directionMs: 15, ...options.timing },
  });
  await saveDefinition(context.paths, HASH, definition);
  const { calls, engine, items } = fakeEngine();
  const effects = createEffects(context, () => engine);
  return { root, repo, env, hc, wt, context, effects, engine, calls, items, logged };
}

export type World = Awaited<ReturnType<typeof world>>;

function fakeEngine() {
  const calls: unknown[][] = [];
  const items = new Map<string, WorkItem>();
  const fake: Partial<Engine> = {
    factories: async () => [{ id: "sf", applied: HASH }],
    items: async () => [...items.values()],
    item: async (id) => items.get(id),
    signalRun: async (item, signal) => void calls.push(["signalRun", item, signal]),
    signalCheck: async (item, signal) => void calls.push(["signalCheck", item, signal]),
    noteWorker: async (item, run, prompt) => void calls.push(["noteWorker", item, run, prompt]),
    resume: () => void calls.push(["resume"]),
  };
  return { calls, items, engine: fake as Engine };
}

/** A running item whose first run has not been launched. */
export async function newItem(w: World, patch: Partial<WorkItem> = {}): Promise<WorkItem> {
  const worktree = (await w.wt.ensure(w.repo, "sf/sf-1-thing", "base")).path;
  const item: WorkItem = {
    id: "sf-1",
    factory: "sf",
    definition: HASH,
    title: "Thing",
    body: "Do the thing.",
    status: "running",
    stage: "implement",
    branch: "sf/sf-1-thing",
    base: "base",
    worktree,
    head: "base",
    tries: { implement: 1 },
    runs: [
      {
        id: "sf-1/implement/1",
        stage: "implement",
        attempt: 1,
        role: "implementer",
        launch: 1,
        sessionId: "00000000-0000-5000-8000-000000000000",
        startedAt: new Date().toISOString(),
      },
    ],
    checks: [],
    controlSeq: 0,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...patch,
  };
  w.items.set(item.id, item);
  return item;
}

export const runRequest = (item: WorkItem, launch = 1): RunRequest => ({
  item,
  runId: "sf-1/implement/1",
  stage: "implement",
  attempt: 1,
  launch,
  message: "start",
  sessionId: item.runs[0]!.sessionId,
});

/** Starts the worker and records it on the item, as the engine does. */
export async function launch(w: World, item: WorkItem) {
  const started = await w.effects.ensureRun(runRequest(item));
  Object.assign(item.runs[0]!, started);
  return started.terminal.address;
}

export async function startCheck(w: World, item: WorkItem, round = 1) {
  const check: CheckRecord = {
    id: `sf-1/checks/${round}/test`,
    check: "test",
    commit: "base",
    required: true,
    status: "running",
    logPath: "",
    startedAt: new Date().toISOString(),
  };
  item.checks.push(check);
  item.status = "checking";
  await w.effects.ensureCheck({ item, id: check.id, line: "npm test", timeoutMinutes: 1 });
  return [...w.hc.terminals.values()].at(-1)!.address;
}

export const report = (w: World, runId: string, outcome = "done") =>
  writeFileAtomic(w.context.paths.result(runId), JSON.stringify({ runId, outcome, text: "Did it." }));

export async function until(condition: () => unknown, ms = 5_000) {
  const deadline = Date.now() + ms;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${condition}`);
    await sleep(5);
  }
}
