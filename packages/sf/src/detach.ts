import { spawn } from "node:child_process";
import { closeSync, mkdirSync, openSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { StatePaths } from "@sf/journal";
import { type Db, longestQueued, type Merger } from "./db.ts";

type DetachedOrder = { orderId: string; slug: string };

/** Starts `sf <command>` for an order as its own process, which outlives this one and its terminal. */
function detach(paths: StatePaths, order: DetachedOrder, command: string[], logName: string) {
  mkdirSync(paths.order(order.slug), { recursive: true, mode: 0o700 });
  const log = openSync(join(paths.order(order.slug), logName), "a", 0o600);
  // The new process is not the program of this terminal.
  const { HC_TERMINAL_ID: _, ...env } = process.env;
  const main = fileURLToPath(new URL("./main.ts", import.meta.url));
  spawn(process.execPath, [main, ...command, order.orderId], { cwd: paths.root, env, detached: true, stdio: ["ignore", log, log] })
    .unref();
  closeSync(log);
}

export const wakeDetached = (paths: StatePaths, order: DetachedOrder) => detach(paths, order, ["wake"], "wake.log");
/** Wakes the orders that have waited longest for a worker, one for each that is now free. */
export function wakeQueued(db: Db, paths: StatePaths, freed = 1) {
  for (const order of longestQueued(db, freed)) wakeDetached(paths, order);
}
export const mergeDetached =(paths: StatePaths, order: DetachedOrder, by: Merger) =>
  detach(paths, order, by === "foreman" ? ["merge-run", "--foreman"] : ["merge-run"], "merge.log");
