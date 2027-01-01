import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { type Db, migrations, transaction } from "../src/db.ts";

/**
 * A database as a churn with `version` migrations left it, so later migrations cannot change a legacy fixture.
 * Seed its rows with plain SQL for that schema: the current record functions write the current one.
 */
export function openLegacyDb(path: string, version: number, list: readonly string[] = migrations): Db {
  // A failed findIndex gives -1, and slice(0, -1) would build almost the current schema without an error.
  if (!Number.isInteger(version) || version < 0 || version > list.length) {
    throw new RangeError(`schema version ${version} is not an integer from 0 to ${list.length}`);
  }
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  try {
    transaction(db, () => {
      db.exec("CREATE TABLE schema_version (version INTEGER NOT NULL)");
      for (const migration of list.slice(0, version)) db.exec(migration);
      db.prepare("INSERT INTO schema_version VALUES (?)").run(version);
    });
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
