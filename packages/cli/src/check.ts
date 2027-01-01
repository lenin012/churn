// `churn check`: the checks of a running attempt's task, asked for by its worker (ADR 0033), or those of a trial of a
// skill evaluation, which record nothing.
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { createHcDriver } from "@churn/hc";
import { assertAttemptAdmitted } from "./admission.ts";
import { excerpt } from "./check-log.ts";
import {
  assertNamed, changedNamed, type Check, filesSince, filesTree, guardedRunCheck, logName, passOrRun, pickFiles,
  readSelections, saveSelection,
} from "./checks.ts";
import {
  featureOf, isolatedRunLive, isStopped, lock, openDb, openDbForReading, orderOfAttempt, unfinishedAttempts,
} from "./db.ts";
import type { AttemptRecord } from "./start.ts";
import { pathsForNew, pathsOfRun } from "./state.ts";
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

export function reportCheckFailure(results: { passed: boolean; logPath: string; mutationReason?: string }[], rest: string[], codex: boolean, sink: (text: string) => void = console.log) {
  const failed = results.find((result) => !result.passed);
  if (!failed) return false;
  if (codex && failed.mutationReason) sink(failed.mutationReason);
  const output = excerpt(failed.logPath, TAIL_LINES);
  if (output) sink(output);
  if (rest.length) sink(`not run: ${rest.join(", ")}`);
  return true;
}

/** What a Codex worker's action server is told about a check. Each message is advisory, and only such a worker has any. */
function codexMessages(harness: string | undefined) {
  const connected = () => harness === "codex" && !!process.connected && !!process.send;
  const tell = (message: object) => {
    if (!connected()) return;
    try { process.send!(message, () => {}); } catch { /* Progress is advisory. */ }
  };
  return {
    connected,
    current: (name: string) => tell({ type: "check-current", name }),
    executing: () => tell({ type: "check-executing" }),
    output: (name: string) => connected() ? boundedCheckOutput((chunk, done) => {
      process.send!({ type: "check-output", name, data: chunk.toString("base64") }, done);
    }) : undefined,
    checkedTree: async (message: { type: "checked-tree"; tree?: string }) => {
      if (!connected()) return;
      await new Promise<void>((resolve) => {
        try { process.send!(message, () => resolve()); } catch { resolve(); }
      });
    },
  };
}

/** What `churn check` needs in a trial of a skill evaluation, which has no attempt record. */
export type TrialChecks = Pick<AttemptRecord,
  "id" | "repo" | "worktree" | "base" | "account" | "homeCommit" | "harness" | "checks" | "layered" | "testLine"> & {
  factory: string;
  /** The checks that the role may ask for by name. */
  names: "any" | string[];
};

export const trialChecksPath = (runDir: string) => join(runDir, "trial-checks.json");

