// File locks, and whether a process still runs.
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

/**
 * Holds the lock of a file until the returned function is called, or the process ends. It waits as long as it takes: a
 * merge holds its locks while its checks run.
 */
export function lock(path: string, timeout = 2 ** 31 - 1): () => void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const held = new DatabaseSync(path, { timeout });
  try {
    held.exec("BEGIN IMMEDIATE");
  } catch (error) {
    held.close();
    throw error;
  }
  return () => held.close();
}

/** `lock` without a wait: nothing when another connection holds the lock. */
export function tryLock(path: string): (() => void) | undefined {
  try {
    return lock(path, 0);
  } catch (error) {
    if ((error as { errcode?: number }).errcode !== 5) throw error;
    return undefined;
  }
}

/** Whether another connection holds the lock of a file. It does not wait. */
export function locked(path: string): boolean {
  const unlock = tryLock(path);
  unlock?.();
  return !unlock;
}

export function alive(pid: number): boolean {
  // 0 records that nothing runs; signalled, it would reach the caller's own process group.
  if (pid === 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** When the process started, to the second, or nothing if there is no such process. */
export function startTime(pid: number): string | undefined {
  try {
    // The text depends on the time zone and the locale, and two callers may not share them.
    return execFileSync("/bin/ps", ["-o", "lstart=", "-p", String(pid)], {
      encoding: "utf8",
      env: { TZ: "UTC", LC_ALL: "C" },
    }).trim();
  } catch (error) {
    if ((error as { status?: number }).status === 1) return undefined;
    throw error;
  }
}
