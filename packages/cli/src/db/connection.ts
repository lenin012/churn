// Opening the database, its schema version, and its transactions and read snapshots.
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { migrations } from "./migrations.ts";

export type Db = DatabaseSync;

export const now = () => new Date().toISOString();

/**
 * Takes the write lock at once: a transaction that reads first and then writes fails without waiting. Inside an open
 * transaction it only runs, and the outer one commits or rolls back everything.
 */
export function transaction<T>(db: Db, run: () => T): T {
  if (db.isTransaction) return run();
  db.exec("BEGIN IMMEDIATE");
  try {
    const value = run();
    db.exec("COMMIT");
    return value;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function openDb(path: string): Db {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path, { timeout: 5_000, enableForeignKeyConstraints: true });
  const newer = (version: number) => new Error(`${path} has schema version ${version}, newer than this churn`);
  try {
    // Both refusals come before useWal, which writes to the file.
    const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all();
    if (tables.length && !tables.some((table) => table.name === "schema_version")) {
      throw new Error(`${path} is not a factory database`);
    }
    const found = tables.length ? schemaVersion(db) : 0;
    if (found > migrations.length) throw newer(found);
    useWal(db);
    // The write lock is taken even with nothing to migrate: a process started inside another's transaction, such as a
    // merge or a full check, waits here until its row is committed.
    transaction(db, () => {
      db.exec("CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)");
      const row = db.prepare("SELECT version FROM schema_version").get();
      if (!row) db.exec("INSERT INTO schema_version VALUES (0)");
      const version = Number(row?.version ?? 0);
      if (version > migrations.length) throw newer(version);
      if (version < migrations.length) {
        for (const migration of migrations.slice(version)) db.exec(migration);
        db.prepare("UPDATE schema_version SET version = ?").run(migrations.length);
      }
    });
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

/** SQLite does not wait out the busy timeout when processes switch a new file to WAL at once. */
function useWal(db: Db) {
  for (const deadline = Date.now() + 5_000; ; ) {
    try {
      db.exec("PRAGMA journal_mode = WAL");
      return;
    } catch (error) {
      if ((error as { errcode?: number }).errcode !== 5 || Date.now() > deadline) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
}

/** A database of another schema version than this churn reads. */
export class SchemaMismatch extends Error {
  version: number;

  constructor(path: string, version: number) {
    super(`${path} has schema version ${version}, not ${migrations.length}; run \`churn reconcile\` with this churn first`);
    this.version = version;
  }
}

/** For a report, which must write nothing, so also no upgrade of the schema. */
export function openDbForReading(path: string): Db {
  const db = new DatabaseSync(path, { readOnly: true, timeout: 5_000 });
  try {
    const version = Number(db.prepare("SELECT version FROM schema_version").get()?.version ?? 0);
    if (version !== migrations.length) throw new SchemaMismatch(path, version);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

/**
 * To find what holds an id, before the repository is admitted: an older database is read as it is, and not upgraded.
 * Any other that cannot be read goes to `openDb`, for its error.
 */
export function openDbToResolve(path: string): Db {
  try {
    return openDbForReading(path);
  } catch (error) {
    if (error instanceof SchemaMismatch && error.version < migrations.length) {
      return new DatabaseSync(path, { readOnly: true, timeout: 5_000 });
    }
    return openDb(path);
  }
}

/** Read-only, at whatever schema version the database has. */
export function openAsIs(path: string): Db {
  return new DatabaseSync(path, { readOnly: true, timeout: 5_000 });
}

export function schemaVersion(db: Db): number {
  return Number(db.prepare("SELECT version FROM schema_version").get()?.version ?? 0);
}

/**
 * Runs `run` against one state of the database, without the write lock. `transaction` only runs its body inside an open
 * transaction, so the functions that use it see that state too. Inside an open transaction `readSnapshot` only runs too.
 */
export function readSnapshot<T>(db: Db, run: () => T): T {
  if (db.isTransaction) return run();
  db.exec("BEGIN");
  try {
    return run();
  } finally {
    if (db.isTransaction) db.exec("ROLLBACK");
  }
}
