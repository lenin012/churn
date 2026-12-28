// A switch publishes a release only with a whole copy of every database from before it.
import { root } from "./env.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { statePaths } from "@churn/journal";
import { createRequest, migrations, openDb } from "../src/db.ts";
import { mainOf, readSelection, runtimeDir, schemaOf } from "../src/release-state.ts";
import { backupDir, opens, take } from "../src/release-switch.ts";

const schema = schemaOf(migrations);
const release = (id: string, ids = schema) => ({ id, commit: `commit-of-${id}`, schema: ids });

/** A state folder of its own, which this process then uses. */
function fresh(name: string) {
  const top = join(root, name);
  process.env.CHURN_STATE_DIR = top;
  mkdirSync(top, { recursive: true });
  return top;
}

const shim = () => {
  const path = statePaths(process.env).churn;
  return existsSync(path) ? readFileSync(path, "utf8") : undefined;
};

/** A database at the first version of the schema. */
function oldDb(project: string) {
  const paths = statePaths(process.env, project);
  mkdirSync(paths.root, { recursive: true });
  const db = new DatabaseSync(paths.db);
  db.exec(migrations[0]!);
  db.exec("CREATE TABLE schema_version (version INTEGER NOT NULL); INSERT INTO schema_version VALUES (1);");
  db.close();
  return paths.db;
}

function read(path: string, sql: string) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return db.prepare(sql).all().map((row) => ({ ...row }));
  } finally {
    db.close();
  }
}

test("a release opens a database that is no newer than it and was written by the same migrations", () => {
  assert.ok(opens(["a", "b"], ["a", "b"], 2));
  assert.ok(opens(["a", "b", "c"], ["a", "b"], 2));
  assert.ok(opens(["a"], ["a", "b"], 1));
  assert.ok(!opens(["a"], ["a", "b"], 2));
  assert.ok(!opens(["a", "x"], ["a", "b"], 2));
  assert.ok(!opens(["a", "b", "c"], ["a", "b"], 3));
});

test("the first release has no previous one, and a whole backup with what is still in a WAL", async () => {
  const top = fresh("first");
  const open = [statePaths(process.env), statePaths(process.env, "a")].map((paths, n) => {
    const db = openDb(paths.db);
    db.exec("PRAGMA wal_autocheckpoint = 0");
    createRequest(db, { repo: "/r", text: `request ${n}` });
    // A running one would be work that refuses the switch.
    db.exec("UPDATE requests SET state = 'asked'");
    assert.ok(readFileSync(`${paths.db}-wal`).length > 0);
    return db;
  });
  try {
    const selection = await take(top, release("r1"), "/source", undefined);
    assert.deepEqual(readSelection(top), selection);
    assert.equal(selection.previous, null);
    assert.equal(selection.source, "/source");
    assert.ok(shim()!.includes(mainOf(runtimeDir(top, "r1"))));

    const dir = backupDir(top, selection.backup!);
    const { databases } = JSON.parse(readFileSync(join(dir, "backup.json"), "utf8"));
    assert.deepEqual(databases.map((entry: { path: string }) => entry.path), ["churn.sqlite", "projects/a/churn.sqlite"]);
    for (const [n, { file, version, sha256 }] of databases.entries()) {
      assert.equal(version, migrations.length);
      assert.equal(createHash("sha256").update(readFileSync(join(dir, file))).digest("hex"), sha256);
      assert.deepEqual(read(join(dir, file), "SELECT text FROM requests"), [{ text: `request ${n}` }]);
    }
    assert.deepEqual(readdirSync(dir).sort(), ["0.sqlite", "1.sqlite", "backup.json"]);

    const next = await take(top, release("r2"), "/source", selection);
    assert.deepEqual(next.previous, selection.current);
    assert.notEqual(next.backup, selection.backup);
    assert.ok(existsSync(backupDir(top, selection.backup!)));

    // The selection that this update began with is no longer the one.
    await assert.rejects(take(top, release("r3"), "/source", selection), /another update ran meanwhile/);
    assert.deepEqual(readSelection(top), next);
  } finally {
    for (const db of open) db.close();
  }
});

test("a corrupt database fails the backup, and the selection and shim stay", async () => {
  const top = fresh("corrupt");
  const first = await take(top, release("r1"), "/source", undefined);
  const before = shim();

  // A table that nothing reads before the check of the copy.
  const path = oldDb("bad");
  const db = new DatabaseSync(path);
  db.exec("CREATE TABLE junk (text TEXT); INSERT INTO junk VALUES ('x')");
  const page = Number(db.prepare("SELECT rootpage FROM sqlite_schema WHERE name = 'junk'").get()!.rootpage);
  const size = Number(db.prepare("PRAGMA page_size").get()!.page_size);
  db.close();
  const file = openSync(path, "r+");
  writeSync(file, Buffer.alloc(size, 0xff), 0, size, (page - 1) * size);
  closeSync(file);

  await assert.rejects(take(top, release("r2"), "/source", first), (error: Error) =>
    error.message.includes(`cannot back up ${path}`));
  assert.deepEqual(readSelection(top), first);
  assert.equal(shim(), before);
  assert.deepEqual(readdirSync(join(top, "releases/backups")), [first.backup]);
});

test("a candidate with an older or a diverging schema is refused", async () => {
  const top = fresh("refused");
  openDb(statePaths(process.env).db).close();
  for (const ids of [schema.slice(0, -1), ["another", ...schema.slice(1)]]) {
    await assert.rejects(take(top, release("r1", ids), "/source", undefined), /cannot open .*churn update --rollback/);
  }
  assert.equal(readSelection(top), undefined);
  assert.equal(shim(), undefined);
  assert.ok(!existsSync(join(top, "releases/backups")));
});

test("no live database is migrated", async () => {
  const top = fresh("old");
  const path = oldDb("old");
  const selection = await take(top, release("r1"), "/source", undefined);
  const copy = join(backupDir(top, selection.backup!), "0.sqlite");
  for (const database of [path, copy]) {
    assert.deepEqual(read(database, "SELECT version FROM schema_version"), [{ version: 1 }]);
  }
});
