// Full runs after every N landings on the default branch (ADR 0085).
import type { StatePaths } from "@churn/journal";
import { wtDriver } from "@churn/wt";
import {
  type Db, dropPendingLanding, mergeUnderWay, optInFullChecks, optOutFullChecks, pendingLandings, setLandingLanded,
} from "./db.ts";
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
}
