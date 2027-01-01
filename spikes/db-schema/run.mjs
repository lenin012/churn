// Reruns every measurement of REPORT.md in a fresh scratch directory. It needs the npm registry.
//   node spikes/db-schema/run.mjs            (re-executes itself with Node 24 from ~/.nvm, or from $NODE24)
//   UPDATE=1 node spikes/db-schema/run.mjs   rewrites the checked-in primary/migration.sql
// It reads packages/cli/src and writes nothing in the repository without UPDATE=1. Run `npm ci` at the root first: the
// release-switch and release-info cases load the workspace packages.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const product = resolve(here, "../../packages/cli/src");

if (!process.versions.node.startsWith("24.")) {
  const node24 = process.env.NODE24 ?? join(homedir(), ".nvm/versions/node/v24.20.0/bin/node");
  assert(existsSync(node24), "Node 24 is needed: set NODE24 to its binary");
  const { status } = spawnSync(node24, [fileURLToPath(import.meta.url)], { stdio: "inherit" });
  process.exit(status ?? 1);
}

const scratch = mkdtempSync(join(tmpdir(), "db-schema-"));
const bin = dirname(process.execPath);
const env = { ...process.env, PATH: `${bin}:${process.env.PATH}` };
const sh = (command, args, cwd = scratch) => execFileSync(command, args, { cwd, env, encoding: "utf8" });
const node = (args, cwd) => sh(process.execPath, args, cwd);
const section = (title) => console.log(`\n== ${title}`);
const show = (label, value) => console.log(`${label}: ${typeof value === "string" ? value : JSON.stringify(value)}`);
const write = (path, text) => {
  mkdirSync(dirname(join(scratch, path)), { recursive: true });
  writeFileSync(join(scratch, path), text);
};
const load = (path) => import(pathToFileURL(join(scratch, path)).href);
const plain = (value) => JSON.parse(JSON.stringify(value));
const thrown = (run) => {
  try {
    run();
  } catch (error) {
    return error;
  }
  assert.fail("nothing was thrown");
};
// For a rollback probe: an earlier failure inside `run` is another error, and fails the run.
const rolledBack = (run) => {
  const meant = new Error("meant to roll back");
  assert.strictEqual(thrown(() => run(() => {
    throw meant;
  })), meant);
};

section("versions and scratch install");
const pins = ["drizzle-orm@1.0.0-rc.6", "drizzle-kit@1.0.0-rc.6", "typescript@7.1.2", "@types/node@24.19.5"];
write("package.json", JSON.stringify({ private: true, type: "module" }));
show("scratch", scratch);
show("node", process.version);
show("npm", sh("npm", ["--version"]).trim());
show("install", `npm install --save-exact --ignore-scripts ${pins.join(" ")}`);
sh("npm", ["install", "--save-exact", "--ignore-scripts", "--no-audit", "--no-fund", ...pins]);

section("the excluded paths: registry versions, stable Drizzle, Prisma 8 and Prisma 7");
for (const name of ["prisma", "drizzle-orm", "drizzle-kit"]) show(`npm view ${name} version`, sh("npm", ["view", name, "version"]).trim());
show("npm view @prisma/orm-sqlite dist-tags", plain(JSON.parse(sh("npm", ["view", "@prisma/orm-sqlite", "dist-tags", "--json"]))));
const install = (dir, packages) => {
  write(`${dir}/package.json`, JSON.stringify({ private: true, type: "module" }));
  show(`${dir}: install`, `npm install --save-exact --ignore-scripts ${packages.join(" ")}`);
  sh("npm", ["install", "--save-exact", "--ignore-scripts", "--no-audit", "--no-fund", ...packages], join(scratch, dir));
  return join(scratch, dir, "node_modules");
};
const stable = install("stable", ["drizzle-orm@0.45.4"]);
assert(!existsSync(join(stable, "drizzle-orm/node-sqlite")));
show("drizzle-orm 0.45.4 has a node-sqlite driver", false);
const eight = install("prisma8", ["@prisma/orm-sqlite@8.0.1-ea.0", "@prisma/orm-target-sqlite@8.0.1-ea.0", "@prisma/orm-framework@8.0.1",
  "@prisma/orm-family-sql@8.0.1", "@prisma/orm-toolchain@8.0.1", "temporal-polyfill@1.0.9"]);
