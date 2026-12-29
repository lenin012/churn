// For the rules retries-01 to retries-12: a work order whose attempts end as a test says, and one whose wakes and wrappers
// really run, with stand-ins for hc, Git, `wt` and the agent.
import { exitCode, newPid, printed, project, live } from "./project.ts";
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import type { TestContext } from "node:test";
import { scriptedFindings } from "@churn/agents";
import { wtDriver } from "@churn/wt";
import { attempt } from "../../src/attempt.ts";
import {
  addReviewedTask, blockOrder, claimTask, createRequest, finishAttempt, type MergeFailure, nextEvent, recordMergeFailure,
  recordResult, reopenDelegated, setOneOrderFeature,
} from "../../src/db.ts";
import { wakeRun } from "../../src/wake.ts";

/** One file of a change, as `git diff` shows it. */
export interface FileChange {
  path: string;
  mode: string;
  blobs: [from: string, to: string];
  binary?: boolean;
  hunks: { at: number; neighbor: string; removed: string[]; added: string[] }[];
  /** Whether the last added line ends without a newline. */
  unended?: boolean;
}

/** What Git and `wt` say of the one worktree. */
export const worktree = {
  path: "",
  head: "",
  commits: 0,
  modified: [] as string[],
  untracked: [] as string[],
  change: [] as FileChange[],
};

/** The agent of the next wrapper: it reads its brief, may touch the worktree, and gives its last message, if any. */
let agent: (brief: string) => string | undefined = () => undefined;

/**
 * The flags of the diff that identifies a change. Without one of them, the identity would depend on Git's configuration,
 * or on lines that are not of the change. Another one, such as `--ignore-all-space`, could hide an edit.
 */
const identityFlags = [
  "--full-index", "--inter-hunk-context=0", "--no-color", "--no-ext-diff", "--no-renames", "--no-textconv",
  "--submodule=short", "--unified=0",
];

function identityDiff(args: string[]): string {
  assert.deepEqual(args.slice(-2), ["main...HEAD", "--"]);
  assert.deepEqual(args.slice(0, -2).sort(), identityFlags, "the flags of the diff that identifies a change");
  return diffText(worktree.change, false);
}

function diffText(change: FileChange[], context: boolean): string {
  return change.flatMap(({ path, mode, blobs, binary, hunks, unended }) => [
    `diff --git a/${path} b/${path}`,
    `index ${blobs[0]}..${blobs[1]} ${mode}`,
    ...(binary ? [`Binary files a/${path} and b/${path} differ`] : [
      `--- a/${path}`,
      `+++ b/${path}`,
      ...hunks.flatMap(({ at, neighbor, removed, added }) => [
        `@@ -${at},${removed.length} +${at},${added.length} @@ ${neighbor}`,
        ...(context ? [` ${neighbor}`] : []),
        ...removed.map((line) => `-${line}`),
        ...added.map((line) => `+${line}`),
      ]),
      ...(unended ? ["\\ No newline at end of file"] : []),
    ]),
  ]).map((line) => `${line}\n`).join("");
}

function git(args: string[]): string {
  const [, command, ...rest] = args.slice(args.indexOf("-C") + 1);
  if (command === "diff" && rest.some((arg) => arg.endsWith("...HEAD"))) return identityDiff(rest);
  // How many lines an attempt changed, and what a fix changed.
  if (command === "diff" || command === "ls-files" || command === "log") return "";
  // Where the branch left its target, for the changed files of a brief.
  if (command === "merge-base") return `${"0".repeat(40)}\n`;
  if (command === "rev-parse") return `${rest[0] === "HEAD" ? worktree.head : "tree"}\n`;
  if (command === "status") {
    // Without the flag, the owner's Git configuration may hide them.
    const untracked = rest.includes("--untracked-files=normal") ? worktree.untracked : [];
    return [...worktree.modified.map((path) => ` M ${path}\n`), ...untracked.map((path) => `?? ${path}\n`)].join("");
  }
  throw new Error(`a rules test would have run git ${args.join(" ")}`);
}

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

