import assert from "node:assert/strict";
import { test } from "node:test";
import { type Db, migrations, schemaVersion } from "../../src/db.ts";
import { openLegacyDb } from "../legacy-db.ts";

const schema = (db: Db) => db.prepare("SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY type, name").all();
const columns = (db: Db) => db.prepare("PRAGMA table_info(operations)").all().map((column) => column.name);
const tables = (db: Db) => db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all().map((table) => table.name);

const codexMigration = migrations.findIndex((migration) => migration.includes("CREATE TABLE codex_driver_sessions"));
const followUpMigration = migrations.findIndex((migration) => migration.includes("ADD COLUMN follow_up"));
const extended = [...migrations, "ALTER TABLE operations ADD COLUMN later_column TEXT"];

test("a legacy database has the schema of its version, whatever migrations come later", () => {
  for (const version of [codexMigration, followUpMigration]) {
    assert.notEqual(version, -1);
    const current = openLegacyDb(":memory:", version);
    const later = openLegacyDb(":memory:", version, extended);
    try {
      assert.deepEqual(schema(later), schema(current));
      assert.equal(schemaVersion(current), version);
      assert.equal(schemaVersion(later), version);
      for (const db of [current, later]) {
        assert.equal(columns(db).includes("follow_up"), false);
        assert.equal(columns(db).includes("later_column"), false);
        if (version === codexMigration) {
          assert.equal(tables(db).includes("driver_sessions"), true);
          assert.equal(tables(db).includes("codex_driver_sessions"), false);
        }
      }
    } finally {
      current.close();
      later.close();
    }
  }
  const full = openLegacyDb(":memory:", extended.length, extended);
  try {
    assert.equal(columns(full).includes("later_column"), true);
  } finally {
    full.close();
  }
});

test("a version outside the migration list is refused", () => {
  for (const version of [-1, migrations.length + 1, 0.5]) {
    assert.throws(() => openLegacyDb(":memory:", version), RangeError);
  }
});
