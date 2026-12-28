// A switch publishes a release only with a whole copy of every database from before it.
import { cli, root } from "../env.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync, writeSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { statePaths } from "@churn/journal";
import { createRequest, migrations, openDb } from "../../src/db.ts";
import { mainOf, readSelection, runtimeDir, schemaOf } from "../../src/release-state.ts";
import { backupDir, opens, restoreDatabase, rollBack, take } from "../../src/release-switch.ts";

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
    // Before the copies are read below, which leaves files of SQLite's beside them.
    assert.deepEqual(readdirSync(dir).sort(), ["0.sqlite", "1.sqlite", "backup.json"]);
    for (const [n, { file, version, sha256 }] of databases.entries()) {
      assert.equal(version, migrations.length);
      assert.equal(createHash("sha256").update(readFileSync(join(dir, file))).digest("hex"), sha256);
      assert.deepEqual(read(join(dir, file), "SELECT text FROM requests"), [{ text: `request ${n}` }]);
    }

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

const shorter = schema.slice(0, -1);
const names = ["projects/a/churn.sqlite", "projects/b/churn.sqlite"];

/** A database as the release with the shorter schema leaves it. */
function shortDb(project: string) {
  const paths = statePaths(process.env, project);
  mkdirSync(paths.root, { recursive: true });
  const db = new DatabaseSync(paths.db);
  db.exec("PRAGMA journal_mode = WAL; BEGIN");
  for (const migration of migrations.slice(0, shorter.length)) db.exec(migration);
  db.exec(`CREATE TABLE schema_version (version INTEGER NOT NULL);
    INSERT INTO schema_version VALUES (${shorter.length}); COMMIT`);
  db.close();
  return paths.db;
}

/** A write of the owner's work, in a table that no migration touches. */
function note(path: string, text: string) {
  const db = new DatabaseSync(path);
  db.exec("CREATE TABLE IF NOT EXISTS notes (text TEXT)");
  db.prepare("INSERT INTO notes VALUES (?)").run(text);
  db.close();
}

const notes = (path: string) => read(path, "SELECT text FROM notes").map((row) => row.text);
const version = (path: string) => read(path, "SELECT version FROM schema_version")[0]!.version;
const migrate = (path: string) => openDb(path).close();

/** A stand-in for the code of a release, which a rollback to it needs. */
function install(top: string, id: string) {
  const main = mainOf(runtimeDir(top, id));
  mkdirSync(dirname(main), { recursive: true });
  writeFileSync(main, "");
}

/** Two databases, taken from release r0 to r1, whose schema is `ids`, with a note from before and after. */
async function updated(name: string, ids = schema) {
  const top = fresh(name);
  install(top, "r0");
  const paths = [shortDb("a"), shortDb("b")] as const;
  await take(top, release("r0", shorter), "/source", undefined);
  for (const path of paths) note(path, "before");
  const selection = await take(top, release("r1", ids), "/source", readSelection(top));
  for (const path of paths) note(path, "after");
  return { top, paths, selection };
}

test("a compatible rollback keeps later writes, and can itself be rolled back", async () => {
  const { top, paths, selection } = await updated("compatible");
  const back = await rollBack(top, selection);
  assert.deepEqual(readSelection(top), back);
  assert.deepEqual([back.current.id, back.previous], ["r0", selection.current]);
  assert.notEqual(back.backup, selection.backup);
  assert.ok(shim()!.includes(mainOf(runtimeDir(top, "r0"))));
  for (const path of paths) assert.deepEqual(notes(path), ["before", "after"]);

  install(top, "r1");
  const again = await rollBack(top, back);
  assert.deepEqual([again.current.id, again.previous?.id], ["r1", "r0"]);
  for (const path of paths) assert.deepEqual(notes(path), ["before", "after"]);
});

test("a second rollback that began before the first one ended does not undo it", async () => {
  const { top, selection } = await updated("twice");
  install(top, "r1");
  const back = await rollBack(top, selection);
  await assert.rejects(rollBack(top, selection), /another update ran meanwhile/);
  assert.deepEqual(readSelection(top), back);
});

