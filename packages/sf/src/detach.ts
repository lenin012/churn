import { spawn } from "node:child_process";
import { closeSync, mkdirSync, openSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { StatePaths } from "@sf/journal";
import {
  type Db, endLeadRun, locked, longestQueued, type Merger, passLeadRun, releasedOrders, unhandledOrders,
} from "./db.ts";

type DetachedOrder = { orderId: string; slug: string };

/** Starts `sf <command>` as its own process, which outlives this one and its terminal. It logs into `dir`. */
function detach(paths: StatePaths, dir: string, command: string[], logName: string, extra: Record<string, string> = {}) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const log = openSync(join(dir, logName), "a", 0o600);
  // The new process is not the program of this terminal, and is an automatic wake only if `extra` says so.
  const { HC_TERMINAL_ID: _, SF_AUTO_WAKE: __, ...env } = process.env;
  const main = fileURLToPath(new URL("./main.ts", import.meta.url));
  const child = spawn(process.execPath, [main, ...command], {
    cwd: paths.root,
    env: { ...env, ...extra },
    detached: true,
    stdio: ["ignore", log, log],
  });
  child.unref();
  closeSync(log);
  return child.pid;
}

export const wakeDetached = (paths: StatePaths, order: DetachedOrder) =>
  detach(paths, paths.order(order.slug), ["wake-run", order.orderId], "wake.log");
/** A wake after a release, an expiry or the queue, which hands no order worked by hand to the foreman. */
export const autoWakeDetached = (paths: StatePaths, order: DetachedOrder) =>
  detach(paths, paths.order(order.slug), ["wake-run", order.orderId], "wake.log", { SF_AUTO_WAKE: "1" });
export const curateDetached = (paths: StatePaths, requestId: string) =>
  detach(paths, paths.request(requestId), ["curate-run", requestId], "curate.log");
/** Starts the run of the lead for the orders that this process holds, and hands them to it. */
export function leadDetached(db: Db, paths: StatePaths, repo: string) {
  const pid = detach(paths, join(paths.root, "lead"), ["lead-run", repo], "lead.log");
  // The orders were created with this process's own pid, so that a kill before this line is noticed too.
  if (pid !== undefined) passLeadRun(db, repo, process.pid, pid);
}
/** Starts a run of the lead on the orders of a repository that have not started, after its queue has changed. */
export const leadAgainDetached = (paths: StatePaths, repo: string) =>
  detach(paths, join(paths.root, "lead"), ["lead-run", "--again", repo], "lead.log");
/** Releases the orders that the run of `pid` holds, and wakes those that wait for nothing. */
export function wakeAfterLead(db: Db, paths: StatePaths, repo: string, pid: number, { failed = false } = {}) {
  const orders = endLeadRun(db, repo, pid, { failed });
  for (const order of orders) autoWakeDetached(paths, order);
  return orders;
}
/** Wakes the orders that have waited longest for a worker, one for each that is now free. */
export function wakeQueued(db: Db, paths: StatePaths, freed = 1) {
  const orders = longestQueued(db, freed);
  for (const order of orders) autoWakeDetached(paths, order);
  return orders;
}
const waking = (paths: StatePaths, order: DetachedOrder) => locked(join(paths.order(order.slug), "wake.lock"));
/** Wakes the orders that no longer wait for a merge. With `skipLocked`, not one that a wake is at work on. */
export function wakeReleased(db: Db, paths: StatePaths, { skipLocked = false } = {}) {
  const orders = releasedOrders(db, { whileBusy: !skipLocked }).filter((order) => !skipLocked || !waking(paths, order));
  for (const order of orders) autoWakeDetached(paths, order);
  return orders;
}
/** Wakes the orders with an unhandled event, but none in `woken` and none that a wake is at work on. */
export function wakeUnhandled(db: Db, paths: StatePaths, woken: DetachedOrder[]) {
  const done = new Set(woken.map((order) => order.orderId));
  for (const order of unhandledOrders(db)) {
    if (!done.has(order.orderId) && !waking(paths, order)) wakeDetached(paths, order);
  }
}
export const mergeDetached =(paths: StatePaths, order: DetachedOrder, by: Merger) =>
  detach(paths, paths.order(order.slug), ["merge-run", ...(by === "foreman" ? ["--foreman"] : []), order.orderId], "merge.log");
