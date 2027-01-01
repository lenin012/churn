// For the rules allowance-11 to allowance-20: a factory with workers on Claude Code, whose wakes, starts and wrappers
// really run, with stand-ins for hc, Git, `wt`, the usage probe and the agent.
import { exitCode, live, newPid, printed, project } from "./project.ts";
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { basename, dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import type { TestContext } from "node:test";
import { promisify } from "node:util";
import type { AllowanceHold } from "@churn/contracts";
import { wtDriver } from "@churn/wt";
import { createWtStandIn } from "@churn/wt/test-support";
import { attempt } from "../../src/attempt.ts";
import { addTask, claimTask, orderHistory } from "../../src/db.ts";
import type { AttemptRecord } from "../../src/start.ts";
import { wakeRun } from "../../src/wake.ts";

interface Terminal {
  address: string;
  name: string;
  state: "live";
  labels: Record<string, string>;
}

/** What the stand-ins say and saw. `station` starts it anew. */
export const world = {
  /** Whether each worktree has uncommitted changes. */
  dirty: false,
  /** The targets that a worktree was rebased onto. */
  rebases: [] as string[],
  /** The directory of each question to the provider. */
  probes: [] as string[],
  /** The attempts whose worker hc was asked to run. */
  launched: [] as string[],
  terminals: [] as Terminal[],
  /** Called each time that hc is asked for its terminals. */
  listed: () => {},
};

const head = "f".repeat(40);

/** Any other command, such as a stash, a reset or a commit, fails the test. */
function git(args: string[]): string {
  const command = args[args.indexOf("-C") + 2]!;
  if (["diff", "ls-files", "log"].includes(command)) return "";
  throw new Error(`a rules test would have run git ${args.join(" ")}`);
}

function hcAnswer(method: string, params: any) {
  if (method === "terminal.list") {
    world.listed();
    const labels = Object.entries(params.labels ?? {});
    return { terminals: world.terminals.filter((terminal) => labels.every(([name, value]) => terminal.labels[name] === value)) };
  }
  if (method !== "terminal.run") throw new Error(`a rules test would have asked hc for ${method}`);
  world.launched.push(params.labels["churn.attempt"]);
  const terminal: Terminal = { address: `t${world.launched.length}`, name: params.name, state: "live", labels: params.labels };
  world.terminals.push(terminal);
  return terminal;
}

function hcChild() {
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), kill() {} });
  const calls = createInterface({ input: child.stdin });
  calls.on("line", (line) => {
    const { id, method, params } = JSON.parse(line);
    child.stdout.write(`${JSON.stringify({ id, result: hcAnswer(method, params) })}\n`);
  });
  calls.on("close", () => child.stdout.end());
  return child;
}

/** The agent of the next wrapper, whatever its harness. */
let agent = (_record: AttemptRecord) => {};

function agentChild({ CHURN_ATTEMPT: runDir }: Record<string, string>) {
  const child = Object.assign(new EventEmitter(), { pid: newPid() });
  setImmediate(() => {
    child.emit("spawn");
    setImmediate(() => {
      agent(JSON.parse(readFileSync(join(runDir!, "attempt.json"), "utf8")));
      live.delete(child.pid);
      child.emit("exit", 0, null);
    });
  });
  return child;
}

// Over the stand-ins of `no-process.ts`, which still refuse everything else.
const others = { ...childProcess } as Record<"spawn" | "execFile" | "execFileSync", (...args: any[]) => unknown>;
Object.assign(childProcess, {
  spawn(file: string, args: string[], options: { stdio?: unknown; env: Record<string, string> }) {
    if (file === "hc") return hcChild();
    return options.stdio === "inherit" ? agentChild(options.env) : others.spawn(file, args, options);
  },
  execFile: Object.assign((...args: unknown[]) => others.execFile(...args), {
    /** The usage probe is noted and fails, as a process does, so it gives no reading. */
    [promisify.custom](file: string, ...rest: any[]) {
      if (file !== "claude") return promisify(others.execFile)(file, ...rest);
      world.probes.push(rest[1].cwd);
      return Object.assign(Promise.reject(new Error("no usage")), { child: { stdin: null } });
    },
  }),
  execFileSync(file: string, args: string[], options?: { encoding?: string }) {
    if (file !== "git" || args[2] === "worktree") return others.execFileSync(file, args, options);
    const text = git(args);
    return options?.encoding ? text : Buffer.from(text);
  },
});
syncBuiltinESMExports();

const on = (type: string, model: string) => `harness:\n  type: ${type}\n  model: ${model}\n`;
const worker = (role: string, harness: string) =>
  `---\ndescription: A worker of the test factory.\nworkerRole: ${role}\n${harness}---\nDo what the brief says.\n`;

