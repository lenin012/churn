// A legacy fixture is built from a migration prefix: one rolled back from the current schema breaks on a later migration.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const helper = "packages/cli/test/legacy-db.ts";
const dropsColumn = /\bDROP\s+COLUMN\b|\bALTER\s+TABLE\s+\S+\s+DROP\b/i; // SQLite lets COLUMN be left out
const rewindsVersion = /\bUPDATE\s+schema_version\s+SET\s+version\b/i;

function scanFixtures(root: string): { scanned: string[]; offenders: string[] } {
  const scanned: string[] = [];
  for (const name of readdirSync(join(root, "packages"))) {
    const dir = join(root, "packages", name, "test");
    if (!existsSync(dir)) continue;
    for (const file of readdirSync(dir, { recursive: true, encoding: "utf8" })) {
      const parts = file.split(sep);
      if (!/\.[cm]?tsx?$/.test(file) || parts.includes("node_modules")) continue;
      scanned.push(["packages", name, "test", ...parts].join("/"));
    }
  }
  const offenders = scanned.filter((path) => {
    const text = readFileSync(join(root, path), "utf8");
    return dropsColumn.test(text) && rewindsVersion.test(text);
  });
  return { scanned, offenders };
}

function assertNoRollbacks(root: string): void {
  const { offenders } = scanFixtures(root);
  if (offenders.length) {
    assert.fail(offenders.map((path) => `${path}: build the old schema with openLegacyDb from ${helper}`).join("\n"));
  }
}

test("only a file that both drops a column and rewinds the schema version is refused", () => {
  const root = mkdtempSync(join(tmpdir(), "churn-legacy-fixtures-"));
  try {
    // Split, so that this file does not itself hold both patterns.
    const rewind = ["UPDATE", "schema_version SET version = 1"].join(" ");
    const drop = "ALTER TABLE operations DROP COLUMN follow_up";
    const write = (path: string, ...statements: string[]) => {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), statements.map((sql) => `db.exec("${sql}");\n`).join(""));
    };
    const offender = "packages/agents/test/unit/rollback.test.ts";
    const passing = [
      "packages/agents/test/unit/prefix.test.ts",
      "packages/agents/test/unit/version-only.test.ts",
      "packages/agents/test/unit/drop-only.test.ts",
    ] as const;
    write(offender, drop, rewind);
    write(passing[0], "INSERT INTO schema_version VALUES (1)");
    write(passing[1], rewind);
    write(passing[2], drop);
    assert.throws(() => assertNoRollbacks(root), (error: Error) => {
      assert.ok(error.message.includes(offender));
      assert.ok(error.message.includes(helper));
      for (const path of passing) assert.equal(error.message.includes(path), false, path);
      return true;
    });
    rmSync(join(root, offender));
    assertNoRollbacks(root);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("no test of the repository rolls the current schema back", () => {
  const root = fileURLToPath(new URL("../../../../", import.meta.url));
  assertNoRollbacks(root);
  assert.ok(scanFixtures(root).scanned.includes("packages/cli/test/unit/report-driver.test.ts"));
  assert.ok(existsSync(join(root, helper)));
});