function readTrialChecks(runDir: string): TrialChecks {
  const invalid = "the checks of this trial are invalid";
  let trial: TrialChecks | null;
  try {
    trial = JSON.parse(readFileSync(trialChecksPath(runDir), "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new Error("this worker has no checks");
    throw new Error(invalid);
  }
  let checkout: string | undefined;
  try { checkout = join(realpathSync(runDir), "checkout"); } catch { /* Then no worktree is its checkout. */ }
  if (!checkout || trial?.worktree !== checkout || !Array.isArray(trial.checks)) throw new Error(invalid);
  return trial;
}

/**
 * The checks of a trial's worker, run in its own checkout. They are diagnostics: nothing is written to the database, no
 * pass is kept and no turn is taken in the test line. Returns whether all that ran passed.
 */
export async function trialCheck(
  runDir: string, checkEnv: string, name: string | undefined, files: string[], execute = guardedRunCheck,
): Promise<boolean> {
  const trial = readTrialChecks(runDir);
  const checks = trial.checks.filter((check) =>
    name === undefined ? check.workerDefault !== false : check.name === name);
  if (name !== undefined) {
    if (!checks.length) {
      throw new Error(`unknown check "${name}"; the checks of this trial are: ${trial.checks.map((c) => c.name).join(", ")}`);
    }
    if (trial.names !== "any" && !trial.names.includes(name)) throw new Error(`this role may not name the check "${name}"`);
  }
  if (!checks.length) throw new Error("a bare `churn check` selects no check of this trial");
  if (files.length && !checks[0]!.runFiles) throw new Error(`${name} takes no files`);
  await assertAttemptAdmitted(trial);
  const env: NodeJS.ProcessEnv = JSON.parse(checkEnv);
  delete env.NODE_CHANNEL_FD;
  delete env.NODE_CHANNEL_SERIALIZATION_MODE;

  const unlock = lock(join(runDir, "check.lock"));
  try {
    let live = false;
    try {
      const db = openDbForReading(pathsForNew(trial.repo, trial.factory).db);
      try { live = isolatedRunLive(db, trial.id, trial.repo, trial.worktree); } finally { db.close(); }
    } catch { /* Without its record the trial is not known to run. */ }
    if (!live) throw new Error("this trial is no longer running");

    const tree = filesTree(trial.worktree, runDir);
    if (files.length) assertNamed(checks[0]!, trial.worktree, tree, files);
    const selections = readSelections(runDir);
    const picked = new Map<string, string[]>();
    for (const check of checks) {
      if (!check.runFiles) continue;
      const named = [...(selections.get(check.name) ?? []), ...(check.name === name ? files : [])];
      picked.set(check.name, filesSince(check, trial.worktree, trial.base, tree, named));
    }
    const needsTurn = (check: Check) => picked.get(check.name)?.length !== 0 &&
      (trial.layered ? check.level === "full" : !!trial.testLine && check.name !== "typecheck");
    const blocked = checks.find(needsTurn);
    if (blocked) {
      const others = trial.checks
        .filter((check) => !needsTurn(check) && (trial.names === "any" || trial.names.includes(check.name)))
        .map((check) => check.name);
      throw new Error(`check "${blocked.name}" needs a turn in the test line, and a trial has none; nothing was run. ` +
        (others.length ? `The checks that can be named are: ${others.join(", ")}` : "No check can be named."));
    }
    // Only now, so that a refused call does not change what a later bare call runs.
    if (name !== undefined && checks[0]!.runFiles) await saveSelection(runDir, name, files);

    const codex = codexMessages(trial.harness);
    const checkedTree = new CheckedTree();
    const observe = () => {
      try { return filesTree(trial.worktree, runDir); } catch { return undefined; }
    };
    const logDir = join(runDir, "checks", tree.slice(0, 7));
    return await withCheckedTree(checkedTree, async () => {
      for (const [i, check] of checks.entries()) {
        codex.current(check.name);
        const chosen = picked.get(check.name);
        const run = async () => {
          // Without a file, the command of `runFiles` would run everything.
          if (chosen && !chosen.length) {
            console.log(`${check.name} passed: no files to run`);
            return [];
          }
          const logPath = join(logDir, logName(check.name, chosen));
          const quiet = !codex.connected();
          const result = await execute(check, trial.worktree, runDir, logPath, env, {
            files: chosen, header: chosen && `tree ${tree}\nfiles ${JSON.stringify(chosen)}\n`, quiet,
            onStart: codex.connected() ? codex.executing : undefined, onChunk: codex.output(check.name),
          });
          if (quiet && "mutationReason" in result) console.log(result.mutationReason);
          const verdict = result.timedOut ? "timed out" : result.passed ? "passed" : "failed";
          const on = chosen ? ` on ${chosen.length} files` : "";
          console.log(`${check.name} ${verdict}${on}, log ${logPath}`);
          return [{ ...result, logPath }];
        };
        const results = await (trial.harness === "codex" ? runWithCheckedTree(checkedTree, tree, observe, run) : run());
        const rest = checks.slice(i + 1).map((c) => c.name);
        if (reportCheckFailure(results, rest, codex.connected())) return false;
      }
      return true;
    }, codex.checkedTree);
  } finally {
    unlock();
  }
}

export async function check(name?: string, files: string[] = []): Promise<void> {
  const { CHURN_ATTEMPT: runDir, CHURN_CHECK_ENV: checkEnv } = process.env;
  if (!runDir || !checkEnv) throw new Error("`churn check` works only inside an attempt");
  if (!existsSync(join(runDir, "attempt.json"))) {
    if (!(await trialCheck(runDir, checkEnv, name, files))) process.exitCode = 1;
    return;
  }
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
  const codex = codexMessages(record.harness);
  try {
    await withCheckedTree(checkedTree, async () => {
    // Before anything runs, so that the attempt's end has the selection even when this call is cut off.
    if (name !== undefined && checks[0]!.runFiles && !changedOnly) {
      if (files.length) assertNamed(checks[0]!, record.worktree, filesTree(record.worktree, runDir), files);
      await saveSelection(runDir, name, files);
    }
    const selections = readSelections(runDir);
    for (const [i, check] of checks.entries()) {
      codex.current(check.name);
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
      const results = await passOrRun(db, record.id, check, {
        worktree: record.worktree, runDir, tree, logDir, env, files: picked, quiet: !codex.connected(),
        onChunk: codex.output(check.name),
        onStart: codex.connected() ? async (pid) => {
          await turn?.onStart(pid);
          codex.executing();
        } : turn?.onStart, checkIn,
      });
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
      if (!reportCheckFailure(results, rest, codex.connected())) continue;
      process.exitCode = 1;
      break;
    }
    }, codex.checkedTree);
  } finally {
    await turn?.release();
    unlock();
    db.close();
  }
}