function agentChild([, brief, transcript]: string[]) {
  const child = Object.assign(new EventEmitter(), { pid: newPid() });
  setImmediate(() => {
    child.emit("spawn");
    setImmediate(() => {
      const said = agent(readFileSync(brief!, "utf8"));
      const text = said === undefined ? undefined : scriptedFindings(brief!, said);
      const entry = { type: "assistant", timestamp: new Date().toISOString(), message: { id: "m", content: [{ type: "text", text }] } };
      if (text !== undefined) writeFileSync(transcript!, `${JSON.stringify(entry)}\n`);
      live.delete(child.pid);
      child.emit("exit", 0, null);
    });
  });
  return child;
}

// Over the stand-ins of `no-process.ts`, which still refuse everything else.
const others = { ...childProcess } as Record<"spawn" | "execFileSync", (...args: any[]) => unknown>;
Object.assign(childProcess, {
  spawn(file: string, args: string[], options: { stdio?: unknown }) {
    if (file === "hc") return hcChild();
    return options.stdio === "inherit" ? agentChild(args) : others.spawn(file, args, options);
  },
  execFileSync(file: string, args: string[], options?: { encoding?: string }) {
    if (file !== "git" || args[2] === "worktree") return others.execFileSync(file, args, options);
    const text = git(args);
    return options?.encoding ? text : Buffer.from(text, "latin1");
  },
});
syncBuiltinESMExports();

const found = (branch: string) => ({ branch, path: worktree.path, head: worktree.head, dirty: false });
Object.assign(wtDriver, {
  ensure: async (_, branch) => found(branch),
  find: async (_, branch) => found(branch),
  unresolved: async () => undefined,
  rebase: async () => ({ status: "unchanged", head: worktree.head }),
  resolve: async (_, ref) => (ref === "HEAD" ? worktree.head : ref),
  diff: async () => diffText(worktree.change, true),
  commit: async () => {
    worktree.head = String(++worktree.commits).repeat(40).slice(0, 40);
    return { head: worktree.head, committed: true };
  },
} satisfies Partial<typeof wtDriver>);

export const reviewer = "reviewer";
export const fixer = "tester-fixer";
const roles = { reviewer, verifier: fixer };

type Kind = "standalone" | "whole" | "landing";

/** The work order `t/a`: a standalone one, the whole of a feature, or the one that lands a feature. */
export function records(t: TestContext, kind: Kind = "standalone") {
  const made = project(t);
  const { db, repo, direct, all, settleAll } = made;
  const { orderId, eventId } = made.order("a");
  const request = () => createRequest(db, { repo, text: "A feature." });
  if (kind === "whole") setOneOrderFeature(db, orderId, request(), roles);
  if (kind === "landing") {
    db.prepare(
      `INSERT INTO features (request_id, repo, title, target, brief, created_at, landing_order_id)
       VALUES (?, ?, 'F', 'feature/f', '{}', 'now', ?)`,
    ).run(request(), repo, orderId);
  }
  /** Runs an attempt of the role, in its waiting task or a new one, and gives the event of its end. */
  const run = (role: string, { outcome = "done", passed = true, summary = "", change }:
    { outcome?: string; passed?: boolean; summary?: string; change?: string } = {}) => {
    const id = direct("a", role);
    recordResult(db, id, { result: "reported", outcome, summary, changedLines: 1, endedAt: new Date().toISOString() });
    finishAttempt(db, id, passed, undefined, change);
    return `ended:${id}`;
  };
  return {
    ...made, orderId, eventId, run,
    review: (outcome: string, summary = "f") => run(reviewer, { outcome, summary, change: "c" }),
    /** Asks for a task of the role on the event, as the foreman does. */
    ask: (role: string, eventId: string) =>
      addReviewedTask(db, orderId, { role, brief: "b", checks: [] }, { reviewRole: reviewer, verifyRole: fixer, eventId }),
    mergeFails(failure: MergeFailure) {
      assert.equal(recordMergeFailure(db, orderId, failure, 99), true);
      return all("SELECT event_id FROM events ORDER BY rowid DESC LIMIT 1")[0]!.event_id as string;
    },
    /** An input that a grant gave, which is not the owner's word. */
    delegated() {
      settleAll(orderId);
      blockOrder(db, orderId, "stuck");
      return reopenDelegated(db, orderId, "Go on.", "grant")!;
    },
  };
}