/** `factory.yaml`, as JSON, which is YAML too. */
const factoryYaml = (workers: number) => JSON.stringify({
  schemaVersion: "0.2.0",
  name: "test",
  description: "A factory for tests.",
  codeForges: ["github"],
  repositories: [{ owner: "example", name: "test" }],
  workerDefaults: { harness: { type: "stub", model: "none" } },
  "x-churn": {
    id: "t",
    account: "personal",
    merge: { target: "main" },
    limits: { attempts: 2, workers },
    checks: { typecheck: { run: "true" } },
  },
  blueprint: {
    worker: "foreman",
    start: { to: "plan" },
    stages: {
      plan: { worker: "planner", prompt: "Plan.", to: "work" },
      work: { worker: "implementer", prompt: "Do the work.", to: "more", "x-churn": { checks: ["typecheck"] } },
      more: { worker: "stubbed", prompt: "Do more.", to: "end" },
    },
  },
});

process.env.RULES_TEST_TOKEN = "a token";
const gateway = { env: { ANTHROPIC_BASE_URL: "https://gateway.example.invalid" }, secretEnv: { ANTHROPIC_AUTH_TOKEN: "G" } };

export const resetSeconds = Math.floor(Date.now() / 1000) + 3600;
export const resetsAt = new Date(resetSeconds * 1000).toISOString();
export const rejection = { window: "session", resetsAt } as const;

/** One line of a transcript. */
const line = (text: string, more: object = {}) => `${JSON.stringify({
  type: "assistant", timestamp: new Date().toISOString(), message: { id: text, content: [{ type: "text", text }] }, ...more,
})}\n`;
export const said = (text: string) => line(text);
/** An API error, and with `quota` the provider's own rejection. */
export const apiError = (quota?: object) =>
  line("You have hit your limit.", { isApiErrorMessage: true, error: "rate_limit", apiErrorStatus: 429, ...quota });
export const limitReached = apiError({
  quotaLimits: { status: "rejected", rateLimitType: "five_hour", resetsAt: resetSeconds },
});

/** The percentages used that a reading of the allowance gives; the ones of a model are of its own window. */
export interface Used {
  session?: number;
  opus?: number;
  sonnet?: number;
}

/**
 * A project whose `implementer` runs on Claude Code with Sonnet, `planner` with Opus, and `stubbed` without Claude. Its
 * allowance is open.
 */