const grep = (file, pattern) => readFileSync(file, "utf8").split("\n").filter((line) => pattern.test(line)).map((line) => `  ${line.trim()}`).join("\n");
const dist = join(eight, "@prisma/orm-sqlite/dist");
const types = join(dist, readdirSync(dist).find((f) => /^sqlite-(?!static).*\.d\.mts$/.test(f)));
console.log(grep(types, /^\s*transaction<R>|connect\(bindingInput|readonly path\?: string/));
const driver = join(eight, "@prisma/orm-target-sqlite/dist/driver__runtime.mjs");
console.log(grep(driver, /new DatabaseSync|this\.db\.exec\("BEGIN|async beginTransaction/));
const seven = install("prisma7", ["@prisma/client@7.10.1", "prisma@7.10.1", "@prisma/adapter-better-sqlite3@7.10.1"]);
write("prisma7/schema.prisma", `generator client {
  provider = "prisma-client"
  output = "./generated"
  importFileExtension = "ts"
}
datasource db {
  provider = "sqlite"
}
model CommandKey {
  key String @id
}
`);
node([join(seven, "prisma/build/index.js"), "generate", "--schema", "schema.prisma"], join(scratch, "prisma7"));
show("prisma 7 generated files", readdirSync(join(scratch, "prisma7/generated"), { recursive: true }).filter((f) => f.endsWith(".ts")).length);
console.log(grep(join(scratch, "prisma7/generated/internal/class.ts"), /^\s*\$transaction</));
show("prisma 7 adapter dependencies", JSON.parse(readFileSync(join(seven, "@prisma/adapter-better-sqlite3/package.json"), "utf8")).dependencies);

for (const file of ["home-patches.ts", "outbox.ts", "primary/schema.ts"]) {
  mkdirSync(dirname(join(scratch, file)), { recursive: true });
  cpSync(join(here, file), join(scratch, file));
}
for (const file of ["connection.ts", "migrations.ts", "locks.ts"]) cpSync(join(product, "db", file), join(scratch, file));

const kit = "node_modules/drizzle-kit/bin.js";
const generate = (schema, out) =>
  node([kit, "generate", "--dialect", "sqlite", "--schema", schema, "--out", out]);
const folders = (out) => readdirSync(join(scratch, out)).sort();
const sqlOf = (out, n) => readFileSync(join(scratch, out, folders(out)[n], "migration.sql"), "utf8").trim();
const artifact = (revision1, revision2) => `-- revision 1\n${revision1}\n\n-- revision 1 to 2\n${revision2}\n`;
const checkArtifact = (path, text) => {
  if (process.env.UPDATE) writeFileSync(join(here, path), text);
  assert.equal(readFileSync(join(here, path), "utf8"), text, `${path} differs from the regenerated SQL`);
  show("matches the checked-in file", path);
};
const removePatchPath = (text) => {
  const edited = text.replace(/^ *patchPath: text\("patch_path"\),\n/m, "");
  assert.notEqual(edited, text);
  return edited;
};

section("primary: generate revision 1 and the diff to revision 2");
const revision2 = readFileSync(join(scratch, "primary/schema.ts"), "utf8");
write("primary/schema.ts", removePatchPath(revision2));
show("command", `node ${kit} generate --dialect sqlite --schema primary/schema.ts --out primary/out`);
generate("primary/schema.ts", "primary/out");
write("primary/schema.ts", revision2);
// The folder names start with a time to the second.
await new Promise((done) => setTimeout(done, 1100));
generate("primary/schema.ts", "primary/out");
assert.equal(folders("primary/out").length, 2);
const [baseline, diff] = [sqlOf("primary/out", 0), sqlOf("primary/out", 1)];
show("artifacts", folders("primary/out").map((folder) => `${folder}/{${readdirSync(join(scratch, "primary/out", folder))}}`));
console.log(artifact(baseline, diff));
checkArtifact("primary/migration.sql", artifact(baseline, diff));

const seed = (db) => db.exec(`INSERT INTO orders (order_id, repo, state) VALUES ('t/o', '/repo', 'open');
  INSERT INTO home_patches (order_id, base_commit) VALUES ('t/o', 'base')`);
const open = (path, options) => new DatabaseSync(join(scratch, path), { timeout: 5_000, enableForeignKeyConstraints: true, ...options });

section("primary: apply, seed, apply the diff");
const db = open("primary.sqlite");
db.exec("PRAGMA journal_mode = WAL");
show("apply", `new DatabaseSync(path).exec(<revision 1>), seed, .exec(<revision 1 to 2>), where the SQL is that of primary/migration.sql`);
db.exec(baseline);
seed(db);
show("columns before the diff", db.prepare("SELECT name FROM pragma_table_info('home_patches')").all().map((c) => c.name));
assert(!db.prepare("SELECT * FROM pragma_table_info('home_patches')").all().some((c) => c.name === "patch_path"));
db.exec(diff);
const seeded = plain(db.prepare("SELECT * FROM home_patches").get());
assert.equal(seeded.patch_path, null);
assert.equal(seeded.base_commit, "base");
show("row after the diff", seeded);

section("primary: typed operations on the same DatabaseSync, loaded by type stripping");
assert.deepEqual(process.execArgv, []);
const { homePatchOf, writePatch, orm } = await load("home-patches.ts");
const { once, savedResult } = await load("outbox.ts");
const { transaction, readSnapshot } = await load("connection.ts");
assert.equal(orm(db).$client, db);
assert.equal(homePatchOf(db, "missing"), undefined);
show("missing row", "undefined");
const before = homePatchOf(db, "t/o");
assert.deepEqual(before, { base: "base", patch: null, reviewed: false, proposed: null, tree: null });
show("read", before);
writePatch(db, "t/o", "t/o/a/1", "patch.diff", "2027-01-01T00:00:00.000Z");
assert.equal(homePatchOf(db, "t/o").patch, "patch.diff");
show("read after the typed write", homePatchOf(db, "t/o"));
show("raw row", plain(db.prepare("SELECT patch_path, ready_at, reviewed FROM home_patches").get()));

const keys = () => Number(db.prepare("SELECT count(*) AS n FROM command_keys").get().n);
let runs = 0;
const first = once(db, "say", "k", () => ({ n: ++runs }));
const repeat = once(db, "say", "k", () => ({ n: ++runs }));
assert.deepEqual([first, repeat, runs], [{ result: { n: 1 }, repeated: false }, { result: { n: 1 }, repeated: true }, 1]);
assert.equal(typeof first.then, "undefined");
show("first call", first);
show("repeat", repeat);

const patchNow = () => db.prepare("SELECT patch_path AS p FROM home_patches").get().p;
const rewrite = (path) => writePatch(db, "t/o", "t/o/a/2", path, "later");
rolledBack((fail) => once(db, "say", "throws", () => {
  rewrite("lost.diff");
  assert.deepEqual([patchNow(), keys()], ["lost.diff", 1]);
  fail();
}));
assert.deepEqual([patchNow(), keys(), db.isTransaction], ["patch.diff", 1, false]);
show("a throw in the callback", "neither the key nor the write stayed");
rolledBack((fail) => transaction(db, () => {
  assert.deepEqual(once(db, "say", "inner", () => {
    rewrite("lost.diff");
    return "done";
  }), { result: "done", repeated: false });
  assert.deepEqual([patchNow(), keys()], ["lost.diff", 2]);
  fail();
}));
assert.deepEqual([patchNow(), keys()], ["patch.diff", 1]);
show("an outer rollback after a successful inner call", "neither stayed");

section("absence and nullability");
writePatch(db, "missing", "a", "b", "c");
assert.equal(homePatchOf(db, "missing"), undefined);
assert.equal(patchNow(), "patch.diff");
show("a typed write for a missing row", "changes nothing and does not throw");
const unkeyed = [once(db, "say", undefined, () => 1), once(db, "say", undefined, () => 2)];
assert.deepEqual([...unkeyed, keys()], [{ result: 1, repeated: false }, { result: 2, repeated: false }, 1]);
show("no key, twice", unkeyed);
const nulls = [once(db, "say", "null", () => null), once(db, "say", "null", () => "ran again")];
assert.deepEqual(nulls, [{ result: null, repeated: false }, { result: null, repeated: true }]);
show("a null result, twice", nulls);
const nothing = thrown(() => once(db, "say", "undefined", () => {
  rewrite("lost.diff");
}));
assert.deepEqual([patchNow(), keys()], ["patch.diff", 2]);
assert.match(nothing.cause.message, /NOT NULL constraint failed: command_keys\.result/);
show("a keyed callback that returns undefined throws, and neither stays", nothing.cause?.message ?? nothing.message);
db.exec("UPDATE home_patches SET reviewed = 1, proposed_path = 'p', tree = 't'");
const reviewed = homePatchOf(db, "t/o");
assert.deepEqual(reviewed, { base: "base", patch: "patch.diff", reviewed: true, proposed: "p", tree: "t" });
show("every nullable column set, reviewed = 1", reviewed);

section("boundary: a saved result is JSON of unknown shape");
db.exec(`INSERT INTO command_keys VALUES ('say', 'odd', '{"other":true}', 'at')`);
const isN = (value) => typeof value?.n === "number";
const unchecked = once(db, "say", "odd", () => ({ n: 0 })).result;
assert.deepEqual(unchecked, { other: true });
show("once without a check returns", unchecked);
const shape = thrown(() => once(db, "say", "odd", () => ({ n: 0 }), isN)).message;
assert.match(shape, /has another shape/);
show("once with a check throws", shape);
assert.equal(savedResult(db, "say", "none"), undefined);
show("savedResult of no key", "undefined");

section("Drizzle's own transaction() and errors");
const { commandKeys } = await load("primary/schema.ts");
const row = (key) => ({ command: "say", key, result: "1", at: "at" });
const nested = thrown(() => transaction(db, () => orm(db).transaction(() => 1)));
assert.match(nested.cause?.message ?? nested.message, /within a transaction/);
show("inside transaction()", nested.cause?.message ?? nested.message);
let release;
const held = new Promise((done) => (release = done));
const meant = new Error("meant to roll back");
const pending = orm(db).transaction(async (tx) => {
  await held;
  tx.insert(commandKeys).values(row("async")).run();
  throw meant;
}, { behavior: "immediate" });
assert.equal(db.isTransaction, false);
show("async callback: in a transaction after transaction() returned", db.isTransaction);
release();
await assert.rejects(pending, (error) => error === meant);
const survived = Boolean(savedResult(db, "say", "async"));
assert.equal(survived, true);
show("async callback: its write stayed although it threw", survived);
const duplicate = thrown(() => orm(db).insert(commandKeys).values(row("k")).run());
show("a constraint error", { class: duplicate.constructor.name, errcode: duplicate.errcode ?? null, causeErrcode: duplicate.cause?.errcode });
assert.deepEqual([duplicate.errcode, duplicate.cause?.errcode], [undefined, 1555]);

// admission.ts calls savedResult on a database from before keys, and matches the message of what it throws.
const empty = new DatabaseSync(":memory:");
const missing = thrown(() => savedResult(empty, "say", "k"));
assert(readFileSync(join(product, "admission.ts"), "utf8").includes("/no such table/.test((error as Error).message)"));
assert.equal(/no such table/.test(missing.message), false);
assert.match(missing.cause.message, /no such table/);
show("savedResult on a database without command_keys: message matches /no such table/", false);
show("its message", missing.message.split("\n")[0].slice(0, 80));
show("its cause", missing.cause.message);
empty.close();

const early = transaction(db, async () => {
  await null;
});
assert.equal(db.isTransaction, false);
show("the product's transaction() with an async callback: still open on return", db.isTransaction);
await early;

section("BEGIN IMMEDIATE with two handles, and a read snapshot");
const other = open("primary.sqlite", { timeout: 0 });
transaction(db, () => {
  rewrite("held.diff");
  const busy = thrown(() => transaction(other, () => assert.fail("ran")));
  assert.equal(busy.errcode, 5);
  show("second handle, transaction()", { errcode: busy.errcode, message: busy.message });
  const write = thrown(() => writePatch(other, "t/o", "a", "b", "c"));
  assert.equal(write.cause?.errcode, 5);
  show("second handle, typed write", { errcode: write.errcode ?? null, causeErrcode: write.cause?.errcode });
  assert.equal(homePatchOf(other, "t/o").patch, "patch.diff");
  show("second handle, typed read", "sees the committed value");
});
assert.equal(homePatchOf(other, "t/o").patch, "held.diff");
readSnapshot(other, () => {
  assert.equal(homePatchOf(other, "t/o").patch, "held.diff");
  rewrite("newer.diff");
  assert.equal(homePatchOf(other, "t/o").patch, "held.diff");
});
assert.equal(homePatchOf(other, "t/o").patch, "newer.diff");
show("readSnapshot", "typed reads stayed on one state");
assert.equal(db.prepare("PRAGMA journal_mode").get().journal_mode, "wal");
assert.equal(db.prepare("PRAGMA foreign_keys").get().foreign_keys, 1);
assert.match(thrown(() => db.exec("INSERT INTO home_patches (order_id, base_commit) VALUES ('none', 'b')")).message, /FOREIGN KEY/);
show("WAL and foreign keys", "on, and a row without its order is refused");

section("lock file, on its own database");
const { lock, locked } = await load("locks.ts");
const lockFile = join(scratch, "line.lock");
assert.equal(locked(lockFile), false);
const unlock = lock(lockFile);
const asked = performance.now();
assert.equal(locked(lockFile), true);
const waited = performance.now() - asked;
assert(waited < 1000, "locked() waited");
show("locked() while held", `true after ${waited.toFixed(1)} ms`);
unlock();
assert.equal(locked(lockFile), false);
show("after release", "false");

section("Drizzle's migrator, which the prototype does not use");
const { migrate } = await import(pathToFileURL(join(scratch, "node_modules/drizzle-orm/node-sqlite/migrator.js")).href);
const { drizzle } = await import(pathToFileURL(join(scratch, "node_modules/drizzle-orm/node-sqlite/index.js")).href);
const migrated = open("migrator.sqlite");
migrate(drizzle({ client: migrated }), { migrationsFolder: join(scratch, "primary/out") });
show("its tables", migrated.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all().map((t) => t.name));
migrated.close();
const { openDb } = await load("connection.ts");
const foreign = thrown(() => openDb(join(scratch, "migrator.sqlite"))).message;
assert.match(foreign, /is not a factory database/);
show("openDb of the product on that file", foreign.replace(scratch, "<scratch>"));

section("a rename, without a terminal");
write("primary/renamed.ts", revision2.replace("tree: text(),", 'tree: text("tree_sha"),'));
cpSync(join(scratch, "primary/out"), join(scratch, "rename-out"), { recursive: true });
const rename = spawnSync(process.execPath, [kit, "generate", "--dialect", "sqlite", "--schema", "primary/renamed.ts", "--out", "rename-out"],
  { cwd: scratch, env, encoding: "utf8", input: "" });
assert.equal(rename.status, 2);
show("exit", rename.status);
console.log(`${rename.stdout}${rename.stderr}`.trim().slice(0, 1200));
show("migration folders afterwards", folders("rename-out").length);

section("a change that needs a table rebuild, through openDb of the product");
write("primary/schema3.ts", revision2.replace("repo: text().notNull(),", "repo: text(),"));
cpSync(join(scratch, "primary/out"), join(scratch, "rebuild-out"), { recursive: true });
await new Promise((done) => setTimeout(done, 1100));
generate("primary/schema3.ts", "rebuild-out");
const rebuild = sqlOf("rebuild-out", 2);
console.log(rebuild);
const runtime = async (name, list) => {
  write(`${name}/migrations.ts`, `export const migrations: string[] = ${JSON.stringify(list)};\n`);
  cpSync(join(product, "db/connection.ts"), join(scratch, name, "connection.ts"));
  return load(`${name}/connection.ts`);
};
const two = await runtime("two", [baseline, diff]);
const filled = two.openDb(join(scratch, "rebuild.sqlite"));
seed(filled);
filled.close();
const three = await runtime("three", [baseline, diff, rebuild]);
const rebuilt = thrown(() => three.openDb(join(scratch, "rebuild.sqlite"))).message;
assert.match(rebuilt, /FOREIGN KEY constraint failed/);
show("openDb with a referenced row", rebuilt);
const after = two.openDb(join(scratch, "rebuild.sqlite"));
assert.equal(two.schemaVersion(after), 2);
show("version afterwards", 2);
after.close();

// What openDb would have to do instead: the pragma before BEGIN, and a foreign key check before COMMIT.
const patched = open("rebuild.sqlite");
patched.exec("PRAGMA foreign_keys = OFF");
transaction(patched, () => {
  patched.exec(rebuild);
  assert.deepEqual(patched.prepare("PRAGMA foreign_key_check").all(), []);
});
patched.exec("PRAGMA foreign_keys = ON");
assert.equal(patched.prepare("SELECT \"notnull\" AS n FROM pragma_table_info('orders') WHERE name = 'repo'").get().n, 0);
assert.equal(patched.prepare("SELECT count(*) AS n FROM home_patches JOIN orders USING (order_id)").get().n, 1);
assert.match(thrown(() => patched.exec("INSERT INTO home_patches (order_id, base_commit) VALUES ('none', 'b')")).message, /FOREIGN KEY/);
show("the same SQL with foreign keys off outside the transaction", "applies, rows stay, foreign_key_check is empty");
patched.close();

section("restated baseline: version, DDL, prefixes, newer refusal, rollback");
const one = await runtime("one", [baseline]);
const broken = await runtime("broken", [baseline, `${diff}\nnot sql;`]);
one.openDb(join(scratch, "floor.sqlite")).close();
assert.match(thrown(() => broken.openDb(join(scratch, "floor.sqlite"))).message, /syntax error/);
const kept = one.openDb(join(scratch, "floor.sqlite"));
assert.equal(one.schemaVersion(kept), 1);
assert(!kept.prepare("PRAGMA table_info(home_patches)").all().some((c) => c.name === "patch_path"));
kept.close();
show("a failing migration", "version stays 1 and the column it added is gone");
two.openDb(join(scratch, "floor.sqlite")).close();
show("appended migration on an equal prefix", "opens at version 2");
const older = thrown(() => one.openDb(join(scratch, "floor.sqlite"))).message;
assert.match(older, /newer than this churn/);
show("older list on the newer database", older.replace(scratch, "<scratch>"));

const { migrations } = await load("migrations.ts");
// The two functions of the release switch, copied. Their modules import workspace packages, so they are not loaded.
assert(readFileSync(join(product, "release-state.ts"), "utf8").includes('createHash("sha256").update(migration).digest("hex").slice(0, 12)'));
assert(readFileSync(join(product, "release-switch.ts"), "utf8").includes("version <= target.length && isDeepStrictEqual(target.slice(0, version), by.slice(0, version))"));
const schemaOf = (list) => list.map((m) => createHash("sha256").update(m).digest("hex").slice(0, 12));
const opens = (target, by, version) => version <= target.length && JSON.stringify(target.slice(0, version)) === JSON.stringify(by.slice(0, version));
const legacy = schemaOf(migrations);
const floor = schemaOf([baseline]);
const next = schemaOf([baseline, diff]);
const cases = {
  "floor+1 opens a floor database": opens(next, floor, 1),
  "rollback to floor, database still at 1": opens(floor, next, 1),
  "rollback to floor, database at 2": opens(floor, next, 2),
  "a changed baseline on a floor database": opens(schemaOf([`${baseline} `]), floor, 1),
  [`floor opens a legacy database at ${migrations.length}`]: opens(floor, legacy, migrations.length),
  "floor opens a legacy database at 1": opens(floor, legacy, 1),
  "floor opens a database with no migration (version 0)": opens(floor, legacy, 0),
};
assert.deepEqual(Object.values(cases), [true, true, false, false, false, false, true]);
show("release-switch opens()", cases);

section("the real schema: replay the migrations, introspect with drizzle-kit pull, regenerate");
const replayed = new DatabaseSync(join(scratch, "legacy.sqlite"));
for (const migration of migrations) replayed.exec(migration);
node([kit, "pull", "--dialect", "sqlite", "--url", "legacy.sqlite", "--out", "pulled"]);
const regenerated = new DatabaseSync(":memory:", { enableForeignKeyConstraints: false });
generate("pulled/schema.ts", "pulled-out");
regenerated.exec(sqlOf("pulled-out", 0));
const normal = (sql) => sql.replaceAll(/[`"]/g, "").replaceAll(/\s+/g, "").toLowerCase().replace(/;$/, "");
const checksOf = (sql) => [...sql.matchAll(/\bCHECK\s*\(/g)].map((match) => {
  let depth = 1;
  let end = match.index + match[0].length;
  for (; depth; end++) depth += sql[end] === "(" ? 1 : sql[end] === ")" ? -1 : 0;
  return normal(sql.slice(match.index + match[0].length, end - 1));
});
const facts = (db) => {
  const tables = db.prepare("SELECT name, sql FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all();
  const indexes = db.prepare("SELECT sql FROM sqlite_schema WHERE type = 'index' AND sql IS NOT NULL").all();
  const each = (pragma, map) => tables.flatMap((t) => db.prepare(`PRAGMA ${pragma}("${t.name}")`).all().map((r) => `${t.name}:${map(r)}`)).sort();
  return {
    tables: tables.length,
    columns: each("table_xinfo", (c) => [c.name, c.type.toUpperCase(), c.notnull, String(c.dflt_value), c.pk].join("|")),
    // `REFERENCES orders` names no column, and means the primary key.
    foreignKeys: each("foreign_key_list", (f) => [f.from, f.table,
      f.to ?? db.prepare(`PRAGMA table_info("${f.table}")`).all().filter((c) => c.pk).sort((a, b) => a.pk - b.pk)[f.seq].name,
      f.on_delete].join("|")),
    checkTexts: tables.flatMap((t) => checksOf(t.sql).map((c) => `${t.name}:${c}`)).sort(),
    indexTexts: indexes.map((i) => normal(i.sql)).sort(),
    autoincrement: tables.filter((t) => /AUTOINCREMENT/.test(t.sql)).length,
    // Every unique or indexed key, with the automatic indexes of inline UNIQUE and PRIMARY KEY, which have no SQL text.
    keys: each("index_list", (i) => [i.unique, i.partial, db.prepare(`PRAGMA index_xinfo("${i.name}")`).all()
      .filter((c) => c.key).map((c) => `${c.name ?? "<expression>"} ${c.coll}${c.desc ? " DESC" : ""}`).join(",")].join("|")),
    columnOrder: tables.map((t) => `${t.name}:${db.prepare(`PRAGMA table_xinfo("${t.name}")`).all().map((c) => c.name)}`).sort(),
    tableOptions: tables.map((t) => db.prepare("SELECT * FROM pragma_table_list WHERE name = ? AND schema = 'main'").get(t.name))
      .map((t) => `${t.name}:strict=${t.strict},withoutRowid=${t.wr}`).sort(),
    foreignKeyActions: each("foreign_key_list", (f) => [f.from, f.table, f.on_update, f.match].join("|")),
    clauses: tables.flatMap((t) => [...t.sql.matchAll(/\b(ON\s+CONFLICT\s+\w+|COLLATE\s+\w+|DEFERRABLE(\s+INITIALLY\s+\w+)?|GENERATED\s+ALWAYS)/gi)]
      .map((m) => `${t.name}:${m[0]}`)).sort(),
    triggersAndViews: db.prepare("SELECT name FROM sqlite_schema WHERE type IN ('trigger', 'view')").all().map((r) => r.name),
    indexes: indexes.length,
    partialIndexes: indexes.filter((i) => /\bWHERE\b/.test(i.sql)).length,
    expressionIndexes: indexes.filter((i) => /json_extract/.test(i.sql)).length,
  };
};
const [real, made] = [facts(replayed), facts(regenerated)];
for (const key of Object.keys(real)) {
  if (!Array.isArray(real[key])) {
    show(key, `replayed ${real[key]}, regenerated ${made[key]}`);
    continue;
  }
  const missing = real[key].filter((v) => !made[key].includes(v));
  show(key, `replayed ${real[key].length}, regenerated ${made[key].length}, not reproduced ${missing.length}`);
  if (key === "columns" && missing.length) {
    console.log(`  regenerated instead: ${made[key].filter((v) => !real[key].includes(v)).join("  ")}`);
  }
  if (key === "keys") console.log(missing.map((v) => `  ${v}`).join("\n"));
  else if (missing.length) console.log(`  e.g. ${missing.slice(0, 4).join("  ")}`);
}

section("keeping the migrations: Kit diffs against the snapshot that pull wrote, with no new baseline");
const appended = (label, source) => {
  write("pulled/next.ts", source);
  cpSync(join(scratch, "pulled"), join(scratch, label), { recursive: true });
  const had = readdirSync(join(scratch, label), { withFileTypes: true }).filter((f) => f.isDirectory()).length;
  const out = generate("pulled/next.ts", label);
  const dirs = readdirSync(join(scratch, label), { withFileTypes: true }).filter((f) => f.isDirectory()).map((f) => f.name).sort();
  return dirs.length === had ? out.trim().split("\n").at(-1) : readFileSync(join(scratch, label, dirs.at(-1), "migration.sql"), "utf8").trim();
};
const pulled = readFileSync(join(scratch, "pulled/schema.ts"), "utf8");
show("unchanged pulled schema", appended("same", pulled));
await new Promise((done) => setTimeout(done, 1100));
const grown = pulled.replace(/sqliteTable\("orders", \{\n/, '$&\tspikeColumn: text("spike_column"),\n');
assert.notEqual(grown, pulled);
const addition = appended("grown", grown);
console.log(addition);
assert.match(addition, /^ALTER TABLE `orders` ADD `spike_column` text;$/);
replayed.exec(addition);
show("the added migration applies to the replayed database", true);

section("the baseline: correct the schema, not the SQL, and keep Kit's folder");
const key = /columns: \[table\.operationId, table\.repo\]/;
assert.match(pulled, key);
// `pull` also drops inline UNIQUE constraints: put back each one that the regenerated database lacks.
const uniques = (db) => db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all().flatMap((t) =>
  db.prepare(`PRAGMA index_list("${t.name}")`).all().filter((i) => i.origin === "u").map((i) =>
    `${t.name}:${db.prepare(`PRAGMA index_info("${i.name}")`).all().map((c) => c.name)}`));
const lost = uniques(replayed).filter((u) => !uniques(regenerated).includes(u));
const camel = (name) => name.replaceAll(/_(\w)/g, (_, letter) => letter.toUpperCase());
let corrected = pulled.replace(key, "columns: [table.repo, table.operationId]");
for (const entry of lost) {
  const [table, columns] = entry.split(":");
  const constraint = `unique().on(${columns.split(",").map((c) => `table.${camel(c)}`)}), `;
  const start = corrected.indexOf(`sqliteTable("${table}", {`);
  const end = corrected.indexOf("\n\n", start);
  const block = corrected.slice(start, end < 0 ? undefined : end);
  const edited = block.includes("(table) => [") ? block.replace("(table) => [", `(table) => [${constraint}`)
    : block.replace(/\n\}\);\s*$/, `\n},\n(table) => [${constraint}]);`);
  assert(start >= 0 && edited !== block, entry);
  corrected = corrected.replace(block, () => edited);
}
show("inline UNIQUE constraints put back", lost);
write("checkout/schema.ts", corrected);
generate("checkout/schema.ts", "committed");
const [baselineFolder] = folders("committed");
const kitBaseline = sqlOf("committed", 0);
const fixed = new DatabaseSync(":memory:", { enableForeignKeyConstraints: false });
fixed.exec(kitBaseline);
const madeFixed = facts(fixed);
for (const name of Object.keys(real)) assert.deepEqual(madeFixed[name], real[name], name);
show("corrected baseline", "every compared property equals the replayed database");
show("files of the folder", readdirSync(join(scratch, "committed", baselineFolder)).map((f) => `${f} ${readFileSync(join(scratch, "committed", baselineFolder, f)).length} bytes`));
// A clean checkout: the schema file and whichever folders were committed, in a directory that Kit has not written to.
const checkout = (label, source, keep) => {
  write(`${label}/schema.ts`, source);
  mkdirSync(join(scratch, label, "out"), { recursive: true });
  for (const folder of keep) cpSync(join(scratch, "committed", folder), join(scratch, label, "out", folder), { recursive: true });
  const output = generate(`${label}/schema.ts`, `${label}/out`);
  const added = (existsSync(join(scratch, label, "out")) ? folders(`${label}/out`) : []).filter((f) => !keep.includes(f));
  return { output: output.trim().split("\n").at(-1), added, sql: added.map((f) => readFileSync(join(scratch, label, "out", f, "migration.sql"), "utf8").trim()).join("\n") };
};
const same = checkout("clean-same", corrected, [baselineFolder]);
assert.deepEqual(same.added, []);
show("unchanged schema, baseline folder kept", same.output);
await new Promise((done) => setTimeout(done, 1100));
const withColumn = corrected.replace(/sqliteTable\("orders", \{\n/, '$&\tspikeColumn: text("spike_column"),\n');
const one_ = checkout("clean-one", withColumn, [baselineFolder]);
assert.equal(one_.sql, "ALTER TABLE `orders` ADD `spike_column` text;");
show("one added column, baseline folder kept", one_.sql);
const none = checkout("clean-none", withColumn, []);
assert.equal(none.sql.match(/^CREATE TABLE/gm).length, real.tables);
show("the same change, no folder kept", `${none.sql.match(/^CREATE TABLE/gm).length} CREATE TABLE statements, not a diff`);
// Is the latest folder enough? Commit the second folder, then append with it alone.
cpSync(join(scratch, "clean-one/out", one_.added[0]), join(scratch, "committed", one_.added[0]), { recursive: true });
await new Promise((done) => setTimeout(done, 1100));
const withTwo = withColumn.replace(/sqliteTable\("orders", \{\n/, '$&\tspikeSecond: text("spike_second"),\n');
for (const [label, keep] of [["clean-all", folders("committed")], ["clean-latest", [one_.added[0]]]]) {
  const result = checkout(label, withTwo, keep);
  assert.equal(result.sql, "ALTER TABLE `orders` ADD `spike_second` text;");
  show(`second added column, ${keep.length} folder(s) kept`, result.sql);
}

section("query shapes of the cost drivers, on the schema that pull wrote and the replayed database");
write("shapes/ops.ts", `import type { DatabaseSync } from "node:sqlite";
import { desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-sqlite";
import { alias } from "drizzle-orm/sqlite-core";
import { events, fullCheckPeriods, merges, orders, tasks } from "../pulled/schema.ts";
const isSettled = "(state = 'passed' OR retired_at IS NOT NULL)";
export function shapes(db: DatabaseSync) {
  const q = drizzle({ client: db });
  const other = alias(orders, "other");
  return {
    rowidOrder: q.select({ id: events.eventId }).from(events).orderBy(desc(sql\`events.rowid\`)),
    selfJoin: q.select({ id: orders.orderId, other: other.orderId }).from(orders).innerJoin(other, eq(other.slug, orders.slug)),
    jsonExtract: q.select({ by: sql<string | null>\`json_extract(\${events.payload}, '$.delegated')\` }).from(events),
    jsonEach: q.select({ id: orders.orderId }).from(orders)
      .where(inArray(orders.repo, sql\`(SELECT value FROM json_each(\${JSON.stringify(["/repo"])}))\`)),
    partialUpsert: q.insert(fullCheckPeriods).values({ periodId: "p", repo: "/repo", sinceCommit: "a", sinceAt: "at",
      fromCommit: "a", runId: "r" }).onConflictDoNothing({ target: fullCheckPeriods.repo, where: isNull(fullCheckPeriods.closedAt) }),
    rawFragment: q.select({ id: tasks.taskId }).from(tasks).where(sql.raw(isSettled)),
  };
}
export const hasOrReplace = (db: DatabaseSync) => "orReplace" in drizzle({ client: db }).insert(merges);
`);
const { shapes, hasOrReplace } = await load("shapes/ops.ts");
for (const [name, query] of Object.entries(shapes(replayed))) {
  show(name, query.toSQL().sql);
  if (name === "partialUpsert") {
    // The pulled table has more NOT NULL columns than these on a later migration, so only the statement is prepared.
    replayed.prepare(query.toSQL().sql);
  } else query.all();
}
assert.equal(hasOrReplace(replayed), false);
show("the insert builder has OR REPLACE / OR IGNORE", false);

section("release compatibility with the product's own functions, in throwaway state directories");
const clean = Object.fromEntries(Object.entries(env).filter(([name]) => !name.startsWith("CHURN_")));
const churnEnv = (name) => ({ ...clean, CHURN_STATE_DIR: join(scratch, name, "state"), CHURN_CONFIG_DIR: join(scratch, name, "config"), HC_SESSION: "db-schema-spike" });
const info = JSON.parse(execFileSync(process.execPath, [join(product, "main.ts"), "release-info"],
  { cwd: scratch, env: churnEnv("info"), encoding: "utf8" }));
assert.equal(info.protocol, 1);
assert.equal(info.schema.length, migrations.length);
assert.deepEqual(info.schema, schemaOf(migrations));
show("release-info of the worktree", { protocol: info.protocol, digests: info.schema.length, first: info.schema[0] });
// A source checkout whose migrations are the restated baseline: a copy of packages/cli/src with only that file changed.
const appendedColumn = "ALTER TABLE orders ADD spike_column text;";
cpSync(product, join(scratch, "floor/src"), { recursive: true });
symlinkSync(resolve(product, "../../../node_modules"), join(scratch, "floor/node_modules"));
write("floor/src/db/migrations.ts", `export const migrations: string[] = ${JSON.stringify([kitBaseline])};\n`);
const floorRuntime = await runtime("floor-one", [kitBaseline]);
const nextRuntime = await runtime("floor-two", [kitBaseline, appendedColumn]);
write("release-cases.mjs", `import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
const load = (path) => import(new URL(path, import.meta.url));
const { take, rollBack } = await load("./floor/src/release-switch.ts");
const { schemaOf, runtimeDir, mainOf } = await load("./floor/src/release-state.ts");
const legacy = await load("./connection.ts");
const one = await load("./floor-one/connection.ts");
const two = await load("./floor-two/connection.ts");
const floor = schemaOf((await load("./floor-one/migrations.ts")).migrations);
const next = schemaOf((await load("./floor-two/migrations.ts")).migrations);
const top = process.env.CHURN_STATE_DIR;
const path = join(top, "churn.sqlite");
const release = (id, schema) => {
  const main = mainOf(runtimeDir(top, id));
  mkdirSync(dirname(main), { recursive: true });
  writeFileSync(main, "");
  return { id, commit: id, schema };
};
const refusal = (promise) => promise.then(() => assert.fail("was not refused"), (e) => e.message.replaceAll(top, "<state>"));
const version = () => { const db = new DatabaseSync(path); const v = legacy.schemaVersion(db); db.close(); return v; };
const a = release("floor", floor);
const b = release("next", next);

legacy.openDb(path).close();
console.log("first update over a legacy database: " + await refusal(take(top, a, "src", undefined)));
const { renameSync } = await import("node:fs");
renameSync(path, path + ".legacy");
one.openDb(path).close();
const first = await take(top, a, "src", undefined);
console.log("first update after the legacy database was moved away: selected " + first.current.id);
console.log("rollback after the first update: " + await refusal(rollBack(top, first)));
console.log("changed baseline: " + await refusal(take(top, release("edited", schemaOf(["-- edited"])), "src", first)));

const second = await take(top, b, "src", first);
const back = await rollBack(top, second);
console.log("appended migration, database still at " + version() + ": rollback selects " + back.current.id);

const third = await take(top, b, "src", back);
const db = two.openDb(path);
db.exec("INSERT INTO command_keys VALUES ('say', 'after-switch', '1', 'at')");
db.close();
console.log("rollback with the database at 2: " + await refusal(rollBack(top, third)));
const restored = await rollBack(top, third, { restore: true });
const now = new DatabaseSync(path);
const kept = now.prepare("SELECT count(*) AS n FROM command_keys").get().n;
now.close();
assert.deepEqual([restored.current.id, version(), kept], ["floor", 1, 0]);
console.log("with restore: selects floor, database at 1, rows written after the switch kept: " + kept);

// The one case that only the version count guards: no selection yet, and an old database with a low version.
const low = join(top, "low");
process.env.CHURN_STATE_DIR = low;
const old = new DatabaseSync(join((mkdirSync(low, { recursive: true }), low), "churn.sqlite"));
for (const statement of (await load("./floor-one/migrations.ts")).migrations) old.exec(statement);
old.exec("CREATE TABLE schema_version (version INTEGER NOT NULL); INSERT INTO schema_version VALUES (1)");
old.exec("DROP INDEX " + old.prepare("SELECT name FROM sqlite_schema WHERE type = 'index' AND sql IS NOT NULL").get().name);
old.close();
const accepted = await take(low, { ...a }, "src", undefined);
console.log("first update over the new baseline less one index, at version 1: selected " + accepted.current.id + ", not refused");

// An existing file without schema_version never reaches the prefix comparison.
const blank = join(top, "blank");
mkdirSync(blank, { recursive: true });
process.env.CHURN_STATE_DIR = blank;
new DatabaseSync(join(blank, "churn.sqlite")).close();
const refused = await refusal(take(blank, { ...a }, "src", undefined));
assert.match(refused, /no such table: schema_version/);
console.log("first update over an existing empty SQLite file: " + refused);

// The cases above run a checkout that already has the restated baseline. This one runs the worktree's own switch, with
// the legacy list, and selects the same candidate: \`take\` compares the candidate with the list of the code that runs.
const running = await import(${JSON.stringify(pathToFileURL(join(product, "release-switch.ts")).href)});
const state = (name) => {
  const dir = join(top, name);
  mkdirSync(dir, { recursive: true });
  process.env.CHURN_STATE_DIR = dir;
  return dir;
};
const one_ = state("legacy-one");
one.openDb(join(one_, "churn.sqlite")).close();
console.log("legacy checkout, candidate with the restated baseline, database at 1: " +
  await refusal(running.take(one_, { ...a }, "src", undefined)));
const zero = state("legacy-zero");
const unmigrated = new DatabaseSync(join(zero, "churn.sqlite"));
unmigrated.exec("CREATE TABLE schema_version (version INTEGER NOT NULL); INSERT INTO schema_version VALUES (0)");
unmigrated.close();
const fromZero = await running.take(zero, { ...a }, "src", undefined);
console.log("legacy checkout, database at 0: selected " + fromZero.current.id);
const bare = state("legacy-none");
const fromNone = await running.take(bare, { ...a }, "src", undefined);
console.log("legacy checkout, no database: selected " + fromNone.current.id);
`);
process.stdout.write(execFileSync(process.execPath, ["release-cases.mjs"], { cwd: scratch, env: churnEnv("release"), encoding: "utf8" }));

section("typecheck of the scratch project");
const base = JSON.parse(readFileSync(resolve(here, "../../tsconfig.base.json"), "utf8")).compilerOptions;
const tsconfig = (name, include, extra = {}) =>
  write(name, JSON.stringify({ compilerOptions: { ...base, ...extra }, include }));
const tsc = (args) => spawnSync(process.execPath, ["node_modules/typescript/bin/tsc", ...args], { cwd: scratch, env, encoding: "utf8" });
const prototype = ["connection.ts", "migrations.ts", "home-patches.ts", "outbox.ts", "primary/schema.ts"];
tsconfig("tsconfig.json", prototype);
const checked = tsc(["--noEmit", "--project", "tsconfig.json"]);
assert.equal(checked.status, 0, checked.stdout);
assert.equal(base.erasableSyntaxOnly, true);
show("tsc --noEmit --project tsconfig.json (erasableSyntaxOnly)", `exit ${checked.status}`);
const source = readFileSync(join(scratch, "home-patches.ts"), "utf8");
write("home-patches.ts", source.replaceAll(/^ *\/\/ @ts-expect-error.*\n/gm, ""));
const refused = tsc(["--noEmit", "--project", "tsconfig.json"]).stdout;
console.log(refused.split("\n").filter((line) => line.startsWith("home-patches")).map((line) => line.slice(0, 170)).join("\n"));
assert.equal(new Set(refused.match(/^home-patches\.ts\(\d+/gm)).size, 6);
write("home-patches.ts", source);
tsconfig("tsconfig.lib.json", prototype, { skipLibCheck: false });
const lib = tsc(["--noEmit", "--project", "tsconfig.lib.json"]).stdout.split("\n").filter((line) => /error TS/.test(line));
show("errors with skipLibCheck false", lib.length);
console.log(lib.map((line) => `  ${line.slice(0, 200)}`).join("\n"));

section("compiler cost, the same three operations, 7 runs each");
write("raw/ops.ts", `import type { DatabaseSync } from "node:sqlite";
export function homePatchOf(db: DatabaseSync, orderId: string) {
  const row = db.prepare("SELECT base_commit, patch_path, reviewed, proposed_path, tree FROM home_patches WHERE order_id = ?").get(orderId);
  return row && { base: row.base_commit as string, patch: row.patch_path as string | null, reviewed: row.reviewed === 1,
    proposed: row.proposed_path as string | null, tree: row.tree as string | null };
}
export function writePatch(db: DatabaseSync, orderId: string, attemptId: string, patchPath: string, readyAt: string) {
  db.prepare("UPDATE home_patches SET attempt_id = ?, patch_path = ?, ready_at = ? WHERE order_id = ?").run(attemptId, patchPath, readyAt, orderId);
}
export function savedResult(db: DatabaseSync, command: string, key: string): unknown {
  const row = db.prepare("SELECT result FROM command_keys WHERE command = ? AND key = ?").get(command, key);
  return row && JSON.parse(row.result as string);
}
`);
// The same three operations, with neither `rejected` nor the migrations that `outbox.ts` would pull in.
write("candidate/ops.ts", `import type { DatabaseSync } from "node:sqlite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-sqlite";
import { commandKeys, homePatches } from "../primary/schema.ts";
export function homePatchOf(db: DatabaseSync, orderId: string) {
  return drizzle({ client: db }).select({ base: homePatches.baseCommit, patch: homePatches.patchPath, reviewed: homePatches.reviewed,
    proposed: homePatches.proposedPath, tree: homePatches.tree }).from(homePatches).where(eq(homePatches.orderId, orderId)).get();
}
export function writePatch(db: DatabaseSync, orderId: string, attemptId: string, patchPath: string, readyAt: string) {
  drizzle({ client: db }).update(homePatches).set({ attemptId, patchPath, readyAt }).where(eq(homePatches.orderId, orderId)).run();
}
export function savedResult(db: DatabaseSync, command: string, key: string): unknown {
  const row = drizzle({ client: db }).select({ result: commandKeys.result }).from(commandKeys)
    .where(and(eq(commandKeys.command, command), eq(commandKeys.key, key))).get();
  return row && JSON.parse(row.result);
}
`);
write("full/ops.ts", `import type { DatabaseSync } from "node:sqlite";
import { drizzle } from "drizzle-orm/node-sqlite";
import * as schema from "../pulled/schema.ts";
export const all = (db: DatabaseSync) => Object.values(schema).map((table) => drizzle({ client: db }).select().from(table as typeof schema.orders).all());
`);
tsconfig("tsconfig.raw.json", ["raw"]);
tsconfig("tsconfig.candidate.json", ["candidate"]);
tsconfig("tsconfig.full.json", ["full"]);
tsconfig("tsconfig.shapes.json", ["shapes"]);
for (const name of ["raw", "candidate", "full", "shapes"]) {
  const samples = [];
  let last = "";
  for (let n = 0; n < 7; n++) {
    const run = tsc(["--noEmit", "--extendedDiagnostics", "--project", `tsconfig.${name}.json`]);
    assert.equal(run.status, 0, run.stdout);
    last = run.stdout;
    samples.push(Number(/Total time:\s+([\d.]+)s/.exec(run.stdout)[1]));
  }
  samples.sort((a, b) => a - b);
  const field = (label) => new RegExp(`^${label}:\\s+(\\S+)`, "m").exec(last)?.[1];
  show(name, `total s min ${samples[0]} median ${samples[3]} max ${samples[6]}; files ${field("Files")}, types ${field("Types")}, instantiations ${field("Instantiations")}, memory ${field("Memory used")}`);
}

section("runtime cost");
const time = (code) => {
  const samples = Array.from({ length: 15 }, () => {
    const at = performance.now();
    node(["--input-type=module", "-e", code]);
    return performance.now() - at;
  }).sort((a, b) => a - b);
  return Math.round(samples[7]);
};
show("process with node:sqlite, median ms", time('await import("node:sqlite")'));
show("process with drizzle-orm/node-sqlite, median ms", time('await import("drizzle-orm/node-sqlite"); await import("drizzle-orm/sqlite-core")'));
for (const name of ["drizzle-orm", "drizzle-kit"]) {
  const manifest = JSON.parse(readFileSync(join(scratch, "node_modules", name, "package.json"), "utf8"));
  show(name, { version: manifest.version, dependencies: manifest.dependencies ?? {}, size: sh("du", ["-sh", `node_modules/${name}`]).split("\t")[0] });
}

section("inventory of packages/cli/src/db");
const modules = readdirSync(join(product, "db")).filter((f) => f.endsWith(".ts")).map((f) => f.slice(0, -3)).sort();
const text = Object.fromEntries(modules.map((m) => [m, readFileSync(join(product, "db", `${m}.ts`), "utf8")]));
const edges = (m, typeOnly) => [...text[m].matchAll(/^import (type )?([^;]*?)from "\.\/([\w-]+)\.ts";/gms)]
  .filter(([, whole, names]) => typeOnly === Boolean(whole || /^\{\s*(type \w+,?\s*)+\}\s*$/.test(names.trim())))
  .map((match) => match[3]);
const reach = (from, seen = new Set()) => {
  for (const to of edges(from, false)) if (!seen.has(to)) reach(to, seen.add(to));
  return seen;
};
const cycle = modules.filter((m) => reach(m).has(m));
const callers = (m) => {
  const names = [...text[m].matchAll(/^export (?:async )?(?:function|const) (\w+)/gm)].map((match) => match[1]);
  const files = readdirSync(product).filter((f) => f.endsWith(".ts") && f !== "db.ts");
  return files.filter((f) => {
    const imports = [...readFileSync(join(product, f), "utf8").matchAll(/import \{([^}]*)\} from "\.\/db\.ts"/gs)].map((i) => i[1]).join(",");
    return names.some((name) => new RegExp(`\\b${name}\\b`).test(imports));
  }).map((f) => f.slice(0, -3));
};
const count = (m, pattern) => text[m].match(pattern)?.length ?? 0;
console.log("| module | lines | prepare/exec | JOIN | json_ | `${` | ON CONFLICT | imports | type-only | callers in src |");
console.log("|---|---|---|---|---|---|---|---|---|---|");
for (const m of modules) {
  console.log(`| ${[m, text[m].split("\n").length - 1, count(m, /\.(prepare|exec)\(/g),
    m === "migrations" ? "-" : count(m, /\bJOIN\b/g), m === "migrations" ? "-" : count(m, /\bjson_\w+\(/g), count(m, /\$\{/g),
    m === "migrations" ? "-" : count(m, /ON CONFLICT|INSERT OR/g), edges(m, false).join(" "), edges(m, true).join(" "), callers(m).join(" ")].join(" | ")} |`);
}
show("modules", modules.length);
show(`modules on a runtime import cycle (${cycle.length})`, cycle.join(" "));

const within = new Set(cycle.map((m) => cycle.filter((other) => reach(m).has(other) && reach(other).has(m)).join(" ")));
show("separate cycles", within.size);
show("type-only edges", modules.flatMap((m) => edges(m, true).map((to) => `${m}->${to}`)).join(" "));
const fragments = modules.filter((m) => m !== "migrations").flatMap((m) =>
  [...text[m].matchAll(/^export const (\w+) =\s*(`[^`]*`|"[^"]*")/gm)]
    .filter(([, , sql]) => /SELECT|JOIN|\bNOT\b|\bIN\b|IS NULL|state = /.test(sql))
    .map(([, name]) => ({ name, from: m })));
const usedBy = (name, from) => modules.filter((m) => m !== from &&
  [...text[m].matchAll(/^import \{([^}]*)\} from "\.\//gms)].some((i) => new RegExp(`\\b${name}\\b`).test(i[1])));
console.log("\nExported SQL fragments:\n| fragment | defined in | imported by |\n|---|---|---|");
for (const { name, from } of fragments) console.log(`| ${name} | ${from} | ${usedBy(name, from).join(" ")} |`);
const total = modules.reduce((sum, m) => sum + count(m, /\.(prepare|exec)\(/g), 0);
show("prepare/exec calls in all modules", total);

console.log("\nAll assertions passed.");
