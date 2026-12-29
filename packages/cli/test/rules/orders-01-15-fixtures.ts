// For the rules orders-01 to orders-15: the station of `landing-16-30-fixtures.ts`, whose launched attempts here also run
// in their real wrapper to their end, and `churn` commands that run in this process.
import { landing } from "./landing-16-30-fixtures.ts";
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { dirname, join } from "node:path";
import type { AttemptRecord } from "../../src/start.ts";

const { doubles, exitCode, live, newPid, printed } = await import("./project.ts");
const { attempt } = await import("../../src/attempt.ts");
const { claimTask } = await import("../../src/db.ts");
const { wtDriver } = await import("@churn/wt");

type Landing = ReturnType<typeof landing>;

/** One line of a transcript. */
const line = (text: string, more: object = {}) => `${JSON.stringify({
  type: "assistant", timestamp: new Date().toISOString(), message: { id: text, content: [{ type: "text", text }] }, ...more,
})}\n`;
export const said = (text: string) => line(text);
/** The provider's own word that the allowance is used up. */
export const limitReached = line("You have hit your limit.", {
  isApiErrorMessage: true, error: "rate_limit", apiErrorStatus: 429,
  quotaLimits: { status: "rejected", rateLimitType: "five_hour", resetsAt: Math.floor(Date.now() / 1000) + 3600 },
});

export interface Agent {
  /** The transcript that it leaves, if any. */
  transcript?: string;
  /** It goes on until it is told to end. */
  hangs?: boolean;
  /** There is no such program. */
  missing?: boolean;
  /** The added and the deleted lines of the attempt's change, and those of a new file. */
  lines?: [added: number, deleted: number, untracked?: number];
  /** Git refuses the commit. */
  refusesCommit?: boolean;
  /** Changes what the wrapper reads of the launch. */
  edit?: (record: AttemptRecord) => void;
}

let agent: Agent = {};
let commits = 0;
let head = () => "";

function agentChild([, , transcript]: string[]) {
  const child = Object.assign(new EventEmitter(), { pid: newPid() });
  const exit = (code: number | null, signal: string | null) => {
    live.delete(child.pid);
    child.emit("exit", code, signal);
  };
  setImmediate(() => {
    if (agent.missing) {
      child.emit("error", Object.assign(new Error("spawn"), { code: "ENOENT", syscall: "spawn" }));
      return;
    }
    child.emit("spawn");
    setImmediate(() => {
      if (agent.transcript !== undefined) writeFileSync(transcript!, agent.transcript);
      if (!agent.hangs) return exit(0, null);
      doubles.signalled = (group) => {
        if (group === child.pid) setImmediate(() => exit(null, "SIGTERM"));
      };
    });
  });
  return child;
}

const UNTRACKED = "new.txt";

// Over the stand-ins of `landing-16-30-fixtures.ts`, which still take or refuse everything else.
const others = { ...childProcess } as Record<"spawn" | "execFileSync", (...args: any[]) => unknown>;
Object.assign(childProcess, {
  spawn: (file: string, args: string[], options: { stdio?: unknown }) =>
    options.stdio === "inherit" ? agentChild(args) : others.spawn(file, args, options),
  execFileSync(file: string, args: string[], options?: unknown) {
    const [added, deleted, untracked] = agent.lines ?? [1, 0];
    if (file === "git" && args.includes("--numstat")) return `${added}\t${deleted}\ta.txt\n`;
    if (file === "git" && args.includes("--others")) return untracked ? `${UNTRACKED}\0` : "";
    return others.execFileSync(file, args, options);
  },
});
syncBuiltinESMExports();

Object.assign(wtDriver, {
  // The branch already holds the change, so that its commit is the one that the checks read.
  commit: async () => {
    if (agent.refusesCommit) throw new Error("git refused the commit");
    commits++;
    return { head: head(), committed: true };
  },
} satisfies Partial<typeof wtDriver>);

/** The newest attempt, whose launch is in this run directory. */
function newest({ all, paths }: Landing) {
  const id = all("SELECT attempt_id FROM attempts ORDER BY rowid DESC LIMIT 1")[0]!.attempt_id as string;
  return { id, runDir: paths.attempt(id) };
}

/** Runs the wrapper of the newest attempt of `t/a`, whose worker is `acts`, and gives what it left. */
export async function wrapper(l: Landing, acts: Agent) {
  const { id, runDir } = newest(l);
  const file = join(runDir, "attempt.json");
  const record: AttemptRecord = JSON.parse(readFileSync(file, "utf8"));
  acts.edit?.(record);
  writeFileSync(file, JSON.stringify(record));
  const untracked = acts.lines?.[2];
  if (untracked) writeFileSync(join(l.git.worktree, UNTRACKED), "x\n".repeat(untracked));

  agent = acts;
  commits = 0;
  head = () => l.git.at("HEAD");
  l.git.ran = [];
  const signalled = doubles.signalled;
  // The wrapper listens until its process ends, which here is the process of the tests.
  const sources: [EventEmitter, string][] =
    [[process, "SIGHUP"], [process, "SIGTERM"], [process.stdout, "error"], [process.stderr, "error"]];
  const before = sources.map(([source, name]) => source.listeners(name));
  try {
    await exitCode(() => attempt(runDir));
  } finally {
    agent = {};
    doubles.signalled = signalled;
    sources.forEach(([source, name], i) => {
      for (const added of source.listeners(name)) {
        if (!before[i]!.includes(added)) source.removeListener(name, added as () => void);
      }
    });
  }
  const [row] = l.all(
    "SELECT result, tasks.state FROM attempts JOIN tasks USING (task_id) WHERE attempt_id = ?", id,
  );
  return {
    commits,
    result: row!.result as string,
    /** The state of its task. */
    task: row!.state as string,
    /** The checks that the wrapper itself ran. */
    ran: l.checks(),
    proofs: l.all("SELECT name FROM proofs WHERE attempt_id = ? ORDER BY name", id).map(({ name }) => name as string),
  };
}

/** The newest `attempt.json`. */
export function launched(l: Landing): AttemptRecord {
  return JSON.parse(readFileSync(join(newest(l).runDir, "attempt.json"), "utf8"));
}

/** Adds files to the project's `.factory/`. */
export function addToFactory(repo: string, files: Record<string, string>) {
  for (const [name, text] of Object.entries(files)) {
    const path = join(repo, ".factory", name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }
}

/** Queues the start of the order's task 1, as the foreman's claim does when every worker is busy. */
export function enqueue(made: Pick<Landing, "db" | "paths" | "settleAll">, orderId: string, eventId: string) {
  const claimed = claimTask(made.db, {
    orderId, n: 1, eventId, starterPid: process.pid, attempts: 3, workers: 0, minutes: { implementer: 1 },
    lastRunDir: () => 0, runDir: made.paths.attempt,
  });
  assert.deepEqual(claimed, { queued: true });
  made.settleAll(orderId);
}

let runs = 0;
/** Runs one `churn` command in this process, to its end, and gives its exit code and what it printed. */
export async function churn(...args: string[]): Promise<{ code: number; lines: string[] }> {
  const { argv } = process;
  process.argv = [process.execPath, "churn", ...args];
  printed.length = 0;
  try {
    // A new `main.ts` each time, on the same other modules.
    const code = await exitCode(() => import(`../../src/main.ts?run=${++runs}`));
    return { code, lines: [...printed] };
  } finally {
    process.argv = argv;
  }
}