export function station(t: TestContext, { side, workers = 3 }: { side?: "personal" | "work"; workers?: number } = {}) {
  const made = project(t);
  const { db, dir, repo, paths, all, order, settleAll } = made;
  Object.assign(world, { dirty: false, rebases: [], probes: [], launched: [], terminals: [], listed: () => {} });
  const standIn = createWtStandIn({ repo, head, path: (branch) => join(dirname(repo), `repo.${basename(branch)}`) });
  const previous = { ensure: wtDriver.ensure, find: wtDriver.find, unresolved: wtDriver.unresolved, rebase: wtDriver.rebase, resolve: wtDriver.resolve };
  Object.assign(wtDriver, {
    async ensure(repository, branch, base, settings) {
      standIn.seedBranch(base);
      const tree = await standIn.driver.ensure(repository, branch, base, settings);
      mkdirSync(tree.path, { recursive: true });
      return { ...tree, dirty: world.dirty };
    },
    async find(repository, branch) {
      const tree = await standIn.driver.find(repository, branch) ?? await standIn.driver.ensure(repository, branch, "main");
      mkdirSync(tree.path, { recursive: true });
      return { ...tree, dirty: world.dirty };
    },
    unresolved: standIn.driver.unresolved,
    async rebase(path, target) {
      world.rebases.push(target);
      standIn.seedBranch(target);
      return standIn.driver.rebase(path, target);
    },
    async resolve(repository, ref) { return await standIn.driver.resolve(repository, ref) ?? ref; },
  } satisfies Partial<typeof wtDriver>);
  t.after(() => { Object.assign(wtDriver, previous); });
  const files = {
    "factory.yaml": factoryYaml(workers),
    "workers/implementer/worker.md": worker("custom", on("claude-code", "sonnet")),
    "workers/planner/worker.md": worker("custom", on("claude-code", "opus")),
    "workers/stubbed/worker.md": worker("custom", on("stub", "none")),
  };
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, ".factory", name)), { recursive: true });
    writeFileSync(join(repo, ".factory", name), text);
  }
  if (side) {
    // The foreman of an installation with a side needs a sign-in, which is only looked for.
    const piSignInDir = join(dir, "pi");
    mkdirSync(piSignInDir);
    writeFileSync(join(piSignInDir, "auth.json"), "{}");
    writeFileSync(join(dir, "config", "config.yaml"), JSON.stringify({
      side,
      factories: [{ path: repo }],
      trees: [{ path: dir, accounts: ["personal"] }],
      accounts: { personal: side === "work" ? gateway : { piSignInDir } },
      secrets: { G: { env: "RULES_TEST_TOKEN" } },
    }));
  }

  const allowanceFile = join(paths.top, "allowance.json");
  /** Puts a reading in the cache, taken `age` ms ago, so that a fresh one is not asked for again. */
  const allowance = ({ session = 10, opus = 10, sonnet = 10 }: Used = {}, age = 0) => {
    const readAt = new Date(Date.now() - age).toISOString();
    const row = (window: string, model: string | null, usedPercent: number) => ({ window, model, usedPercent, resetsAt });
    const windows = [
      row("session", null, session), row("weekly_all", null, 10),
      row("weekly_scoped", "Opus", opus), row("weekly_scoped", "Sonnet", sonnet),
    ];
    const personal = { probe: { startedAt: readAt, endedAt: readAt }, reading: { readAt, windows }, holds: [] };
    writeFileSync(allowanceFile, JSON.stringify({ version: 1, claude: { personal } }));
  };
  allowance();

  const minutes = { implementer: 1, planner: 1, stubbed: 1 };
  let queuedOrders = 0;
  /** Queues the start of task 1 for the event, behind every start that is queued already, and settles the events. */
  const queue = (orderId: string, eventId: string) => {
    const claimed = claimTask(db, {
      orderId, n: 1, note: "mind the note", eventId, starterPid: process.pid, attempts: 2, workers: 0, minutes,
      lastRunDir: () => 0, runDir: paths.attempt,
    });
    assert.deepEqual(claimed, { queued: true });
    db.prepare("UPDATE queued_starts SET queued_at = ? WHERE order_id = ?")
      .run(new Date(Date.UTC(2026, 0, 1) + ++queuedOrders * 1000).toISOString(), orderId);
    settleAll(orderId);
  };
  const handed = (slug: string, role = "implementer") => {
    const { orderId, eventId } = order(slug);
    addTask(db, orderId, { role, brief: "The brief.", checks: ["typecheck"] });
    return { orderId, eventId };
  };
  const runDirOf = (id: string) => all("SELECT run_dir FROM attempts WHERE attempt_id = ?", id)[0]!.run_dir as string;
  const wrapperGone = (id: string) => {
    world.terminals = world.terminals.filter((terminal) => terminal.labels["churn.attempt"] !== id);
  };
  const record = (id: string): AttemptRecord => JSON.parse(readFileSync(join(runDirOf(id), "attempt.json"), "utf8"));
  const writes = ({ transcriptPath }: AttemptRecord, transcript: string) => {
    mkdirSync(dirname(transcriptPath!), { recursive: true });
    writeFileSync(transcriptPath!, transcript);
  };
  const wake = async (orderId: string) => assert.equal(await exitCode(() => wakeRun(orderId)), 0, printed.join("\n"));

  return {
    ...made, allowance, allowanceFile, queue, handed, runDirOf, record, wake,
    /** An order that the foreman has decided on: its only task waits in the queue. */
    enqueue(slug: string, role?: string) {
      const made = handed(slug, role);
      queue(made.orderId, made.eventId);
      return made;
    },
    /** Wakes the order, whose queued start must launch a worker, and gives its attempt. */
    async launch(orderId: string) {
      const before = world.launched.length;
      await wake(orderId);
      assert.equal(world.launched.length, before + 1, printed.join("\n"));
      return world.launched.at(-1)!;
    },
    /** Runs the wrapper of a launched attempt, whose agent leaves this transcript. Gives the wrapper's exit code. */
    async wrapper(id: string, transcript: string, during = () => {}) {
      agent = (record) => {
        writes(record, transcript);
        during();
      };
      // The wrapper listens until its process ends, which here is the process of the tests.
      const sources: [EventEmitter, string][] =
        [[process, "SIGHUP"], [process, "SIGTERM"], [process.stdout, "error"], [process.stderr, "error"]];
      const before = sources.map(([source, name]) => source.listeners(name));
      // hc runs it in the worktree, where its account must be allowed.
      const cwd = process.cwd();
      process.chdir(record(id).worktree);
      const code = await exitCode(() => attempt(runDirOf(id))).finally(() => process.chdir(cwd));
      sources.forEach(([source, name], i) => {
        for (const added of source.listeners(name)) {
          if (!before[i]!.includes(added)) source.removeListener(name, added as () => void);
        }
      });
      wrapperGone(id);
      return code;
    },
    /** Leaves the attempt as a wrapper does that is killed once its agent has written this transcript. */
    killed(id: string, transcript: string) {
      writes(record(id), transcript);
      wrapperGone(id);
    },
    brief: (id: string) => readFileSync(join(runDirOf(id), "brief.md"), "utf8"),
    /** The holds in the cache, without the time since when. */
    holds: () =>
      (JSON.parse(readFileSync(allowanceFile, "utf8")).claude.personal.holds as AllowanceHold[])
        .map(({ window, model, until }) => ({ window, model, until })),
    queueRows: () => all("SELECT order_id, n, note, event_id, queued_at FROM queued_starts ORDER BY queued_at"),
    attemptsOf: (orderId: string) =>
      all("SELECT attempt_id, event_id, result, allowance FROM attempts WHERE order_id = ? ORDER BY rowid", orderId),
    /** The attempts that task 1 has used up. */
    used: (orderId: string) => orderHistory(db, orderId).tasks[0]!.used,
  };
}