export const failures = {
  check: { cause: "check", commit: "c", checks: [{ name: "unit", logPath: "/log" }] },
  conflict: { cause: "conflict", files: ["a.txt"] },
  review: { cause: "review" },
} satisfies Record<string, MergeFailure>;

const stage = (worker: string, to: unknown) => ({ worker, prompt: "Do it.", to });
/** `factory.yaml`, as JSON, which is YAML too. */
const factoryYaml = JSON.stringify({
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
    limits: { attempts: 2 },
    checks: { typecheck: { run: "true" } },
  },
  blueprint: {
    worker: "foreman",
    start: { to: "work" },
    stages: {
      work: stage("implementer", "review"),
      review: stage(reviewer, [
        { stage: "work", when: "Changes.", "x-churn": { outcomes: ["changes_requested"] } },
        { stage: "fix", when: "Approved.", "x-churn": { outcomes: ["approve"] } },
      ]),
      fix: { ...stage(fixer, "end"), "x-churn": { checks: ["typecheck"] } },
    },
  },
});

/** `records` whose wakes launch workers, and whose wrappers run them. */
export function station(t: TestContext, kind: Kind = "standalone") {
  const made = records(t, kind);
  const { db, dir, repo, paths, orderId, ask, all } = made;
  const files = {
    "factory.yaml": factoryYaml,
    ...Object.fromEntries([["implementer", "implement"], [reviewer, "review"], [fixer, "verify"]].map(([name, role]) =>
      [`workers/${name}/worker.md`, `---\ndescription: The ${name}.\nworkerRole: ${role}\n---\nDo what the brief says.\n`])),
  };
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, ".factory", name)), { recursive: true });
    writeFileSync(join(repo, ".factory", name), text);
  }
  Object.assign(worktree, {
    path: join(dir, "repo.a"), head: "f".repeat(40), commits: 0, modified: [], untracked: [],
    change: [{ path: "a.txt", mode: "100644", blobs: ["1", "2"], hunks: [{ at: 1, neighbor: "n", removed: [], added: ["a"] }] }],
  });
  mkdirSync(worktree.path);

  const wake = async () => assert.equal(await exitCode(() => wakeRun(orderId)), 0, printed.join("\n"));
  return {
    ...made, wake,
    /**
     * Starts the role on the newest event, in a new task or again in task `retry`, and runs it to its end. `says` is its
     * last message. Gives the attempt, the brief that the agent read, and the exit code of the wrapper.
     */
    async worker(role: string, says: string | undefined, { retry, during = () => {} }: { retry?: number; during?: () => void } = {}) {
      const { eventId } = nextEvent(db, orderId)!;
      const task = retry === undefined ? ask(role, eventId) : { n: retry };
      assert.ok("n" in task, JSON.stringify(task));
      if (role === fixer) db.prepare(`UPDATE tasks SET checks = '["typecheck"]' WHERE n = ?`).run(task.n);
      const claimed = claimTask(db, {
        orderId, n: task.n, eventId, starterPid: newPid(), attempts: 2, workers: 1, minutes: { [role]: 1 },
        lastRunDir: () => 0, runDir: paths.attempt,
      });
      assert.ok("attemptId" in claimed, JSON.stringify(claimed));
      const id = claimed.attemptId;
      await wake();
      assert.equal(all("SELECT terminal FROM attempts WHERE attempt_id = ?", id)[0]!.terminal, "t1", printed.join("\n"));

      let brief = "";
      agent = (text) => {
        brief = text;
        during();
        return says;
      };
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
      return { id, brief, code };
    },
  };
}
