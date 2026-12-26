import type { HcDriver } from "@sf/contracts";
import type { StatePaths } from "@sf/journal";
import { type Db, leadRuns, settleLost, unfinishedAttempts } from "./db.ts";
import { wakeAfterLead, wakeQueued, wakeReleased } from "./detach.ts";

export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Ends the attempts that no terminal runs any more, wakes the orders whose wake after a merge was lost, and releases
 * those held for a run of the lead that has ended.
 */
export async function reconcile(db: Db, hc: HcDriver, paths: StatePaths): Promise<void> {
  // Skipping locked orders keeps wakes from piling up while a foreman decides, and a wake from waking its own order.
  wakeReleased(db, paths, { skipLocked: true });
  for (const { repo, pid } of leadRuns(db)) if (!alive(pid)) wakeAfterLead(db, paths, repo, pid, { failed: true });
  // An attempt has no terminal while `sf start` is still making it. Ask about the starter before asking hc,
  // so that a terminal made by a starter that has ended is in hc's answer.
  const gone = unfinishedAttempts(db).filter(({ terminal, starterPid }) => terminal !== null || !alive(starterPid));
  if (gone.length === 0) return;
  const live = new Set((await hc.list({ "sf.state": paths.root })).map((terminal) => terminal.labels["sf.attempt"]));
  let freed = 0;
  for (const { attemptId } of gone) {
    if (!live.has(attemptId) && settleLost(db, attemptId)) freed++;
  }
  if (freed > 0) wakeQueued(db, paths, freed);
}
