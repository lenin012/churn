import { rm } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { ensureDir, readIfExists, writeFileAtomic } from "./files.ts";
import type { StatePaths } from "./paths.ts";

// An unreferenced database is closed by the garbage collector, which would drop the lock.
const held = new Set<DatabaseSync>();

/**
 * Takes the daemon lock and returns its release. The lock is an SQLite file lock, which the
 * kernel drops when the holder dies; daemon.lock only names the holder.
 */
export async function acquireLock(paths: StatePaths): Promise<() => Promise<void>> {
  await ensureDir(paths.root);
  const database = new DatabaseSync(`${paths.lock}.db`);
  try {
    database.exec("BEGIN EXCLUSIVE");
  } catch (error) {
    database.close();
    if ((error as { errcode?: number }).errcode !== 5 /* SQLITE_BUSY */) throw error;
    const pid = (await readIfExists(paths.lock))?.trim() ?? "unknown";
    throw new Error(`the daemon lock is held by pid ${pid}`);
  }
  held.add(database);
  await writeFileAtomic(paths.lock, `${process.pid}\n`);
  return async () => {
    await rm(paths.lock, { force: true });
    held.delete(database);
    database.close();
  };
}
