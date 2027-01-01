// `churn check`: the checks of a running attempt's task, asked for by its worker (ADR 0033).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createHcDriver } from "@churn/hc";
import { assertAttemptAdmitted } from "./admission.ts";
import { excerpt } from "./check-log.ts";
import {
  assertNamed, changedNamed, filesTree, passOrRun, pickFiles, readSelections, saveSelection,
} from "./checks.ts";
import { featureOf, isStopped, lock, openDb, orderOfAttempt, unfinishedAttempts } from "./db.ts";
import type { AttemptRecord } from "./start.ts";
import { pathsOfRun } from "./state.ts";
import { takeTurn } from "./test-line.ts";
import { TAIL_BYTES } from "./codex-check-progress.ts";

const TAIL_LINES = 20;

export class CheckedTree {
  private tree: string | undefined;
  private uncertain = false;
  add(tree: string, before?: string, after?: string) {
    if (before !== tree || after !== tree || (this.tree !== undefined && this.tree !== tree)) this.uncertain = true;
    this.tree = tree;
  }
  value() { return this.uncertain ? undefined : this.tree; }
}

export async function selectCheckedTree<T>(look: () => Promise<{ tree: string; picked: T }>, wait: () => Promise<void>, waits: (picked: T) => boolean) {
  let selection = await look();
  if (waits(selection.picked)) {
    await wait();
    selection = await look();
  }
  return selection;
}

export async function runWithCheckedTree<T>(checked: CheckedTree, tree: string, observe: () => string | undefined, run: () => Promise<T>): Promise<T> {
  const before = observe();
  const result = await run();
  checked.add(tree, before, observe());
  return result;
}

export async function runSelectedCheck<T, R>(
  checked: CheckedTree | undefined, look: () => Promise<{ tree: string; picked: T }>, wait: () => Promise<void>,
  waits: (picked: T) => boolean, observe: () => string | undefined,
  run: (selection: { tree: string; picked: T }) => Promise<R>,
) {
  const selection = await selectCheckedTree(look, wait, waits);
  return checked ? runWithCheckedTree(checked, selection.tree, observe, () => run(selection)) : run(selection);
}

export async function withCheckedTree<T>(checked: CheckedTree, run: () => Promise<T>, send: (message: { type: "checked-tree"; tree?: string }) => Promise<void>) {
  let completed = false;
  try {
    const result = await run();
    completed = true;
    return result;
  } finally {
    try { await send({ type: "checked-tree", tree: completed ? checked.value() : undefined }); } catch { /* Metadata must not change the verdict. */ }
  }
}

export async function forwardCheckOutput<T>(run: () => Promise<T>, send: (chunk: Buffer) => void): Promise<T> {
  const streams = [process.stdout, process.stderr];
  const writes = streams.map((stream) => stream.write);
  for (const [i, stream] of streams.entries()) {
    stream.write = ((chunk: any, ...args: any[]) => {
      if (Buffer.isBuffer(chunk)) { send(chunk); return true; }
      return (writes[i] as any).call(stream, chunk, ...args);
    }) as typeof stream.write;
  }
  try { return await run(); } finally {
    for (const [i, stream] of streams.entries()) stream.write = writes[i]!;
  }
}

export function boundedCheckOutput(send: (chunk: Buffer, done: () => void) => void) {
  let busy = false;
  let pending = Buffer.alloc(0);
  const flush = () => {
    if (busy || !pending.length) return;
    const chunk = pending;
    pending = Buffer.alloc(0);
    busy = true;
    try { send(chunk, () => { busy = false; flush(); }); } catch { busy = false; }
  };
  return (chunk: Buffer) => {
    pending = Buffer.from(chunk.length >= TAIL_BYTES ? chunk.subarray(-TAIL_BYTES) : Buffer.concat([pending, chunk]).subarray(-TAIL_BYTES));
    flush();
  };
}

export function reportCheckFailure(results: Awaited<ReturnType<typeof passOrRun>>, rest: string[], codex: boolean) {
  const failed = results.find((result) => !result.passed);
  if (!failed) return false;
  const mutationReason = "mutationReason" in failed && typeof failed.mutationReason === "string" ? failed.mutationReason : undefined;
  if (codex && mutationReason) console.log(mutationReason);
  const output = excerpt(failed.logPath, TAIL_LINES);
  if (output) console.log(output);
  if (rest.length) console.log(`not run: ${rest.join(", ")}`);
  return true;
}

