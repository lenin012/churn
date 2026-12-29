// `churn full-check`: every check of one commit, in a copy of its own. It takes no turn, and no proof or selection
// comes of it. With layered checks on, its result is recorded as a manual full run (ADR 0085). A periodic run takes
// the check turn of its project, which `churn update` shares (ADR 0109).
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  checkAccount, commitSource, declaredChecks, laneDefinition, loadDefinition, loadUserConfig,
} from "@churn/definition";
import { type StatePaths, statePaths } from "@churn/journal";
import { assertAdmitted } from "./admission.ts";
import { excerpt } from "./check-log.ts";
import { type Check, logName, ownChecks, runCheck, withEvidence } from "./checks.ts";
import {
  claimRun, endRun, fullRun, type Order, openDb, openDbForReading, optInFullChecks, orderById, readSnapshot, recordsOf,
  type RunResult, setRunCommit, setRunGroup, spendLanding, transaction, unspentLandings,
} from "./db.ts";
import { knownDefaultBranch } from "./onboard-preflight.ts";
import { finishRun, isAncestor, scheduleAfterRun, settleLandings, withRecords } from "./periodic-full-checks.ts";
import { sourceFor } from "./project-home.ts";
import { takeCheckTurn } from "./release-check-turn.ts";
import { leave } from "./release-guard.ts";
import { candidateEnvironment, copyAt, resolveCommit, SCRATCH_VARIABLES } from "./release-prepare.ts";
import { loadFactory, mainCheckout } from "./start.ts";
import { dbDirs, firstOfEach, pathsForNew } from "./state.ts";
import { validateSource } from "./validate-definition.ts";

const TAIL_LINES = 40;

interface Recorded {
  order: Order;
  paths: StatePaths;
}

