import { spawn } from "node:child_process";
import { closeSync, mkdirSync, openSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { StatePaths } from "@churn/journal";
import { admission } from "./admission.ts";
import {
  type Db, delegatedRepos, endLeadRun, locked, type Merger, orderById, passLeadRun, releasedOrders, runtimeWait,
  supervisionDue, unhandledOrders,
} from "./db.ts";
import { noteStart } from "./release-guard.ts";
import { eligibleStarts } from "./worker-allowance.ts";

type DetachedOrder = { orderId: string; slug: string };

/** Starts `churn <command>` as its own process, which outlives this one and its terminal. It logs into `dir`. */
function detach(
  paths: StatePaths, dir: string, command: string[], logName: string, extra: Record<string, string> = {},
): number | undefined {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const log = openSync(join(dir, logName), "a", 0o600);
  // The new process is not the program of this terminal, and is an automatic wake only if `extra` says so.
  const { HC_TERMINAL_ID: _, CHURN_AUTO_WAKE: __, ...env } = process.env;
  // The child's `main.ts` goes on as the selected release by `execve`, so it keeps the pid that the database records.
  const main = fileURLToPath(new URL("./main.ts", import.meta.url));
  const child = spawn(process.execPath, [main, ...command], {
    cwd: paths.root,
    env: { ...env, ...extra },
    detached: true,
    stdio: ["ignore", log, log],
  });
  // While this process still holds the guard, so that no switch comes before the child holds it.
  if (child.pid !== undefined) {
    noteStart(paths.top, child.pid, command[0]!, paths.root === paths.top ? "shared" : basename(paths.root));
  }
  child.unref();
  closeSync(log);
  if (child.pid === undefined) {
    // Node reports why later, and an `error` event that nothing hears ends the process.
    child.on("error", (error) => console.error(error.message));
    throw new Error(`could not start churn ${command[0]}`);
  }
  return child.pid;
}

export const wakeDetached = (paths: StatePaths, order: DetachedOrder) =>
  detach(paths, paths.order(order.slug), ["wake-run", order.orderId], "wake.log");
/** A wake after a release, an expiry or the queue, which hands no order worked by hand to the foreman. */
export const autoWakeDetached = (paths: StatePaths, order: DetachedOrder) =>
  detach(paths, paths.order(order.slug), ["wake-run", order.orderId], "wake.log", { CHURN_AUTO_WAKE: "1" });
export const curateDetached = (paths: StatePaths, requestId: string) =>
  detach(paths, paths.request(requestId), ["curate-run", requestId], "curate.log");
export const fullCheckDetached = (paths: StatePaths, runId: string) =>
  detach(paths, join(paths.root, "full-checks"), ["full-check-run", runId], "run.log");
/** Starts the run of the lead for the orders that this process holds, and hands them to it. */
export function leadDetached(db: Db, paths: StatePaths, repo: string) {
  const pid = detach(paths, join(paths.root, "lead"), ["lead-run", repo], "lead.log");
  // The orders were created with this process's own pid, so that a kill before this line is noticed too.
  if (pid !== undefined) passLeadRun(db, repo, process.pid, pid);
}
/** Starts a run of the lead on the orders of a repository that have not started, after its queue has changed. */
export const leadAgainDetached = (paths: StatePaths, repo: string) =>
  detach(paths, join(paths.root, "lead"), ["lead-run", "--again", repo], "lead.log");
/**
 * Those of `orders` whose repository is admitted and waits for no release, which is asked once for each. Only these are
 * woken unasked.
 */
export async function admittedOrders<T extends { orderId: string }>(db: Db, orders: T[]): Promise<T[]> {
  const asked = new Map<string, boolean>();
  const admitted: T[] = [];
  for (const order of orders) {
    const { repo } = orderById(db, order.orderId);
    let ok = asked.get(repo);
    if (ok === undefined) asked.set(repo, (ok = !runtimeWait(db, repo) && !(await admission(repo))));
    if (ok) admitted.push(order);
  }
  return admitted;
}
/** Releases the orders that the run of `pid` holds, and wakes those that can go on. */
export function wakeAfterLead(db: Db, paths: StatePaths, repo: string, pid: number, { failed = false } = {}) {
  return wakeWork(db, paths, endLeadRun(db, repo, pid, { failed }));
}
/**
 * Wakes the queued starts that can start now, the one that has waited longest first. It leaves out the orders of
 * `except`, and with `skipLocked` one that a wake is at work on.
 */
export async function wakeQueued(db: Db, paths: StatePaths, options: { except?: string[]; skipLocked?: boolean } = {}) {
  const orders = await eligibleStarts(db, paths, options);
  for (const order of orders) autoWakeDetached(paths, order);
  return orders;
}
/** Fills the free workers from the queue unless `fill` is false, then wakes those of `events` that this did not wake. */
export async function wakeWork(
  db: Db,
  paths: StatePaths,
  events: DetachedOrder[],
  { fill = true, skipLocked = false } = {},
): Promise<DetachedOrder[]> {
  const woken: DetachedOrder[] = fill ? await wakeQueued(db, paths, { skipLocked }) : [];
  const done = new Set(woken.map((order) => order.orderId));
  for (const order of await admittedOrders(db, events)) {
    if (done.has(order.orderId)) continue;
    done.add(order.orderId);
    autoWakeDetached(paths, order);
    woken.push(order);
  }
  return woken;
}
export const waking = (paths: StatePaths, order: DetachedOrder) => locked(join(paths.order(order.slug), "wake.lock"));
/** Wakes the orders that no longer wait for a merge. */
export function wakeReleased(db: Db, paths: StatePaths) {
  return wakeWork(db, paths, releasedOrders(db));
}
/** Wakes the orders with an unhandled event, but none in `woken` and none that a wake is at work on. */
export async function wakeUnhandled(db: Db, paths: StatePaths, woken: DetachedOrder[]) {
  const done = new Set(woken.map((order) => order.orderId));
  for (const order of await admittedOrders(db, unhandledOrders(db))) {
    if (!done.has(order.orderId) && !waking(paths, order)) wakeDetached(paths, order);
  }
}
/**
 * Starts a run of supervision of a repository, only when it has something to do. One that waits for a release could not
 * load its factory, so its work stays due until the wait ends.
 */
export function superviseDetached(db: Db, paths: StatePaths, repo: string) {
  if (runtimeWait(db, repo) || !supervisionDue(db, repo)) return;
  return detach(paths, join(paths.root, "supervision"), ["supervise-run", repo], "supervise.log");
}
/** `superviseDetached` for each repository of the database that has delegated work. */
export function superviseDelegated(db: Db, paths: StatePaths) {
  for (const repo of delegatedRepos(db)) superviseDetached(db, paths, repo);
}
export const mergeDetached =(paths: StatePaths, order: DetachedOrder, by: Merger) =>
  detach(paths, paths.order(order.slug), ["merge-run", ...(by === "foreman" ? ["--foreman"] : []), order.orderId], "merge.log");
