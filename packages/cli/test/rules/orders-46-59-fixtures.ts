// For the rules orders-46 to orders-59: the work order of `lanes-14-25-fixtures.ts`, with a note of the environment of
// each process that the runtime would have started, and an agent that lives on a clock which only the test moves.
import { doubles, live, newPid } from "./no-process.ts";
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { appendFileSync, readFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import type { TestContext } from "node:test";
import timers from "node:timers/promises";

// Read when the wrapper is loaded. The quiet interval itself keeps its real length.
process.env.CHURN_LAST_STATUS_MS = "1";
const { laned } = await import("./lanes-14-25-fixtures.ts");
const { exitCode, printed } = await import("./project.ts");
const { attempt } = await import("../../src/attempt.ts");

export type Laned = ReturnType<typeof laned>;
type Env = Record<string, string>;

/** What was started since `noting`: the environment of each, and what each run of pi was asked. */
export const noted = {
  commands: [] as { command: string; env: Env }[], checks: [] as Env[], agents: [] as Env[], prompts: [] as string[],
};

const POLL_MS = 1_000;

/** The agent of `watch`, its hc terminal, and the wait of the wrapper between two looks at the transcript. */
interface Watched {
  now: number; ended: boolean; events: PassThrough[]; seq: number;
  /** Ends the wait. Undefined until the wrapper waits. */
  poll?: () => void;
  waits: () => void;
  exit: (code: number | null, signal: NodeJS.Signals | null) => void;
}
let watched: Watched | undefined;

const terminal = { address: "t1", name: "worker", state: "live", labels: {}, status: null, turn: 0 };

function hcChild() {
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), kill() {} });
  child.kill = () => void child.stdout.end();
  const answers: Record<string, object> = {
    "terminal.list": { terminals: [] }, "terminal.get": terminal, "terminal.label": {},
    "events.subscribe": { seq: 0, terminals: [terminal] },
  };
  const calls = createInterface({ input: child.stdin });
  calls.on("line", (line) => {
    const { id, method } = JSON.parse(line);
    const result = answers[method];
    if (!result) throw new Error(`a rules test would have asked hc for ${method}`);
    if (method === "events.subscribe") watched!.events.push(child.stdout);
    // Never within the call that asks, when the driver does not read yet.
    setImmediate(() => child.stdout.writableEnded || child.stdout.write(`${JSON.stringify({ id, result })}\n`));
  });
  calls.on("close", () => child.stdout.end());
  return child;
}

function agentChild() {
  const child = Object.assign(new EventEmitter(), { pid: newPid() });
  const of = watched!;
  of.exit = (code, signal) => {
    if (of.ended) return;
    of.ended = true;
    live.delete(child.pid);
    of.waits();
    setImmediate(() => child.emit("exit", code, signal));
  };
  doubles.signalled = (group) => {
    if (group === child.pid) of.exit(null, "SIGTERM");
  };
  setImmediate(() => child.emit("spawn"));
  return child;
}

// Over the stand-ins of `lanes-14-25-fixtures.ts`, which still refuse everything else.
const others = { ...childProcess } as Record<"spawn", (...args: any[]) => unknown>;
const { setTimeout: sleep } = timers;
Object.assign(childProcess, {
  spawn(file: string, args: string[], options: { stdio?: unknown; env: Env }) {
    if (options.stdio === "inherit") noted.agents.push(options.env);
    else if (file === process.execPath) noted.commands.push({ command: args.slice(1).join(" "), env: options.env });
    else if (file === "sh") noted.checks.push(options.env);
    else if (file === "pi") noted.prompts.push(args.join("\n"));
    if (watched && file === "hc") return hcChild();
    if (watched && options.stdio === "inherit") return agentChild();
    return others.spawn(file, args, options);
  },
});
Object.assign(timers, {
  setTimeout(ms: number, value: unknown, options: { signal?: AbortSignal } = {}) {
    if (!watched || ms !== POLL_MS) return sleep(ms, value, options);
    const of = watched;
    return new Promise<void>((resolve, reject) => {
      options.signal?.addEventListener("abort", () => reject(options.signal!.reason), { once: true });
      of.poll = resolve;
      of.waits();
    });
  },
});
syncBuiltinESMExports();