test("a rollback to a release that is gone changes nothing", async () => {
  const { top, paths, selection } = await updated("gone");
  paths.forEach(migrate);
  const runtime = runtimeDir(top, "r0");
  rmSync(runtime, { recursive: true });
  const before = shim();
  const backups = readdirSync(join(top, "releases/backups"));
  for (const restore of [false, true]) {
    await assert.rejects(rollBack(top, selection, { restore }), (error: Error) =>
      error.message.includes("commit-of-r0") && error.message.includes(runtime));
  }
  assert.deepEqual(readSelection(top), selection);
  assert.equal(shim(), before);
  assert.deepEqual(readdirSync(join(top, "releases/backups")), backups);
  for (const path of paths) assert.deepEqual([version(path), notes(path)], [migrations.length, ["before", "after"]]);
});

test("an incompatible rollback restores only what the previous release cannot open, when told to", async () => {
  const { top, paths: [a, b], selection } = await updated("incompatible");
  migrate(a);
  await assert.rejects(rollBack(top, selection), (error: Error) =>
    error.message.includes(`cannot open ${names[0]}.`) && /--restore-backup.*is lost/.test(error.message));
  assert.deepEqual(readSelection(top), selection);
  assert.deepEqual([version(a), notes(a)], [migrations.length, ["before", "after"]]);

  const back = await rollBack(top, selection, { restore: true });
  assert.deepEqual([back.current.id, back.restoring], ["r0", undefined]);
  assert.deepEqual([version(a), notes(a)], [shorter.length, ["before"]]);
  assert.deepEqual(notes(b), ["before", "after"]);
  // What the restore discarded is in the new set.
  assert.deepEqual(notes(join(backupDir(top, back.backup!), "0.sqlite")), ["before", "after"]);

  install(top, "r1");
  assert.equal((await rollBack(top, back)).current.id, "r1");
  assert.deepEqual(notes(a), ["before"]);
});

test("a missing or altered copy refuses, and so does a database made since the update", async () => {
  const { top, paths: [a], selection } = await updated("refusals");
  migrate(a);
  const copy = join(backupDir(top, selection.backup!), "0.sqlite");
  const whole = readFileSync(copy);
  const refused = async (diagnostic: RegExp) => {
    await assert.rejects(rollBack(top, selection, { restore: true }), diagnostic);
    assert.deepEqual(readSelection(top), selection);
    assert.deepEqual(notes(a), ["before", "after"]);
  };

  rmSync(copy);
  await refused(/missing or altered/);
  writeFileSync(copy, Buffer.concat([whole, Buffer.from("x")]));
  await refused(/missing or altered/);
  writeFileSync(copy, whole);
  const made = statePaths(process.env, "c").db;
  migrate(made);
  await refused(/has no copy of projects\/c\/churn\.sqlite/);
  assert.equal(version(made), migrations.length);
});

test("a restore that fails halfway leaves every other command refused until a second run", async () => {
  const { top, paths, selection } = await updated("halfway");
  paths.forEach(migrate);
  let restored = 0;
  const restoreOne: typeof restoreDatabase = async (from, to) => {
    if (restored++) throw new Error("disk full");
    await restoreDatabase(from, to);
  };
  await assert.rejects(rollBack(top, selection, { restore: true, restoreOne }), /disk full/);
  const half = readSelection(top)!;
  assert.deepEqual([half.current, half.restoring?.databases], [selection.current, names]);
  assert.deepEqual(paths.map(version), [shorter.length, migrations.length]);

  const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { cwd: root, encoding: "utf8" });
  assert.match(run("outbox", "--json").stderr, /churn update --rollback --restore-backup/);
  // `update` goes on to the selected release, which this test has not made.
  assert.match(run("update").stderr, /is missing from/);
  await assert.rejects(rollBack(top, half), /has not finished/);
  await assert.rejects(take(top, release("r2"), "/source", half), /has not finished/);

  const back = await rollBack(top, half, { restore: true });
  assert.deepEqual([back.current.id, back.restoring, back.backup], ["r0", undefined, half.restoring!.saved]);
  for (const path of paths) assert.deepEqual([version(path), notes(path)], [shorter.length, ["before"]]);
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
