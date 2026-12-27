import {
  CHURN_CONFIG_DIR, CHURN_STATE_DIR, churn, git, HOME, makeRepo, PROJECT_STATE_DIR, repo, root, TEST_LIMIT_MS, until,
} from "./env.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import type { UserConfig } from "@churn/contracts";
import { admission } from "../src/admission.ts";
import { migrations, openDb } from "../src/db.ts";
import { agentDir } from "../src/pi.ts";
import { HomeError, sourceFor } from "../src/project-home.ts";
import { fakeModel, withoutPi } from "./fake.ts";
import { foremanFactory } from "./foreman-factory.ts";

// Before the first test: during an await between two, the first could end the file, and `env.ts` would clean up.
const model = await fakeModel(CHURN_STATE_DIR!, HOME!);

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

test("while a registered checkout is gone, an unrelated repository is only unregistered", async () => {
  const gone = join(root, "gone-checkout");
  const unrelated = join(root, "unrelated");
  mkdirSync(unrelated);
  git(unrelated, "init", "-q", "-b", "main");
  const config = configOf({ path: gone, home: { path: home, commit: approved } });
  const refusal = await admission(unrelated, config);
  assert.equal(refusal?.kind, "unregistered");
  assert.doesNotMatch(refusal.reason, /gone/);
  // The relink is a possibility, and no command that is ready to run.
  assert.match(refusal.remedy, /^Run `churn onboard` for .*it may be .*gone-checkout.*If it moved, .* --from <old checkout>/);
  assert.equal(await admission(unrelated, { ...config, side: undefined }), undefined);
});

test("two entries for one checkout or one home are refused", () => {
  const entry = { path: code, home: { path: home, commit: approved } };
  assert.throws(() => sourceFor(configOf(entry, { path: code }), code), /name the checkout/);
  assert.throws(() => sourceFor(configOf(entry, { ...entry, path: join(root, "other") }), code), /name the home/);
});

// The whole loop: a code checkout with no `.factory/`, its home, the real pi against a fake model, and stub workers.
makeRepo({ "README.md": "code\n" });

/** Writes the files into `dir` and commits them; returns the commit. */
function commitFiles(dir: string, files: Record<string, string>) {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  git(dir, "add", ".");
  git(dir, "-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false",
    "commit", "-q", "-m", "factory");
  return git(dir, "rev-parse", "HEAD");
}

const flowHome = join(root, "flow-home");
mkdirSync(flowHome);
git(flowHome, "init", "-q", "-b", "main");
const flowApproved = commitFiles(flowHome, foremanFactory());

const signIn = join(root, "sign-in");
mkdirSync(signIn);
writeFileSync(join(signIn, "auth.json"), "{}");

// With a side, pi has a directory of its own for the account's sign-in.
copyFileSync(
  join(CHURN_STATE_DIR!, "pi-agent/models.json"),
  join(agentDir(CHURN_STATE_DIR!, join(signIn, "auth.json")), "models.json"),
);

function register(home?: { path: string; commit: string }, trees = [root]) {
  const entry = home ? `, home: { path: ${home.path}, commit: "${home.commit}" }` : "";
  writeFileSync(
    join(CHURN_CONFIG_DIR!, "config.yaml"),
    `side: personal\naccounts: { personal: { piSignInDir: ${signIn} } }\nfactories: [{ path: ${repo}${entry} }]\n` +
      `trees: [${trees.map((path) => `{ path: ${path}, accounts: [personal] }`).join(", ")}]\n`,
  );
}

function rows(sql: string, ...values: string[]): any[] {
  const db = new DatabaseSync(join(PROJECT_STATE_DIR, "churn.sqlite"), { readOnly: true, timeout: 60_000 });
  try {
    return db.prepare(sql).all(...values).map((row) => ({ ...row }));
  } finally {
    db.close();
  }
}

const goal = join(root, "goal.md");
writeFileSync(goal, "The goal.\n");
const ordering = (slug: string) => churn(["order", "--title", slug, "--goal-file", goal, "--direct"]);
const orderRow = (slug: string) => rows("SELECT state, reason, home_commit FROM orders WHERE slug = ?", slug)[0];

