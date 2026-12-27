import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import type { UserConfig } from "@churn/contracts";
import { admission } from "../src/admission.ts";
import { migrations, openDb } from "../src/db.ts";
import { HomeError, sourceFor } from "../src/project-home.ts";
import { CHURN_STATE_DIR, git, root } from "./env.ts";

const before = migrations.findIndex((migration) => migration.includes("home_commit"));

/** A database as the code before the project home made it, with one order and attempt. */
function oldDb(name: string) {
  const path = join(root, `${name}.sqlite`);
  const db = new DatabaseSync(path);
  for (const migration of migrations.slice(0, before)) db.exec(migration);
  db.exec(`CREATE TABLE schema_version (version INTEGER NOT NULL); INSERT INTO schema_version VALUES (${before})`);
  insert(db, "first");
  return { path, db };
}

/** An order and an attempt, with column lists that do not name the home. */
function insert(db: DatabaseSync, slug: string) {
  db.exec(`INSERT INTO orders (order_id, factory, repo, slug, title, goal, state, branch, definition_hash, created_at, updated_at)
      VALUES ('t/${slug}', 't', '/repo', '${slug}', 't', 'g', 'open', 'churn/${slug}', 'h', 'at', 'at');
    INSERT INTO tasks (task_id, order_id, n, role, brief, state, checks, created_at, updated_at)
      VALUES ('t/${slug}#1', 't/${slug}', 1, 'implementer', 'b', 'running', '[]', 'at', 'at');
    INSERT INTO attempts (attempt_id, order_id, task_id, starter_pid, run_dir, result, minutes, started_at)
      VALUES ('${slug}/implementer/1', 't/${slug}', 't/${slug}#1', 1, '/run', 'running', 5, 'at')`);
}

const pins = (db: DatabaseSync) =>
  ["orders", "attempts"].map((table) => db.prepare(`SELECT home_commit FROM ${table}`).all().map((row) => row.home_commit));
const versionOf = (db: DatabaseSync) => db.prepare("SELECT version FROM schema_version").get()!.version;
const hasPin = (db: DatabaseSync) => db.prepare("PRAGMA table_info(orders)").all().some((column) => column.name === "home_commit");

test("rows survive the migration with no pin, and the earlier inserts still work", () => {
  const { path, db: old } = oldDb("survive");
  const db = openDb(path);
  assert.deepEqual(pins(db), [[null], [null]]);
  // A connection from before the migration, and then code that kept the migration and does not know the columns.
  insert(old, "open-before");
  insert(db, "recovered");
  assert.deepEqual(pins(db), [[null, null, null], [null, null, null]]);
  old.close();
  db.close();
});

test("a failing later migration takes the home columns back with it", () => {
  const { path, db: old } = oldDb("rollback");
  migrations.push("ALTER TABLE orders ADD COLUMN extra TEXT; nonsense");
  try {
    assert.throws(() => openDb(path), /syntax error/);
  } finally {
    migrations.pop();
  }
  assert.equal(versionOf(old), before);
  assert.equal(hasPin(old), false);
  old.close();
});

test("a copy taken before the migration opens at the old version", () => {
  const { path, db: old } = oldDb("copied");
  old.close();
  const copy = join(root, "copy.sqlite");
  copyFileSync(path, copy);
  openDb(path).close();
  const db = new DatabaseSync(copy);
  assert.equal(versionOf(db), before);
  assert.equal(hasPin(db), false);
  db.close();
});

/** A checkout at `dir` whose factory.yaml names `account`; returns its commit. */
function checkout(dir: string, account: string) {
  mkdirSync(join(dir, ".factory"), { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  return commit(dir, account);
}

function commit(dir: string, account: string) {
  const file = join(dir, ".factory/factory.yaml");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `x-churn: { account: ${account} }\n`);
  git(dir, "add", ".");
  git(dir, "-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false",
    "commit", "-q", "-m", account);
  return git(dir, "rev-parse", "HEAD");
}

const configOf = (...factories: UserConfig["factories"]): UserConfig => ({
  side: "work",
  maxWorkers: 3,
  factories,
  accounts: { first: { env: {}, secretEnv: {} }, second: { env: {}, secretEnv: {} } },
  trees: [{ path: root, accounts: ["first", "second"] }],
  secrets: {},
  allowance: { claude: { slowPercent: 80, holdPercent: 95 } },
});

const code = join(root, "code");
const home = join(root, "home");
checkout(code, "checkout");
const approved = checkout(home, "first");
const later = commit(home, "second");

test("a home is read at the approved commit, or at the pinned one", async () => {
  const config = configOf({ path: code, home: { path: home, commit: approved } });
  const account = async (pin?: string) => {
    const { source, homeCommit } = sourceFor(config, code, pin);
    return [homeCommit, await source.read(".factory/factory.yaml")];
  };
  assert.deepEqual(await account(), [approved, "x-churn: { account: first }\n"]);
  assert.deepEqual(await account(later), [later, "x-churn: { account: second }\n"]);
  assert.equal(await admission(code, config), undefined);
});

test("without a home the checkout is read, and pinned work is refused", () => {
  const config = configOf({ path: code });
  assert.equal(sourceFor(config, code).homeCommit, null);
  assert.equal(sourceFor(config, code, null).homeCommit, null);
  assert.throws(() => sourceFor(config, code, approved), HomeError);
  assert.throws(() => sourceFor(configOf({ path: code, home: { path: home, commit: approved } }), code, null), HomeError);
});

test("a home that cannot be used is refused as such", async () => {
  const worktree = join(root, "worktree");
  git(code, "worktree", "add", "-q", worktree);
  const bare = join(root, "bare");
  git(root, "init", "-q", "--bare", bare);
  const inside = join(code, "inside");
  const inState = join(CHURN_STATE_DIR!, "home");
  const cases: [name: string, home: string, commit: string, reason: RegExp][] = [
    ["missing", join(root, "none"), approved, /is not the top of a Git checkout/],
    ["subdirectory", join(home, ".factory"), approved, /is not the top of a Git checkout/],
    ["bare", bare, approved, /is not the top of a Git checkout/],
    ["linked worktree", worktree, approved, /shares a Git directory/],
    ["inside the checkout", inside, checkout(inside, "first"), /lie inside one another/],
    ["inside the state directory", inState, checkout(inState, "first"), /lie inside one another/],
    ["missing commit", home, "0".repeat(40), /has no commit/],
  ];
  for (const [name, path, sha, reason] of cases) {
    const refusal = await admission(code, configOf({ path: code, home: { path, commit: sha } }));
    assert.equal(refusal?.kind, "home", name);
    assert.match(refusal.reason, reason, name);
  }
});

test("two entries for one checkout or one home are refused", () => {
  const entry = { path: code, home: { path: home, commit: approved } };
  assert.throws(() => sourceFor(configOf(entry, { path: code }), code), /name the checkout/);
  assert.throws(() => sourceFor(configOf(entry, { ...entry, path: join(root, "other") }), code), /name the home/);
});
