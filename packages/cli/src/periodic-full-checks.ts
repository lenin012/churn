// Full runs after every N landings on the default branch, and the status that their results make (ADR 0085).
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import type { StatePaths } from "@churn/journal";
import { wtDriver } from "@churn/wt";
import { admission } from "./admission.ts";
import {
  applyFullFailure, applyFullPass, claimRun, type Db, dropPendingLanding, endRun, fullCheckProject, isFullRunDue,
  mergeUnderWay, migrations, openAsIs, openDb, optInFullChecks, optOutFullChecks, pendingLandings, type RunResult,
  SchemaMismatch, schemaVersion, setLandingLanded, spendLanding, transaction, unspentLandings,
} from "./db.ts";
import { fullCheckDetached } from "./detach.ts";
import { leave, share } from "./release-guard.ts";
import { loadFactory } from "./start.ts";

/**
 * Decides the pending landings that a killed or failed merge left: one that `target` holds has landed, and one that it
 * does not hold never did, unless its merge still lives.
 */
export async function settleLandings(db: Db, repo: string, target: string): Promise<void> {
  for (const { orderId, commit } of pendingLandings(db, repo)) {
    // Before the ancestry: a merge that was dead by then has moved the target or never will.
    const lives = mergeUnderWay(db, orderId);
    if (await wtDriver.isAncestor(repo, commit, target)) setLandingLanded(db, orderId, commit);
    else if (!lives) dropPendingLanding(db, orderId, commit);
  }
}

/** Follows the switch of the default branch after a merge of `commit`, which may be a replay. */
export async function afterLanding(db: Db, paths: StatePaths, repo: string, commit: string): Promise<void> {
  const { definition } = await loadFactory(repo, undefined, { wt: false });
  await settleLandings(db, repo, `refs/heads/${definition.merge.target}`);
  const layered = definition.layeredChecks;
  // A first opt-in is at this commit, so its own landing does not count.
  if (layered?.enabled) optInFullChecks(db, repo, commit, layered.fullEveryMerges!);
  else optOutFullChecks(db, repo);
  await scheduleDue(db, paths, repo);
}

/** Starts a periodic run when enough landings have none. With nothing due, it only reads the database. */
export async function scheduleDue(db: Db, paths: StatePaths, repo: string): Promise<void> {
  if (!isFullRunDue(db, repo) || (await admission(repo))) return;
  const layered = (await loadFactory(repo, undefined, { wt: false })).definition.layeredChecks;
  if (!layered?.enabled) return optOutFullChecks(db, repo);
  transaction(db, () => {
    if (!isFullRunDue(db, repo, layered.fullEveryMerges)) return;
    const start = (runId: string) => fullCheckDetached(paths, runId);
    const runId = claimRun(db, { repo, source: "periodic", commit: null, start });
    for (const { orderId } of unspentLandings(db, repo)) spendLanding(db, orderId, runId);
  });
}

/** `scheduleDue` after a run, for the landings that accrued meanwhile. A failure is only logged. */
export async function scheduleAfterRun(paths: StatePaths, repo: string): Promise<void> {
  try {
    const { db, close } = openRecords(paths);
    try {
      await scheduleDue(db, paths, repo);
    } finally {
      close();
    }
  } catch (error) {
    console.error(`full checks: ${(error as Error).message}`);
  }
}

/**
 * The database for a long run, which holds no release guard until this and drops it on `close`. It never migrates:
 * after a switch to a release with another schema it throws.
 */
function openRecords(paths: StatePaths): { db: Db; close: () => void } {
  share(paths.top);
  try {
    if (existsSync(paths.db)) {
      const found = openAsIs(paths.db);
      try {
        const version = schemaVersion(found);
        if (version !== migrations.length) throw new SchemaMismatch(paths.db, version);
      } finally {
        found.close();
      }
    }
    const db = openDb(paths.db);
    return { db, close: () => (db.close(), leave()) };
  } catch (error) {
    leave();
    throw error;
  }
}

/** One write of a long run. */
export function withRecords<T>(paths: StatePaths, use: (db: Db) => T): T {
  const { db, close } = openRecords(paths);
  try {
    return use(db);
  } finally {
    close();
  }
}

export const isAncestor = (repo: string, ancestor: string, descendant: string) => {
  try {
    execFileSync("git", ["-C", repo, "merge-base", "--is-ancestor", ancestor, descendant], { stdio: "ignore" });
    return true;
  } catch (error) {
    if ((error as { status?: number }).status === 1) return false;
    throw error;
  }
};

/**
 * Stores the result of a run, and judges the default branch by it, in the order of its commits and not of their
 * completion. Without `target`, the ref of the default branch, the result is only stored.
 */
export function finishRun(db: Db, runId: string, result: RunResult & { target?: string }): void {
  transaction(db, () => {
    const run = endRun(db, runId, result);
    if (!run?.commit || result.state === "interrupted" || result.target === undefined) return;
    const { repo, commit } = run;
    const project = fullCheckProject(db, repo);
    if (!project || !isAncestor(repo, commit, result.target)) return;
    const judged = project.statusCommit;
    if (judged !== null && judged !== commit && isAncestor(repo, commit, judged)) return;
    if (result.state === "passed") applyFullPass(db, repo, commit);
    else applyFullFailure(db, repo, commit, runId);
  });
}
