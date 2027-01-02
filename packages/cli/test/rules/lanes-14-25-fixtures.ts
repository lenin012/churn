// For the rules lanes-14 to lanes-25: the work order of `landing-16-30-fixtures.ts`, whose repository is kept in memory,
// with stand-ins for the model of the curator, the agent of a wrapper, and an hc that takes a terminal.
import { foreman, landing } from "./landing-16-30-fixtures.ts";
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdirSync, readdirSync, readFileSync, writeFileSync, writeSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { dirname, join, relative } from "node:path";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import type { TestContext } from "node:test";
import type { CuratorContext } from "../../src/curator.ts";

type Call = (tool: string, params: object) => Promise<string>;

/** What the curator's model does with its real tools. `parameters` are those of `propose_order`. */
let model: (call: Call, context: CuratorContext, parameters: any) => Promise<unknown>;
/** What the agent of the next wrapper does before it reports that it is done. */
let agent = () => {};

function hcChild() {
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), kill() {} });
  const calls = createInterface({ input: child.stdin });
  calls.on("line", (line) => {
    const { id, method } = JSON.parse(line);
    if (method !== "terminal.list" && method !== "terminal.run") throw new Error(`a rules test would have asked hc for ${method}`);
    const result = method === "terminal.list" ? { terminals: [] } : { address: "t1" };
    child.stdout.write(`${JSON.stringify({ id, result })}\n`);
  });
  calls.on("close", () => child.stdout.end());
  return child;
}

function curatorChild({ env, stdio }: { env: Record<string, string>; stdio: [string, number, string] }) {
  const child = Object.assign(new EventEmitter(), { stderr: new PassThrough(), kill() {} });
  const message = { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "Done." }] };
  writeSync(stdio[1], `${JSON.stringify({ type: "message_end", message })}\n`);
  const run = async () => {
    const tools = new Map<string, any>();
    process.env.CHURN_CURATOR = env.CHURN_CURATOR;
    try {
      curatorTools({ registerTool: (tool: any) => void tools.set(tool.name, tool), on: () => {} } as any);
    } finally {
      delete process.env.CHURN_CURATOR;
    }
    const call: Call = async (tool, params) => (await tools.get(tool).execute("call", params)).content[0].text;
    await model(call, JSON.parse(env.CHURN_CURATOR!), tools.get("propose_order").parameters);
  };
  run().then(() => child.emit("close", 0, null), (error) => child.emit("error", error));
  return child;
}

function agentChild([, , transcript]: string[]) {
  const child = Object.assign(new EventEmitter(), { pid: newPid() });
  setImmediate(() => {
    child.emit("spawn");
    setImmediate(() => {
      agent();
      const content = [{ type: "text", text: "Did it.\n\nOUTCOME: done" }];
      const entry = { type: "assistant", timestamp: new Date().toISOString(), message: { id: "m", content } };
      writeFileSync(transcript!, `${JSON.stringify(entry)}\n`);
      live.delete(child.pid);
      child.emit("exit", 0, null);
    });
  });
  return child;
}

// Over the stand-ins of `landing-16-30-fixtures.ts`, which still refuse everything else.
const others = { ...childProcess } as Record<"spawn", (...args: any[]) => unknown>;
Object.assign(childProcess, {
  spawn(file: string, args: string[], options: any) {
    if (file === "hc") return hcChild();
    if (file === "pi" && options.env.CHURN_CURATOR) return curatorChild(options);
    return options.stdio === "inherit" ? agentChild(args) : others.spawn(file, args, options);
  },
});
syncBuiltinESMExports();

const { exitCode, live, newPid, printed } = await import("./project.ts");
const {
  addInput, addTask, claimTask, createRequest, finishAttempt, finishRequest, pendingOwnerGate, recordResult, requestById,
  requestEntries, setBaseCommit, setHeadCommit,
} = await import("../../src/db.ts");
const { attempt } = await import("../../src/attempt.ts");
const { curateRun } = await import("../../src/curate.ts");
const { default: curatorTools } = await import("../../src/curator.ts");
const { changeId } = await import("../../src/review.ts");
const { wtDriver } = await import("@churn/wt");

type Factory = Parameters<typeof landing>[1];
type Options = Parameters<typeof landing>[2];

const write = (path: string, text: string) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};

