import assert from "node:assert/strict";
import { test } from "node:test";
import { openDb, recordTables } from "../../src/db.ts";

/** The tables that hold nothing of a repository, and why. */
const excluded: [table: string, reason: string][] = [
  ["schema_version", "migration metadata of the whole database"],
  ["sqlite_sequence", "SQLite's own autoincrement counters of this database"],
];

test("recordTables and the exclusions name every table of the database once", () => {
  const db = openDb(":memory:");
  const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all().map((row) => row.name as string);
  db.close();

  assert.deepEqual([...recordTables, ...excluded].map(([table]) => table).toSorted(), tables.toSorted());
  assert.ok(recordTables.every(([, where]) => where.trim()));
  assert.ok(excluded.every(([, reason]) => reason.trim()));
});
