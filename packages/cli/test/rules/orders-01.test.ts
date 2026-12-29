// The rule orders-01 of docs/rules-catalogue.md: a database with a newer schema is left as it is, in any journal mode.
import { root } from "./no-process.ts";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

const { migrations, openDb } = await import("../../src/db.ts");

for (const mode of ["wal", "delete", "truncate", "persist"]) {
  test(`orders-01: a newer database in ${mode} mode is refused before its file is written`, () => {
    const path = join(root, `newer-${mode}.sqlite`);
    openDb(path).close();
    const newer = new DatabaseSync(path);
    newer.exec(`PRAGMA journal_mode = ${mode}`);
    newer.prepare("UPDATE schema_version SET version = ?").run(migrations.length + 1);
    // Asked on this connection: the file keeps only WAL or not, so a new one reads `delete` for truncate and persist.
    assert.equal(newer.prepare("PRAGMA journal_mode").get()?.journal_mode, mode);
    newer.close();
    const before = readFileSync(path);
    assert.throws(() => openDb(path), {
      message: `${path} has schema version ${migrations.length + 1}, newer than this churn`,
    });
    assert.deepEqual(readFileSync(path), before);
    // In the wal case, a refused connection that stayed open would leave this file.
    assert.equal(existsSync(`${path}-wal`), false);
  });
}
