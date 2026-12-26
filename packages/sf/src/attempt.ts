import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { lstatSync, readFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { checkEnvironment, launchEnvironment, readDirection } from "@sf/agents";
import { loadUserConfig } from "@sf/definition";
import type { HcDriver, HcTerminal } from "@sf/contracts";
import { createHcDriver } from "@sf/hc";
import { readReport, statePaths, writeFileAtomic } from "@sf/journal";
import { wtDriver } from "@sf/wt";
import { passOrRun, pickFiles, readSelections } from "./checks.ts";
import { type Db, findPass, finishAttempt, foremanOrder, lock, openDb, orderTitle, recordProof, recordResult, setHeadCommit } from "./db.ts";
import { wakeDetached, wakeQueued } from "./detach.ts";
import { changedSinceRead, verdicts } from "./review.ts";
import type { AttemptRecord } from "./start.ts";
import { pathsOfRun } from "./state.ts";

// For the agent to finish writing its transcript, or to show that it is not done after all.
// Only tests set the override.
const STOPPED_GRACE_MS = Number(process.env.SF_STOPPED_GRACE_MS) || 5_000;
const KILL_GRACE_MS = 5_000;

type AgentEnd = { exitCode: number | null; signal: NodeJS.Signals | null; timedOut: boolean };

/** Follows the status that the agent on this terminal reports to hc. */
async function watchStatus(hc: HcDriver, attempt: string, signal: AbortSignal, changed: (terminal: HcTerminal) => void) {
  for await (const event of hc.events({ "sf.attempt": attempt }, signal)) {
    const terminals = event.type === "snapshot" ? event.terminals : event.type === "changed" ? [event.terminal] : [];
    const own = terminals.find((terminal) => terminal.address === process.env.HC_TERMINAL_ID);
    if (own) changed(own);
  }
}

/** Runs the agent on this terminal until it exits, stops working, or runs out of time. */
async function runAgent(record: AttemptRecord, runDir: string, hc: HcDriver): Promise<AgentEnd> {
  const config = await loadUserConfig(process.env.SF_CONFIG_DIR!);
  const env = launchEnvironment(config, record, { ...process.env, ...record.env });
  // For the worker's `sf check`, which gets the wrapper's environment for its checks, not the agent's.
  env.PATH = [dirname(statePaths(process.env).sf), env.PATH].filter(Boolean).join(delimiter);
  env.SF_ATTEMPT = runDir;
  env.SF_CHECK_ENV = JSON.stringify(checkEnvironment(config, record));

  let timedOut = false;
  let stopped: NodeJS.Timeout | undefined;
  let kill: NodeJS.Timeout | undefined;
  let signalGroup = (_signal: NodeJS.Signals) => {};
  const end = () => {
    signalGroup("SIGTERM");
    kill ??= setTimeout(() => signalGroup("SIGKILL"), KILL_GRACE_MS);
  };
  const deadline = setTimeout(
    () => {
      // An agent that has already stopped was not cut off.
      timedOut = !stopped;
      end();
    },
    Math.min(record.limits.minutes * 60_000, 2 ** 31 - 1),
  );
  const watching = new AbortController();
  if (process.env.HC_TERMINAL_ID) {
    watchStatus(hc, record.id, watching.signal, ({ status, turn }) => {
      if (status?.state === "working" || status?.state === "blocked") {
        clearTimeout(stopped);
        stopped = undefined;
      } else if (status && turn > 0) {
        // hc counts a turn each time the status leaves "working", so this agent has worked.
        stopped ??= setTimeout(end, STOPPED_GRACE_MS);
      }
    }).catch((error: Error) => console.error(error.message));
  }

  try {
    // Its own process group, so that the agent and what it starts can be ended together.
    const [program, ...args] = record.argv;
    const agent = spawn(program!, args, { env, stdio: "inherit", detached: true });
    await once(agent, "spawn");
    signalGroup = (signal) => {
      try {
        process.kill(-agent.pid!, signal);
      } catch (error) {
        // The group is gone, or holds only processes that have already ended.
        if (!["ESRCH", "EPERM"].includes((error as NodeJS.ErrnoException).code!)) throw error;
      }
    };
    // The terminal signals only this process's group, so pass its signals on.
    process.on("SIGWINCH", () => signalGroup("SIGWINCH"));
    process.on("SIGINT", () => signalGroup("SIGINT"));
    process.on("SIGHUP", end);
    process.on("SIGTERM", end);

    const [exitCode, signal] = await once(agent, "exit");
    signalGroup("SIGKILL");
    return { exitCode, signal, timedOut };
  } finally {
    clearTimeout(deadline);
    clearTimeout(stopped);
    clearTimeout(kill);
    watching.abort();
    // The agent is gone, and its work is still to be recorded, so SIGHUP and SIGTERM no longer end anything. The new
    // listener goes on before the old one comes off, so that no signal finds none.
    for (const signal of ["SIGHUP", "SIGTERM"] as const) {
      process.on(signal, () => {});
      process.off(signal, end);
    }
    for (const signal of ["SIGWINCH", "SIGINT"]) process.removeAllListeners(signal);
    // A closed terminal fails the writes of the checks' output, which must not end the wrapper either.
    for (const stream of [process.stdout, process.stderr]) stream.on("error", () => {});
  }
}

/** Lines of an untracked file. Like `git diff --numstat`, a binary file has none. */
function lineCount(path: string): number {
  const stats = lstatSync(path);
  if (stats.isSymbolicLink()) return 1;
  if (!stats.isFile()) return 0;
  const bytes = readFileSync(path);
  if (bytes.length === 0 || bytes.includes(0)) return 0;
  return bytes.toString().replace(/\n$/, "").split("\n").length;
}

const git = (worktree: string, ...args: string[]) =>
  execFileSync("git", ["-C", worktree, ...args], { encoding: "utf8", maxBuffer: Infinity });

function changedLines(worktree: string, base: string): number {
  let lines = 0;
  for (const row of git(worktree, "diff", "--numstat", "--no-ext-diff", "--no-textconv", base, "--").split("\n")) {
    const [added, removed] = row.split("\t");
    lines += (Number(added) || 0) + (Number(removed) || 0);
  }
  for (const file of git(worktree, "ls-files", "--others", "--exclude-standard", "-z").split("\0")) {
    if (file) lines += lineCount(join(worktree, file));
  }
  return lines;
}

/** Commits the work and records a proof of each check against that commit. */
async function prove(db: Db, record: AttemptRecord, runDir: string, subject?: string): Promise<boolean[]> {
  const slug = record.id.split("/")[0];
  const trailer = `Work order ${slug}, attempt ${record.id}.`;
  // Asked before the commit, which removes that state. A resolution stands for the whole work order, so it takes its title.
  const message = (await wtDriver.unresolved(record.worktree))
    ? `${orderTitle(db, record.id)}\n\n${trailer}${subject === undefined ? "" : `\nConflict resolved: ${subject}`}`
    : `${subject ?? orderTitle(db, record.id)}\n\n${trailer}`;
  // Tests set this, so that they need not wait the 2 minutes.
  const limitMs = Number(process.env.SF_COMMIT_LIMIT_MS) || undefined;
  const { head } = await wtDriver.commit(record.worktree, message, limitMs);
  setHeadCommit(db, record.id, head);

  const tree = git(record.worktree, "rev-parse", `${head}^{tree}`).trim();
  const passed: boolean[] = [];
  // A `sf check` that the agent left running finishes first.
  const unlock = lock(join(runDir, "check.lock"));
  try {
    const env = checkEnvironment(await loadUserConfig(process.env.SF_CONFIG_DIR!), record);
    const selections = readSelections(runDir);
    // What a verifier's `sf check` ran besides the typecheck is diagnostics, never a proof.
    const proved = record.testLine ? record.checks.filter((check) => check.name === "typecheck") : record.checks;
    for (const check of proved) {
      // One that the worker's bare `sf check` leaves out is proved only if the worker asked for it.
      if (check.workerDefault === false) {
        const asked = check.runFiles ? selections.has(check.name) : findPass(db, record.id, check.name, tree, check.run);
        if (!asked) continue;
      }
      const logDir = join(runDir, "checks");
      const files = check.runFiles && (await pickFiles(check, record, tree, selections.get(check.name) ?? []));
      const of = { worktree: record.worktree, runDir, tree, logDir, env, files };
      for (const result of await passOrRun(db, record.id, check, of)) {
        recordProof(db, record.id, { commit: head, ...result });
        passed.push(result.passed);
      }
    }
  } finally {
    unlock();
  }
  return passed;
}

export async function attempt(runDir: string): Promise<void> {
  const record: AttemptRecord = JSON.parse(readFileSync(join(runDir, "attempt.json"), "utf8"));
  const startedAt = new Date().toISOString();
  const hc = createHcDriver();
  // An agent that could not start is one that ended without a report.
  const ended = await runAgent(record, runDir, hc).catch((error: Error): AgentEnd => {
    console.error(error.message);
    return { exitCode: null, signal: null, timedOut: false };
  });

  const direction = record.transcriptPath ? await readDirection(record.transcriptPath) : undefined;
  const report = direction?.lastMessage === undefined ? undefined : readReport(direction.lastMessage, record.review?.outcomes);
  const changed = changedLines(record.worktree, record.base);
  let result = ended.timedOut ? "over_minutes" : report?.outcome ? "reported" : "no_report";
  if (result === "reported" && record.limits.diffLines !== undefined && changed > record.limits.diffLines) result = "over_diff";

  const { commit, ...said } = report ?? {};
  const summary = {
    result,
    ...said,
    denied: direction?.denied ?? [],
    changedLines: changed,
    exitCode: ended.exitCode,
    signal: ended.signal,
    startedAt,
    endedAt: new Date().toISOString(),
  };
  await writeFileAtomic(join(runDir, "attempt-result.json"), `${JSON.stringify(summary, null, 2)}\n`);

  const paths = pathsOfRun(runDir);
  const db = openDb(paths.db);
  recordResult(db, record.id, summary);
  let checked: boolean[] | undefined;
  let failure: string | undefined;
  let reviewed: string | undefined;
  if (record.review) {
    // A review is never committed or proved: its verdict is a passed reading of exactly what it was given.
    if (result === "reported" && verdicts.includes(summary.outcome!)) {
      failure = changedSinceRead(record.worktree, record.base);
      if (failure) console.error(failure);
      else reviewed = record.review.change;
    }
  } else if (result === "reported" && summary.outcome === "done") {
    try {
      checked = await prove(db, record, runDir, commit);
    } catch (error) {
      // A commit that git refuses, for example because signing failed, leaves nothing to prove.
      failure = (error as Error).message;
      console.error(failure);
    }
  }
  finishAttempt(db, record.id, reviewed !== undefined || (checked?.every(Boolean) ?? false), failure, reviewed);
  const order = foremanOrder(db, record.id);
  // A worker is free now, whosever order this attempt was.
  wakeQueued(db, paths);
  db.close();

  const proofs = !checked?.length ? "none" : checked.every(Boolean) ? "passed" : "failed";
  if (process.env.HC_TERMINAL_ID) {
    // The terminal may be closed by now, and the foreman is woken all the same.
    await hc.label(process.env.HC_TERMINAL_ID, { "sf.result": result, "sf.proofs": proofs })
      .catch((error: Error) => console.error(error.message));
  }
  await hc.close();
  process.exitCode = result === "reported" && !failure ? 0 : 1;
  if (order) wakeDetached(paths, order);
}