const hasRef = (repo: string, ...args: string[]) => {
  try {
    execFileSync("git", ["-C", repo, ...args], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};

/** The repository's work orders whose branch is there. */
function branchedOrders(repo: string): Recorded[] {
  const found = dbDirs().flatMap((paths) => {
    try {
      const db = openDbForReading(paths.db);
      try {
        return readSnapshot(db, () =>
          recordsOf(db, repo).orders.map(({ orderId }) => ({ order: orderById(db, orderId), paths })));
      } finally {
        db.close();
      }
    } catch (error) {
      console.error(`not read: ${paths.db}: ${(error as Error).message}`);
      return [];
    }
  });
  return firstOfEach(found, ({ order }) => order.orderId)
    .filter(({ order }) => hasRef(repo, "rev-parse", "--verify", "--quiet", `refs/heads/${order.branch}`));
}

/** The commit that `rev` names, and the work order that it is of; without one it is of the default branch. */
async function resolve(repo: string, rev: string): Promise<{ commit: string; recorded?: Recorded; branch?: string }> {
  const orders = branchedOrders(repo);
  const named = orders.find(({ order }) => rev === order.branch || rev === `refs/heads/${order.branch}`);
  if (named) return { commit: await resolveCommit(repo, `refs/heads/${named.order.branch}`), recorded: named };
  const commit = await resolveCommit(repo, rev);
  const contains = (branch: string) => hasRef(repo, "merge-base", "--is-ancestor", commit, `refs/heads/${branch}`);
  const branch = await knownDefaultBranch(repo);
  if (branch !== undefined && contains(branch)) return { commit, branch };
  const holding = orders.filter(({ order }) => contains(order.branch));
  if (holding.length === 1) return { commit, recorded: holding[0]! };
  const why = holding.length
    ? `the branches ${holding.map(({ order }) => order.branch).join(", ")} all hold ${commit}`
    : `neither the default branch nor the branch of a work order holds ${commit}`;
  throw new Error(`${why}: give a branch name instead`);
}

/** The checks of the commit, as the default branch or the order's lane declares them. */
async function checksOf(repo: string, commit: string, recorded?: Recorded): Promise<Check[]> {
  const config = await loadUserConfig(process.env.CHURN_CONFIG_DIR!);
  const pin = recorded?.order.homeCommit;
  await assertAdmitted(repo, config, pin);
  const home = sourceFor(config, repo, pin);
  const source = home.homeCommit === null ? commitSource(repo, commit) : home.source;
  console.log(home.homeCommit === null
    ? "the factory is the one at that commit"
    : `the factory is that of the project home at ${home.homeCommit}, ${recorded ? "the order's pin" : "the approved one"}`);
  // Without a default branch, because reading it runs `wt`.
  const loaded = await loadDefinition({ ...source, defaultBranch: undefined });
  if (!loaded.ok) {
    const errors = loaded.problems.map((p) => `.factory/${p.file}${p.path}: ${p.message}`).join("\n");
    throw new Error(`invalid factory definition: ${errors}`);
  }
  const view = recorded ? laneDefinition(loaded.definition, recorded.order.lane) : loaded.definition;
  const problem = checkAccount(config, view.account, repo);
  if (problem) throw new Error(problem.message);
  const declared = recorded ? view.checks : declaredChecks(view);
  const definition = () => validateSource(source);
  const checks: Check[] = Object.entries(declared).map(([name, spec]) => ({ name, ...spec, definition }));
  if (!recorded) return checks;
  const db = openDbForReading(recorded.paths.db);
  try {
    const own = ownChecks(Object.keys(loaded.definition.checks), view);
    return readSnapshot(db, () => withEvidence(checks, own, { db, ...recorded, definition: view }));
  } finally {
    db.close();
  }
}

/** Whether the checks moved `HEAD` of the copy or left a change in it. */
function isChanged(copy: string, commit: string): boolean {
  const git = (...args: string[]) => execFileSync("git", ["-C", copy, ...args], { encoding: "utf8", stdio: "pipe" });
  try {
    return git("rev-parse", "HEAD").trim() !== commit || git("status", "--porcelain") !== "";
  } catch {
    return true;
  }
}

/**
 * Whether a signal ended the check, or the shell could not start it (126 and 127). A shell whose command a signal ended
 * exits with 128 and the number of the signal, at most 64.
 */
const hasNoVerdict = (exitCode: number | null) =>
  exitCode === null || exitCode === 126 || exitCode === 127 || (exitCode > 128 && exitCode <= 128 + 64);

/** Runs every check on a copy of `commit`, and says which failed, which gave no verdict, and whether the copy changed. */
export async function runEveryCheck(
  { repo, commit, checks, logs: logsDir, onStart }:
    { repo: string; commit: string; checks: Check[]; logs?: string; onStart?: (group: number) => void | Promise<void> },
) {
  const folder = mkdtempSync(join(tmpdir(), "churn-full-check-"));
  const copy = join(folder, "copy");
  const scratch = join(folder, "scratch");
  const logs = logsDir ?? join(folder, "logs");
  const clean = () => {
    rmSync(copy, { recursive: true, force: true });
    rmSync(scratch, { recursive: true, force: true });
  };
  // A signal during a check ends the process without the `finally` below.
  process.on("exit", clean);
  const failed: string[] = [];
  const failures: RunResult["failures"] = [];
  const unfinished: string[] = [];
  let changed = false;
  try {
    console.log(`logs in ${logs}`);
    copyAt(repo, commit, copy);
    const env = candidateEnvironment(scratch);
    for (const check of checks) {
      console.log(`running ${check.name}`);
      const logPath = join(logs, logName(check.name));
      const options = { quiet: true, onStart, set: SCRATCH_VARIABLES };
      const { passed, timedOut, exitCode } = await runCheck(check, copy, logPath, env, options);
      console.log(`${check.name} ${passed ? "passed" : timedOut ? "timed out" : "failed"}, log ${logPath}`);
      if (passed) continue;
      failed.push(check.name);
      console.log(excerpt(logPath, TAIL_LINES));
      if (!timedOut && hasNoVerdict(exitCode)) unfinished.push(check.name);
      else failures.push({ name: check.name, timedOut, excerpt: excerpt(logPath, TAIL_LINES, 2_000) });
    }
    changed = isChanged(copy, commit);
  } finally {
    process.off("exit", clean);
    clean();
  }
  console.log(failed.length ? `failed on ${commit}: ${failed.join(", ")}` : `every check passed on ${commit}`);
  if (failed.length) process.exitCode = 1;
  return { failures, unfinished, changed };
}

function verdictOf({ failures, unfinished, changed }: Awaited<ReturnType<typeof runEveryCheck>>): RunResult {
  // First, because a check that changed the copy can make a later one fail.
  if (changed) return { state: "interrupted", reason: "the checks changed the copy", failures };
  if (failures.length) return { state: "failed", reason: null, failures };
  const reason = unfinished.length ? `no verdict from ${unfinished.join(", ")}` : null;
  return { state: reason ? "interrupted" : "passed", reason, failures };
}

/** The definition that the project has now, or nothing with a warning. */
async function currentDefinition(repo: string) {
  try {
    return (await loadFactory(repo, undefined, { wt: false })).definition;
  } catch (error) {
    console.error(`not recorded: the current factory definition does not load: ${(error as Error).message}`);
    return undefined;
  }
}

export async function fullCheck(rev: string): Promise<void> {
  const repo = mainCheckout(process.cwd());
  const { commit, recorded, branch } = await resolve(repo, rev);
  console.log(`full check of ${commit}, of ${recorded ? `work order ${recorded.order.orderId}` : `the branch ${branch}`}`);
  const checks = await checksOf(repo, commit, recorded);
  if (!checks.length) throw new Error(`no check is declared, so nothing would check ${commit}`);

  const definition = await currentDefinition(repo);
  if (!definition?.layeredChecks?.enabled) {
    await runEveryCheck({ repo, commit, checks });
    return;
  }
  const paths = pathsForNew(repo, definition.id);
  // The checks of an order's lane are not every check of the default branch, so its result judges nothing there.
  const target = recorded ? undefined : `refs/heads/${definition.merge.target}`;
  const tip = await resolveCommit(repo, `refs/heads/${definition.merge.target}`);
  const runId = withRecords(paths, (db) =>
    transaction(db, () => {
      const id = claimRun(db, { repo, source: "manual", commit, start: () => process.pid });
      optInFullChecks(db, repo, tip, definition.layeredChecks!.fullEveryMerges!);
      return id;
    }));
  await recordedRun(paths, runId, { repo, commit, checks, target });
  await scheduleAfterRun(paths, repo);
}

/** Runs every check of a claimed run, and records the result. Its logs stay unless it passed. */
async function recordedRun(
  paths: StatePaths,
  runId: string,
  { repo, commit, checks, target }: { repo: string; commit: string; checks: Check[]; target?: string },
  takeTurn?: () => ReturnType<typeof takeCheckTurn>,
) {
  const logs = join(paths.root, "full-checks", runId);
  const finish = (result: RunResult) => withRecords(paths, (db) => finishRun(db, runId, { ...result, target }));
  let result: RunResult;
  try {
    const turn = await takeTurn?.();
    const onStart = (group: number) => {
      turn?.onStart(group);
      withRecords(paths, (db) => setRunGroup(db, runId, group));
    };
    try {
      result = verdictOf(await runEveryCheck({ repo, commit, checks, logs, onStart }));
    } finally {
      await turn?.release();
    }
  } catch (error) {
    finish({ state: "interrupted", reason: (error as Error).message, failures: [] });
    throw error;
  }
  finish(result);
  if (result.state === "passed") rmSync(logs, { recursive: true, force: true });
}

/** The database that holds the run. `openDb` waits for the transaction of the process that claimed it. */
function recordsOfRun(runId: string) {
  for (const paths of dbDirs()) {
    const db = openDb(paths.db);
    const run = fullRun(db, runId);
    if (run) return { paths, db, run };
    db.close();
  }
  return undefined;
}

/**
 * The detached periodic run. It holds the release guard only until it knows its commit and checks. Its checks take the
 * project's check turn, but no turn in the test line and no landing lock.
 */
export async function fullCheckRun(runId: string): Promise<void> {
  const found = recordsOfRun(runId);
  if (!found) return console.error(`no full run ${runId}`);
  const { paths, db, run } = found;
  const { repo } = run;
  let claimed: { commit: string; checks: Check[]; target: string };
  try {
    // Another process has taken the run over.
    if (run.state !== "running" || run.pid !== process.pid) return;
    try {
      const { definition } = await loadFactory(repo, undefined, { wt: false });
      const target = `refs/heads/${definition.merge.target}`;
      await settleLandings(db, repo, target);
      // A restarted run keeps the commit of the first.
      const commit = run.commit ?? (await resolveCommit(repo, target));
      transaction(db, () => {
        setRunCommit(db, runId, commit);
        for (const landing of unspentLandings(db, repo)) {
          if (isAncestor(repo, landing.commit, commit)) spendLanding(db, landing.orderId, runId);
        }
      });
      const checks = await checksOf(repo, commit);
      if (!checks.length) throw new Error(`no check is declared, so nothing would check ${commit}`);
      claimed = { commit, checks, target };
    } catch (error) {
      endRun(db, runId, { state: "interrupted", reason: (error as Error).message, failures: [] });
      throw error;
    }
  } finally {
    db.close();
    leave();
  }
  const { commit } = claimed;
  await recordedRun(paths, runId, { repo, ...claimed }, () =>
    takeCheckTurn(statePaths(process.env).top, repo, { suite: "periodic", commit }));
  await scheduleAfterRun(paths, repo);
}