/** `landing`, whose order can also be launched, and whose requests the curator can work on. */
export function laned(t: TestContext, factory: Factory = {}, options: Options = {}) {
  const made = landing(t, factory, options);
  const { db, repo, paths, orderId, git, all } = made;

  const inMemory = git.git.bind(git);
  git.git = (args) => {
    if (args.includes("check-ignore")) throw Object.assign(new Error("not ignored"), { status: 1 });
    if (!args.includes("--exclude-standard")) return inMemory(args);
    // The files of the checkout, or those that an attempt left untracked, of which there are none.
    if (!args.includes("--cached")) return "";
    return readdirSync(repo, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => relative(repo, join(entry.parentPath, entry.name))).join("\0");
  };
  wtDriver.commit = async () => ({ head: git.at("churn/a"), committed: true });

  const newest = () => all("SELECT attempt_id FROM attempts ORDER BY rowid DESC LIMIT 1")[0]!.attempt_id as string;
  return {
    ...made,
    /** Writes a file of the factory in the checkout. */
    declare: (name: string, text: string) => write(join(repo, ".factory", name), text),
    /** Ends an attempt that was launched, as its wrapper does. A review is of the change as it is now. */
    end(id: string, outcome = "done") {
      recordResult(db, id, { result: "reported", outcome, changedLines: 1, endedAt: new Date().toISOString() });
      finishAttempt(db, id, true, undefined, outcome === "done" ? undefined : changeId(git.worktree, "main"));
    },
    /** Runs a task that passes and commits nothing. */
    idle(role = "builder") {
      const id = made.direct("a", role);
      for (const set of [setBaseCommit, setHeadCommit]) set(db, id, git.at("HEAD"));
      this.end(id);
    },
    /** The wake, in which the foreman starts this role. Gives the attempt and the brief of its worker. */
    async starts(role: string) {
      foreman.acts = (_, eventId) => {
        const n = addTask(db, orderId, { role, brief: "The brief.", checks: [] });
        const claimed = claimTask(db, {
          orderId, n, eventId, starterPid: process.pid, attempts: 2, workers: 1, minutes: { [role]: 1 },
          lastRunDir: () => 0, runDir: paths.attempt,
        });
        assert.ok("attemptId" in claimed, JSON.stringify(claimed));
      };
      await made.wake().finally(() => (foreman.acts = () => {}));
      const id = newest();
      assert.ok(id.includes(`/${role}/`), printed.join("\n"));
      return { id, brief: readFileSync(join(paths.attempt(id), "brief.md"), "utf8") };
    },
    /** Works, gets an approving review, and wakes the order, which then waits at its owner gate. */
    async toGate() {
      made.work([], "builder");
      made.settleAll(orderId);
      made.review();
      await made.wake();
      assert.ok(pendingOwnerGate(db, orderId), printed.join("\n"));
    },
    /** The owner's reply with the gate's own code. */
    answer(word: "ship" | "redo", directions = "") {
      const { code } = pendingOwnerGate(db, orderId)!;
      return addInput(db, orderId, `${word} ${code}\n${directions}`);
    },
    /** Runs the wrapper of a new attempt of the role, whose agent does `acts` and reports that it is done. */
    async wrapped(role: string, acts: () => void) {
      await made.station(role, []);
      const id = newest();
      agent = acts;
      // The wrapper listens until its process ends, which here is the process of the tests.
      const sources: [EventEmitter, string][] =
        [[process, "SIGHUP"], [process, "SIGTERM"], [process.stdout, "error"], [process.stderr, "error"]];
      const before = sources.map(([source, name]) => source.listeners(name));
      const code = await exitCode(() => attempt(paths.attempt(id)));
      sources.forEach(([source, name], i) => {
        for (const added of source.listeners(name)) {
          if (!before[i]!.includes(added)) source.removeListener(name, added as () => void);
        }
      });
      const [event] = all("SELECT payload FROM events WHERE event_id = ?", `ended:${id}`);
      const [task] = all("SELECT state FROM tasks JOIN attempts USING (task_id) WHERE attempt_id = ?", id);
      return { code, task: task!.state, error: JSON.parse(event!.payload as string).error as string | undefined };
    },
    /** Runs the curator on a request, with this model. */
    async curated(requestId: string, acts: typeof model) {
      model = acts;
      await exitCode(() => curateRun(requestId));
      return { state: requestById(db, requestId).state, entry: requestEntries(db, requestId).at(-1) as any };
    },
    request: (text: string, origin: "owner" | "external" = "owner") => createRequest(db, { repo, text, origin }),
    /** A request whose draft waits for Hand in. */
    drafted(result: Parameters<typeof finishRequest>[2]) {
      const requestId = createRequest(db, { repo, text: "A request." });
      finishRequest(db, requestId, result);
      return requestId;
    },
  };
}