export async function check(name?: string, files: string[] = []): Promise<void> {
  const { CHURN_ATTEMPT: runDir, CHURN_CHECK_ENV: checkEnv } = process.env;
  if (!runDir || !checkEnv) throw new Error("`churn check` works only inside an attempt");
  const record: AttemptRecord = JSON.parse(readFileSync(join(runDir, "attempt.json"), "utf8"));
  if (!record.checks.length) throw new Error("the task of this attempt has no checks");
  /** Such a check runs only when it is asked for with its files, which are not kept (ADR 0094). */
  const onlyNamed = (check: string) => record.changedOnly === true && check === "integration";
  const checks = record.checks.filter((check) =>
    name === undefined ? check.workerDefault !== false && !onlyNamed(check.name) : check.name === name,
  );
  if (name !== undefined && !checks.length) {
    throw new Error(`unknown check "${name}"; the checks of this task are: ${record.checks.map((c) => c.name).join(", ")}`);
  }
  if (files.length && !checks[0]!.runFiles) throw new Error(`${name} takes no files`);
  const changedOnly = name !== undefined && onlyNamed(name);
  if (changedOnly && !files.length) throw new Error(`name the files of ${name} that this order adds or changes`);
  const env: NodeJS.ProcessEnv = JSON.parse(checkEnv);
  delete env.NODE_CHANNEL_FD;
  delete env.NODE_CHANNEL_SERIALIZATION_MODE;
  await assertAttemptAdmitted(record);

  const paths = pathsOfRun(runDir);
  const db = openDb(paths.db);
  // Two calls at once would run the same check twice.
  const unlock = lock(join(runDir, "check.lock"));
  let turn: Awaited<ReturnType<typeof takeTurn>> | undefined;
  const checkedTree = new CheckedTree();
  const observe = () => {
    try { return filesTree(record.worktree, runDir); } catch { return undefined; }
  };
  try {
    await withCheckedTree(checkedTree, async () => {
    // Before anything runs, so that the attempt's end has the selection even when this call is cut off.
    if (name !== undefined && checks[0]!.runFiles && !changedOnly) {
      if (files.length) assertNamed(checks[0]!, record.worktree, filesTree(record.worktree, runDir), files);
      await saveSelection(runDir, name, files);
    }
    const selections = readSelections(runDir);
    for (const [i, check] of checks.entries()) {
      if (record.harness === "codex" && process.connected && process.send) {
        try { process.send({ type: "check-current", name: check.name }, () => {}); } catch { /* Progress is advisory. */ }
      }
      const wait = async () => {
        turn ??= await takeTurn(db, paths, { orderId: orderOfAttempt(db, record.id).orderId, repo: record.repo });
      };
      const look = async () => {
        const tree = filesTree(record.worktree, runDir);
        // A slice compares with its feature branch, so that it cannot name a sibling's files.
        const picked = changedOnly
          ? changedNamed(check, record.worktree,
            featureOf(db, orderOfAttempt(db, record.id).orderId)?.target ?? record.target!, tree, files)
          : check.runFiles && (await pickFiles(check, record, tree, selections.get(check.name) ?? []));
        return { tree, picked };
      };
      // Before the tree, which may change during the wait, and before the check's time limit starts.
      if (!record.layered && record.testLine && check.name !== "typecheck") await wait();
      // With layered checks only a `full` check waits, and the `integration` of an implementer, and not one without a
      // file to run.
      const waits = check.level === "full" || changedOnly || (record.integrating && check.name !== "typecheck");
      const { picked, results } = await runSelectedCheck(record.harness === "codex" ? checkedTree : undefined, look, wait,
        (picked) => !!record.layered && !!waits && (!picked || picked.length > 0), observe, async ({ tree, picked }) => {
      // By tree, so that a run on other files leaves the log of a recorded pass.
      const logDir = join(runDir, "checks", tree.slice(0, 7));
      const checkIn = record.harness === "claude-code" && record.commandCheckInMinutes !== undefined
        ? {
          minutes: record.commandCheckInMinutes,
          notify: async (elapsedMs: number, signal: AbortSignal) => {
            const current = () => {
              if (signal.aborted || isStopped(db, record.id)) return undefined;
              const attempt = unfinishedAttempts(db).find((row) => row.attemptId === record.id);
              return attempt?.runDir === runDir && attempt.terminal ? attempt : undefined;
            };
            const attempt = current();
            if (!attempt) return;
            const hc = createHcDriver();
            const close = () => { void hc.close(); };
            signal.addEventListener("abort", close, { once: true });
            const deadline = setTimeout(close, 5_000);
            try {
              const terminals = await hc.list({ "churn.state": paths.root, "churn.attempt": record.id });
              const terminal = terminals[0];
              if (terminals.length !== 1 || terminal?.address !== attempt.terminal || terminal.state !== "live" ||
                  terminal.status?.state !== "working" || current()?.terminal !== attempt.terminal) return;
              await hc.sendWhileWorking(terminal.address,
                `Check ${check.name} has been running for ${Math.round(elapsedMs / 1000)} seconds. Please see whether it is hung.`);
            } finally {
              clearTimeout(deadline);
              signal.removeEventListener("abort", close);
              await hc.close();
            }
          },
        } : undefined;
      const run = () => passOrRun(db, record.id, check, {
        worktree: record.worktree, runDir, tree, logDir, env, files: picked, quiet: !(record.harness === "codex" && process.connected),
        onStart: record.harness === "codex" && process.connected ? async (pid) => {
          await turn?.onStart(pid);
          if (process.connected && process.send) {
            try { process.send({ type: "check-executing" }, () => {}); } catch { /* Progress is advisory. */ }
          }
        } : turn?.onStart, checkIn,
      });
      const results = record.harness === "codex" && process.connected && process.send
        ? await forwardCheckOutput(run, boundedCheckOutput((chunk, done) => {
          process.send!({ type: "check-output", name: check.name, data: chunk.toString("base64") }, done);
        }))
        : await run();
      return { picked, results };
      });
      if (record.layered) {
        await turn?.release();
        turn = undefined;
      }
      // The files of one run share its verdict and log.
      const [ran, ...others] = results.filter((result) => result.ran);
      if (ran) {
        const verdict = ran.timedOut ? "timed out" : ran.passed ? "passed" : "failed";
        const on = picked ? ` on ${others.length + 1} files` : "";
        console.log(`${check.name} ${verdict}${on}, log ${ran.logPath}`);
      }
      const rest = checks.slice(i + 1).map((c) => c.name);
      if (!reportCheckFailure(results, rest, record.harness === "codex" && !!process.connected)) continue;
      process.exitCode = 1;
      break;
    }
    }, async (message) => {
      if (record.harness === "codex" && process.connected && process.send) {
        await new Promise<void>((resolve) => {
          try { process.send!(message, () => resolve()); } catch { resolve(); }
        });
      }
    });
  } finally {
    await turn?.release();
    unlock();
    db.close();
  }
}