/** `laned`, whose notes begin empty. */
export function noting(t: TestContext, ...given: Parameters<typeof laned> extends [any, ...infer Rest] ? Rest : never) {
  const made = laned(t, ...given);
  for (const list of Object.values(noted)) list.length = 0;
  doubles.signalled = () => {};
  return made;
}

/** One line of a transcript in which the agent says this. */
export const says = (text: string) => ({
  type: "assistant", timestamp: new Date().toISOString(), message: { id: text, content: [{ type: "text", text }] },
});
export const usesTool = {
  type: "assistant", message: { id: "tool", content: [{ type: "tool_use", id: "a", name: "Bash", input: { command: "ls" } }] },
};

/**
 * What happens to the agent: it writes a line, seconds pass, or hc shows this status of it. A boolean asserts whether the
 * wrapper has ended it.
 */
export type Step = object | number | "working" | "no status" | boolean;

/**
 * Runs the wrapper of a new implementer on a terminal of which hc shows no status. Its agent does `acts` and then exits,
 * unless the wrapper has ended it. Gives what the attempt has recorded.
 */
export async function watch(t: TestContext, l: Laned, acts: (does: (...steps: Step[]) => Promise<void>) => Promise<void>) {
  await l.station("implementer", ["typecheck"]);
  const id = l.all("SELECT attempt_id FROM attempts ORDER BY rowid DESC LIMIT 1")[0]!.attempt_id as string;
  const runDir = l.paths.attempt(id);
  const { transcriptPath } = JSON.parse(readFileSync(join(runDir, "attempt.json"), "utf8"));
  const of: Watched = { now: 0, ended: false, waits: () => {}, exit: () => {}, events: [], seq: 0 };
  /** Until the wrapper waits for its next look, or the agent has ended. */
  const idle = async () => {
    while (!of.poll && !of.ended) await new Promise<void>((resolve) => (of.waits = resolve));
  };
  const does = async (...steps: Step[]) => {
    for (const step of steps) {
      if (typeof step === "boolean") assert.equal(of.ended, step, printed.join("\n"));
      else if (typeof step === "object") appendFileSync(transcriptPath, `${JSON.stringify(step)}\n`);
      else if (typeof step === "string") {
        const status = step === "working" ? { state: step } : null;
        const params = { seq: ++of.seq, type: "status", terminal: "t1", data: { status } };
        for (const stream of of.events) stream.write(`${JSON.stringify({ method: "event", params })}\n`);
        // The wrapper reads it in this process, which takes no clock.
        for (let i = 0; i < 20; i++) await new Promise(setImmediate);
      } else {
        for (let i = 0; i < step && !of.ended; i++) {
          of.now += POLL_MS;
          const poll = of.poll!;
          of.poll = undefined;
          poll();
          await idle();
        }
      }
    }
  };

  watched = of;
  process.env.HC_TERMINAL_ID = terminal.address;
  // The wrapper listens until its process ends, which here is the process of the tests.
  const sources: EventEmitter[] = [process, process.stdout, process.stderr];
  const mocks = [
    t.mock.method(performance, "now", () => of.now), ...sources.map((source) => t.mock.method(source, "on", () => source)),
  ];
  try {
    const wrapper = exitCode(() => attempt(runDir));
    await idle();
    let byWrapper = false;
    let code: number;
    try {
      await acts(does);
      byWrapper = of.ended;
    } finally {
      // Also after a failure, so that no wrapper is left running.
      of.exit(0, null);
      code = await wrapper;
    }
    const [row] = l.all("SELECT result, outcome, summary, end_reason FROM attempts WHERE attempt_id = ?", id);
    const kept = JSON.parse(readFileSync(join(runDir, "attempt-result.json"), "utf8"));
    return { byWrapper, code, row: row!, kept };
  } finally {
    watched = undefined;
    delete process.env.HC_TERMINAL_ID;
    for (const { mock } of mocks) mock.restore();
    doubles.signalled = () => {};
  }
}
