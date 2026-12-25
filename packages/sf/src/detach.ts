import { spawn } from "node:child_process";
import { closeSync, mkdirSync, openSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { StatePaths } from "@sf/journal";

/** Starts `sf wake` as its own process, which outlives this one and its terminal. */
export function wakeDetached(paths: StatePaths, order: { orderId: string; slug: string }) {
  mkdirSync(paths.order(order.slug), { recursive: true, mode: 0o700 });
  const log = openSync(join(paths.order(order.slug), "wake.log"), "a", 0o600);
  // The wake is not the program of this terminal.
  const { HC_TERMINAL_ID: _, ...env } = process.env;
  const main = fileURLToPath(new URL("./main.ts", import.meta.url));
  spawn(process.execPath, [main, "wake", order.orderId], { cwd: paths.root, env, detached: true, stdio: ["ignore", log, log] })
    .unref();
  closeSync(log);
}