/** `churn order`, the stub's work that writes `file`, and `churn merge`. Returns the commit that landed. */
async function land(slug: string, file: string, pin: string | null) {
  model.scripts[slug] = (prompt) =>
    prompt.includes("a new work order")
      ? [
          ["add_task", { role: "implementer", brief: `Do it.\n\nstub:\nwrite ${file} yes\nsay Did it.\\nOUTCOME: done` }],
          ["start_attempt", { task: 1 }],
        ]
      : [];
  const made = ordering(slug);
  assert.equal(made.status, 0, made.stderr);
  const waking = () => spawnSync("pgrep", ["-f", `main.ts wake-run t/${slug}$`]).status === 0;
  await until(() => {
    const [task] = rows("SELECT state FROM tasks WHERE order_id = ?", `t/${slug}`);
    const open = rows("SELECT 1 FROM events WHERE order_id = ? AND settled_at IS NULL", `t/${slug}`).length;
    return orderRow(slug).state === "blocked" || (task?.state === "passed" && !open && !waking());
  }, `${slug} to pass`);
  assert.equal(orderRow(slug).state, "open", orderRow(slug).reason);

  const [attempt] = rows("SELECT run_dir, home_commit FROM attempts WHERE order_id = ?", `t/${slug}`);
  const record = JSON.parse(readFileSync(join(attempt.run_dir, "attempt.json"), "utf8"));
  assert.deepEqual([orderRow(slug).home_commit, attempt.home_commit, record.homeCommit], [pin, pin, pin]);
  assert.equal(record.target, "main");

  const head = git(repo, "rev-parse", `refs/heads/churn/${slug}`);
  const merged = churn(["merge", `t/${slug}`]);
  assert.equal(merged.status, 0, merged.stderr);
  await until(
    () => orderRow(slug).state === "blocked" || git(repo, "branch", "--list", `churn/${slug}`) === "",
    `${slug} to merge`,
  );
  assert.equal(orderRow(slug).state, "merged", orderRow(slug).reason);
  assert.equal(git(repo, "rev-parse", "main"), head);
  assert.deepEqual(rows("SELECT passed FROM proofs WHERE order_id = ? AND commit_sha = ?", `t/${slug}`, head), [{ passed: 1 }]);
  return head;
}

const options = { skip: withoutPi, timeout: TEST_LIMIT_MS };

test("an order runs and lands from a home, with nothing of the factory in the code", options, async () => {
  register({ path: flowHome, commit: flowApproved });
  await land("homed", "fixed", flowApproved);
  assert.equal(existsSync(join(repo, ".factory")), false);
  // The full gate: the merge ran the check itself.
  assert.match(readFileSync(join(PROJECT_STATE_DIR, "orders/homed/merge.log"), "utf8"), /running fixed/);
});

test("dirty files and a newer commit of the home change nothing", options, async () => {
  const factory = foremanFactory()[".factory/factory.yaml"]!;
  const newer = commitFiles(flowHome, { ".factory/factory.yaml": factory.replace("test -e fixed", "false") });
  assert.notEqual(newer, flowApproved);
  writeFileSync(join(flowHome, ".factory/factory.yaml"), "not: [a factory\n");
  register({ path: flowHome, commit: flowApproved });
  await land("unapproved", "more", flowApproved);
});

test("a missing home and a checkout outside the trees are refused", () => {
  register({ path: join(root, "gone"), commit: flowApproved });
  const missing = ordering("refused");
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /is not the top of a Git checkout/);

  register({ path: flowHome, commit: flowApproved }, []);
  const outside = ordering("refused");
  assert.equal(outside.status, 1);
  assert.match(outside.stderr, /Add a trees: entry/);
});

test("a factory in the code checkout still lands", options, async () => {
  commitFiles(repo, foremanFactory());
  register();
  await land("legacy", "legacy", null);
});
