import type { HcDriver } from "@sf/contracts";
import type { StatePaths } from "@sf/journal";
import {
  alive, type Db, deadMerges, foremanOrder, leadRuns, restartMerge, settleLost, settleUnbegun, unfinishedAttempts,
} from "./db.ts";
import { mergeDetached, wakeAfterLead, wakeDetached, wakeQueued, wakeReleased, wakeUnhandled } from "./detach.ts";
import { askLeadAgain } from "./lead-run.ts";
import { sweepLines } from "./test-line.ts";

/**
 * Ends the attempts that no terminal runs any more and wakes their orders, wakes the orders whose wake after a merge
 * was lost, and releases those held for a run of the lead that has ended. A merge that was killed is started once more,
 * and its order is blocked if that one was killed too. With `unhandled`, it also wakes the other open orders with an
 * unhandled event. Only the owner's commands pass it: orders whose wakes keep failing could otherwise wake each other
 * without end.
 */
export async function reconcile(db: Db, hc: HcDriver, paths: StatePaths, { unhandled = false } = {}): Promise<void> {
  // Skipping locked orders keeps wakes from piling up while a foreman decides, and a wake from waking its own order.
  const woken = wakeReleased(db, paths, { skipLocked: true });
  for (const { repo, pid } of leadRuns(db)) {
    if (!alive(pid)) woken.push(...wakeAfterLead(db, paths, repo, pid, { failed: true }));
  }
  // First, so that the check of a dead merge is stopped before the merge is started again.
  sweepLines(db);
  for (const { orderId, slug, repo } of deadMerges(db)) {
    if (restartMerge(db, orderId, (by) => mergeDetached(paths, { orderId, slug }, by))) await askLeadAgain(db, paths, repo);
  }
  woken.push(...(await settleGone(db, hc, paths)));
  if (unhandled) wakeUnhandled(db, paths, woken);
}

/**
 * Settles the attempts that no terminal runs, as not started where no turn had begun and else as lost, and returns the
 * orders it woke.
 */
async function settleGone(db: Db, hc: HcDriver, paths: StatePaths) {
  // An attempt has no terminal while `sf start` is still making it. Ask about the starter before asking hc,
  // so that a terminal made by a starter that has ended is in hc's answer.
  const gone = unfinishedAttempts(db).filter(({ terminal, starterPid }) => terminal !== null || !alive(starterPid));
  if (gone.length === 0) return [];
  const live = new Set((await hc.list({ "sf.state": paths.root })).map((terminal) => terminal.labels["sf.attempt"]));
  let unbegun = 0;
  const blocked = new Set<string>();
  const lost = gone.filter(({ attemptId }) => {
    if (live.has(attemptId)) return false;
    const settled = settleUnbegun(db, attemptId);
    if (!settled) return settleLost(db, attemptId);
    // Its order is blocked, so only the queue and the lead are woken for it.
    unbegun++;
    if (settled.newlyBlocked) blocked.add(settled.newlyBlocked);
    return false;
  });
  if (lost.length + unbegun === 0) return [];
  const woken = wakeQueued(db, paths, lost.length + unbegun);
  for (const repo of blocked) await askLeadAgain(db, paths, repo);
  const orders = new Map(lost.flatMap(({ attemptId }) => foremanOrder(db, attemptId) ?? []).map((o) => [o.orderId, o]));
  // Locked ones too: an attempt is settled only once, and the wake at work may already have read its last event.
  for (const order of orders.values()) wakeDetached(paths, order);
  return [...woken, ...orders.values()];
}
