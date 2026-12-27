// A home lands under the approved commit, and only its proofs count. The real hc, wt and pi, and stub workers.
import {
  CHURN_CONFIG_DIR, CHURN_STATE_DIR, churn, cli, git, HOME, makeRepo, PROJECT_STATE_DIR, repo, root, TEST_LIMIT_MS, until,
} from "./env.ts";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { statePaths } from "@churn/journal";
import { createOrder, fileProof, hasPassingProof, migrations, openDb } from "../src/db.ts";
import { agentDir } from "../src/pi.ts";
import { fakeModel, withoutPi } from "./fake.ts";
import { foremanFactory } from "./foreman-factory.ts";

// Before the first test: during an await between two, the first could end the file, and `env.ts` would clean up.
const model = await fakeModel(CHURN_STATE_DIR!, HOME!);

/** The insert of the code from before the home, which names none of its columns. */
const oldUpsert = `INSERT INTO proofs (order_id, name, commit_sha, task_id, attempt_id, command, exit_code, passed,
    timed_out, log_path, output_sha256, ran_at)
  VALUES ('t/o', 'fixed', 'c', 't/o#1', 'o/implementer/1', ?, 0, 1, 0, '/log', 'sha', 'at')
  ON CONFLICT (order_id, name, commit_sha) DO UPDATE SET command = excluded.command`;

test("the migration keeps old proofs, and an old writer's upsert still works", () => {
  const path = join(root, "old.sqlite");
  const old = new DatabaseSync(path);
  const before = migrations.findIndex((migration) => migration.includes("landed_home_commit"));
  for (const migration of migrations.slice(0, before)) old.exec(migration);
  old.exec(`CREATE TABLE schema_version (version INTEGER NOT NULL); INSERT INTO schema_version VALUES (${before});
    INSERT INTO orders (order_id, factory, repo, slug, title, goal, state, branch, definition_hash, created_at, updated_at)
      VALUES ('t/o', 't', '/repo', 'o', 't', 'g', 'open', 'churn/o', 'h', 'at', 'at');
    INSERT INTO tasks (task_id, order_id, n, role, brief, state, checks, created_at, updated_at)
      VALUES ('t/o#1', 't/o', 1, 'implementer', 'b', 'running', '[]', 'at', 'at');
    INSERT INTO attempts (attempt_id, order_id, task_id, starter_pid, run_dir, result, minutes, started_at)
      VALUES ('o/implementer/1', 't/o', 't/o#1', 1, '/run', 'running', 5, 'at')`);
  old.prepare(oldUpsert).run("first");

  const db = openDb(path);
  const proofs = () => db.prepare("SELECT command, home_commit FROM proofs").all().map((row) => ({ ...row }));
  assert.deepEqual(proofs(), [{ command: "first", home_commit: null }]);
  old.prepare(oldUpsert).run("second");
  assert.deepEqual(proofs(), [{ command: "second", home_commit: null }]);

  // A legacy proof counts as before, and never for a home.
  assert.ok(hasPassingProof(db, "t/o", "fixed", "c"));
  assert.ok(!hasPassingProof(db, "t/o", "fixed", "c", undefined, { commit: "h", command: "second" }));
  db.exec("UPDATE proofs SET home_commit = 'h'");
  assert.ok(hasPassingProof(db, "t/o", "fixed", "c", undefined, { commit: "h", command: "second" }));
  assert.ok(!hasPassingProof(db, "t/o", "fixed", "c", undefined, { commit: "h", command: "other" }));
  assert.ok(!hasPassingProof(db, "t/o", "fixed", "c", undefined, { commit: "other", command: "second" }));
  old.close();
  db.close();
});

makeRepo({ "README.md": "code\n" });

const ledger = join(root, "ledger");
/** A config that the next check puts in place, and a flag for it to move the target. */
const next = join(root, "next.yaml");
const move = join(root, "move");

const command = (word: string) =>
  `echo ${word} >> ${ledger}; test ! -e ${next} || mv ${next} ${CHURN_CONFIG_DIR}/config.yaml; ` +
  `test ! -e ${move} || { rm ${move}; git -C ${repo} -c user.name=t -c user.email=t@example.invalid ` +
  `-c commit.gpgsign=false commit -q --allow-empty -m moved; }`;

const home = join(root, "home");
mkdirSync(home);
git(home, "init", "-q", "-b", "main");
git(home, "config", "user.name", "test");
git(home, "config", "user.email", "test@example.invalid");
git(home, "config", "commit.gpgsign", "false");

/** Commits a factory whose one check prints `word`, and with `runFiles` also a line for a file; returns the commit. */
function factory(word: string, runFiles = false) {
  const extra = runFiles ? `, runFiles: { run: ${JSON.stringify(`echo file >> ${ledger}`)}, files: "*.txt" }` : "";
  const files = foremanFactory();
  files[".factory/factory.yaml"] = files[".factory/factory.yaml"]!
    .replace(/fixed: \{ run: .*\}$/m, () => `fixed: { run: ${JSON.stringify(command(word))}${extra} }`);
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(home, name)), { recursive: true });
    writeFileSync(join(home, name), text);
  }
  git(home, "add", ".");
  git(home, "-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false",
    "commit", "-q", "-m", word);
  return git(home, "rev-parse", "HEAD");
}
const a = factory("A");
const b = factory("B");
const c = factory("C", true);

const signIn = join(root, "sign-in");
mkdirSync(signIn);
writeFileSync(join(signIn, "auth.json"), "{}");

copyFileSync(
  join(CHURN_STATE_DIR!, "pi-agent/models.json"),
  join(agentDir(CHURN_STATE_DIR!, join(signIn, "auth.json")), "models.json"),
);

/** Spaced as a save writes it, so that a test can compare the whole file. */
const configOf = (commit: string) =>
  `side: personal\naccounts: { personal: { piSignInDir: ${signIn} } }\n` +
  `factories: [ { path: ${repo}, home: { path: ${home}, commit: "${commit}" } } ]\n` +
  `trees: [ { path: ${root}, accounts: [ personal ] } ]\n`;
const register = (commit: string) => writeFileSync(join(CHURN_CONFIG_DIR!, "config.yaml"), configOf(commit));

function rows(sql: string, ...values: string[]): any[] {
  const db = new DatabaseSync(join(PROJECT_STATE_DIR, "churn.sqlite"), { readOnly: true, timeout: 60_000 });
  try {
    return db.prepare(sql).all(...values).map((row) => ({ ...row }));
  } finally {
    db.close();
  }
}
const orderRow = (slug: string) =>
  rows("SELECT state, reason, home_commit, landed_home_commit FROM orders WHERE slug = ?", slug)[0];

const goal = join(root, "goal.md");
writeFileSync(goal, "The goal.\n");

/** `churn order`, and the stub's work, which leaves the order open with its task passed. */
async function passed(slug: string) {
  model.scripts[slug] = (prompt) =>
    prompt.includes("a new work order")
      ? [
          ["add_task", { role: "implementer", brief: `Do it.\n\nstub:\nwrite ${slug}.txt x\nsay Did it.\\nOUTCOME: done` }],
          ["start_attempt", { task: 1 }],
        ]
      : [];
  const made = churn(["order", "--title", slug, "--goal-file", goal, "--direct"]);
  assert.equal(made.status, 0, made.stderr);
  const waking = () => spawnSync("pgrep", ["-f", `main.ts wake-run t/${slug}$`]).status === 0;
  await until(() => {
    const [task] = rows("SELECT state FROM tasks WHERE order_id = ?", `t/${slug}`);
    const open = rows("SELECT 1 FROM events WHERE order_id = ? AND settled_at IS NULL", `t/${slug}`).length;
    return orderRow(slug).state === "blocked" || (task?.state === "passed" && !open && !waking());
  }, `${slug} to pass`);
  assert.equal(orderRow(slug).state, "open", orderRow(slug).reason);
}

/** `churn merge`; returns the landed commit and what the merge's checks printed. */
async function merged(slug: string) {
  writeFileSync(ledger, "");
  const asked = churn(["merge", `t/${slug}`]);
  assert.equal(asked.status, 0, asked.stderr);
  await until(
    () => orderRow(slug).state === "blocked" || git(repo, "branch", "--list", `churn/${slug}`) === "",
    `${slug} to merge`,
  );
  assert.equal(orderRow(slug).state, "merged", orderRow(slug).reason);
  return { head: git(repo, "rev-parse", "main"), ran: readFileSync(ledger, "utf8") };
}

const proofsOf = (slug: string, head: string) =>
  rows("SELECT name, passed, home_commit FROM proofs WHERE order_id = ? AND commit_sha = ? ORDER BY name", `t/${slug}`, head);
const pins = (slug: string) => [orderRow(slug).home_commit, orderRow(slug).landed_home_commit];
const options = { skip: withoutPi, timeout: TEST_LIMIT_MS };

test("an approval that moves during the checks causes another try, under the new command", options, async () => {
  register(a);
  await passed("switched");
  writeFileSync(next, configOf(b));
  const { head, ran } = await merged("switched");
  // The pass of the old command on this very commit did not stand in for the new one.
  assert.equal(ran, "A\nB\n");
  assert.deepEqual(proofsOf("switched", head), [{ name: "fixed", passed: 1, home_commit: b }]);
  assert.deepEqual(pins("switched"), [a, b]);
});

test("a moved code head needs new proofs", options, async () => {
  register(b);
  await passed("moved");
  writeFileSync(move, "");
  const { head, ran } = await merged("moved");
  assert.equal(ran, "B\nB\n");
  assert.deepEqual(proofsOf("moved", head), [{ name: "fixed", passed: 1, home_commit: b }]);
});

test("a runFiles that the order was not made under is also proved on one file", options, async () => {
  register(a);
  await passed("picked");
  register(c);
  const { head, ran } = await merged("picked");
  const first = git(repo, "ls-tree", "--name-only", head).split("\n").filter((file) => file.endsWith(".txt")).sort()[0]!;
  // The redirection leaves the file as an argument of `echo`.
  assert.equal(ran, `C\nfile ${first}\n`);
  assert.deepEqual(proofsOf("picked", head), ["fixed", fileProof("fixed", first)].map((name) => ({ name, passed: 1, home_commit: c })));
  assert.deepEqual(pins("picked"), [a, c]);
});

// `churn home approve`, which needs no agent.

const echo = (word: string) => `echo ${word} >> ${ledger}`;

/** A commit of a factory with these checks, each a command and maybe a `runFiles` command on the .md files. */
function declaring(checks: Record<string, string | { run: string; files: string }>, note = "") {
  const lines = Object.entries(checks).map(([name, spec]) => {
    const yaml = typeof spec === "string"
      ? `{ run: ${JSON.stringify(spec)} }`
      : `{ run: ${JSON.stringify(spec.run)}, runFiles: { run: ${JSON.stringify(spec.files)}, files: "*.md" } }`;
    return `    ${name}: ${yaml}`;
  });
  const files = foremanFactory();
  files[".factory/factory.yaml"] = files[".factory/factory.yaml"]!
    .replace(/^ +fixed: \{ run: .*\}$/m, () => lines.join("\n"))
    .replace("checks: [fixed]", `checks: [${Object.keys(checks).join(", ")}]`);
  files[".factory/workers/implementer/worker.md"] += `${note}\n`;
  for (const [name, text] of Object.entries(files)) writeFileSync(join(home, name), text);
  git(home, "add", ".");
  git(home, "-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false",
    "commit", "-q", "--allow-empty", "-m", "declaring");
  return git(home, "rev-parse", "HEAD");
}

const config = () => readFileSync(join(CHURN_CONFIG_DIR!, "config.yaml"), "utf8");
const commented = (commit: string) => `# The owner's note.\n${configOf(commit)}`;

/** Registers `commit` and empties the ledger. */
function approved(commit: string) {
  writeFileSync(join(CHURN_CONFIG_DIR!, "config.yaml"), commented(commit));
  writeFileSync(ledger, "");
}

const approve = (args: string[], env: Record<string, string> = {}) => churn(["home", "approve", ...args], env);
const ran = () => readFileSync(ledger, "utf8");
const worktrees = () => git(repo, "worktree", "list", "--porcelain").match(/^worktree /gm)!.length;

test("without an approval that succeeds, the config stays", { timeout: TEST_LIMIT_MS }, () => {
  const base = declaring({ keep: echo("keep") });
  approved(base);
  const head = declaring({ keep: echo("new") });

  const declined = spawnSync(process.execPath, [cli, "home", "approve"], { cwd: repo, input: "n\n", encoding: "utf8" });
  assert.equal(declined.status, 0, declined.stderr);
  // The diff and the changed checks are shown before the question.
  assert.match(declined.stdout, /echo new/);
  assert.match(declined.stdout, /changed checks: keep/);
  assert.match(declined.stdout, /Nothing was changed/);

  for (const args of [["--yes"], ["--yes", "--commit", head.slice(0, 12)], ["--yes", "--commit", "HEAD"]]) {
    const refused = approve(args);
    assert.equal(refused.status, 1, args.join(" "));
    assert.match(refused.stderr, /full SHA/);
  }
  const worker = approve(["--yes", "--commit", head], { CHURN_WORKER: "1" });
  assert.equal(worker.status, 1);
  assert.match(worker.stderr, /a worker may run no churn command/);

  assert.equal(config(), commented(base));
  assert.equal(ran(), "");
});

test("a failed check, or a commit or target that moves during the checks, changes nothing", { timeout: TEST_LIMIT_MS }, () => {
  const base = declaring({ keep: echo("keep") });
  const trees = worktrees();
  const commit = `git -C ${home} -c user.name=t -c user.email=t@example.invalid -c commit.gpgsign=false ` +
    "commit -q --allow-empty -m moved";
  for (const [run, stderr, prepare] of [
    [`${echo("bad")}; false`, /failed: keep/, () => {}],
    [command("moving"), /the branch main moved meanwhile/, () => writeFileSync(move, "")],
    [`${echo("home")}; ${commit}`, /the revision HEAD of the home moved meanwhile/, () => {}],
  ] as const) {
    declaring({ keep: run });
    approved(base);
    prepare();
    const answered = spawnSync(process.execPath, [cli, "home", "approve"], { cwd: repo, input: "y\n", encoding: "utf8" });
    assert.equal(answered.status, 1, run);
    assert.match(answered.stderr, stderr);
    assert.equal(config(), commented(base), run);
  }

  const target = declaring({ keep: command("approval") });
  approved(base);
  writeFileSync(next, commented(a));
  const refused = approve(["--yes", "--commit", target]);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /the approved commit moved meanwhile/);
  assert.equal(config(), commented(a));
  assert.equal(worktrees(), trees);
});

test("added, removed and changed checks all run, and then the commit is approved", { timeout: TEST_LIMIT_MS }, () => {
  const base = declaring({ keep: echo("keep"), changed: echo("old"), gone: echo("gone") });
  approved(base);
  const head = declaring({
    keep: { run: echo("keep"), files: echo("file") }, changed: echo("new"), added: echo("added"),
  });
  const trees = worktrees();
  const result = approve(["--yes", "--commit", head]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(ran(), "keep\nnew\nadded\ngone\nfile README.md\n");
  assert.equal(config(), commented(head));
  assert.equal(git(home, "rev-parse", `refs/churn/approved/${head}`), head);
  assert.equal(worktrees(), trees);
});

test("a change of guidance only runs no command", () => {
  const base = declaring({ keep: echo("keep") });
  approved(base);
  const head = declaring({ keep: echo("keep") }, "Be brief.");
  const result = approve(["--yes", "--commit", head]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(ran(), "");
  assert.equal(config(), commented(head));
});

// A finished patch of the home.

/** A state directory of its own, so that patch records do not leak between tests. */
const freshState = () => mkdtempSync(join(root, "patches-"));

/** The patch that turns `base` into a commit with these checks; leaves the home at `base`. */
function patchOf(base: string, checks: Parameters<typeof declaring>[0]) {
  declaring(checks);
  // Not `git`, which trims the final newline and corrupts the patch.
  const patch = execFileSync("git", ["-C", home, "diff", "--binary", "--full-index", "--no-renames", base, "HEAD"]);
  git(home, "reset", "-q", "--hard", base);
  return patch;
}

/** A merged work order whose patch of the home is ready. */
function finishedOrder(state: string, slug: string, base: string, patch: Buffer, readyAt: string) {
  const path = join(state, `${slug}.patch`);
  writeFileSync(path, patch);
  const db = openDb(statePaths({ ...process.env, CHURN_STATE_DIR: state }, "t").db);
  const { orderId } = createOrder(db, {
    factory: "t", repo, slug, title: slug, goal: "g", direct: true, definitionHash: "", homeCommit: base, homePatch: true,
  });
  db.prepare("UPDATE orders SET state = 'merged' WHERE order_id = ?").run(orderId);
  db.prepare("UPDATE events SET settled_at = created_at WHERE order_id = ?").run(orderId);
  db.prepare("UPDATE home_patches SET patch_path = ?, ready_at = ? WHERE order_id = ?").run(path, readyAt, orderId);
  db.close();
  return { orderId, path };
}

function shownPatch(state: string) {
  const roster = churn(["roster", "--json"], { CHURN_STATE_DIR: state });
  assert.equal(roster.status, 0, roster.stderr);
  return JSON.parse(roster.stdout).repos[0].orders[0].homePatch;
}

function commitInHome(...messages: string[]) {
  git(home, "add", ".");
  git(home, "commit", "-q", "--allow-empty", ...messages.flatMap((message) => ["-m", message]));
}

function unrelated() {
  writeFileSync(join(home, "notes.txt"), `${Math.random()}\n`);
  commitInHome("unrelated");
}

/** A home approved at a new base, with a finished order that changes its check. */
function ready(check = echo("patched")) {
  const base = declaring({ keep: echo("keep") });
  approved(base);
  const state = freshState();
  const patch = patchOf(base, { keep: check });
  return { base, state, ...finishedOrder(state, "adapted", base, patch, new Date().toISOString()) };
}

test("the roster shows a patch that no commit of the home holds", { timeout: TEST_LIMIT_MS }, () => {
  const { base, state, path } = ready();
  assert.equal(shownPatch(state).base, base);
  unrelated();
  assert.equal(shownPatch(state).patch, path);

  git(home, "apply", "--index", path);
  writeFileSync(join(home, ".factory/factory.yaml"), `${readFileSync(join(home, ".factory/factory.yaml"), "utf8")}# Edited.\n`);
  commitInHome("edited");
  assert.equal(shownPatch(state).patch, path);
});

test("the roster hides a patch that was applied and committed by hand", { timeout: TEST_LIMIT_MS }, () => {
  for (const before of [() => {}, unrelated]) {
    const { state, path } = ready();
    before();
    git(home, "apply", "--index", path);
    commitInHome("applied");
    assert.equal(shownPatch(state), undefined);
  }
});

test("the roster hides a patch whose order a commit of the home names", { timeout: TEST_LIMIT_MS }, () => {
  const { state, orderId } = ready();
  commitInHome("by another way", `Churn-Order: ${orderId}`);
  assert.equal(shownPatch(state), undefined);
});

// `churn home approve` without `--commit`, which takes a finished patch.

const answer = (state: string, input: string) =>
  spawnSync(process.execPath, [cli, "home", "approve"], {
    cwd: repo, input, env: { ...process.env, CHURN_STATE_DIR: state }, encoding: "utf8",
  });
const headOfHome = () => git(home, "rev-parse", "HEAD");
const untouched = () => [headOfHome(), git(home, "status", "--porcelain"), git(home, "for-each-ref"), config()];
const commitsSince = (base: string) => git(home, "rev-list", "--count", `${base}..HEAD`);

/** Runs `body` with this pre-commit hook in the home. */
function hooked(script: string, body: () => void) {
  const hook = join(home, ".git/hooks/pre-commit");
  mkdirSync(dirname(hook), { recursive: true });
  writeFileSync(hook, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  try {
    body();
  } finally {
    rmSync(hook);
  }
}

test("one yes applies, commits, proves and approves the patch", { timeout: TEST_LIMIT_MS }, () => {
  const { base, state, orderId } = ready();
  const result = answer(state, "y\n");
  assert.equal(result.status, 0, result.stderr);
  const places = [orderId, "echo patched", "changed checks: keep", "[y/N]"].map((text) => result.stdout.indexOf(text));
  assert.ok(places.every((place) => place >= 0), result.stdout);
  assert.deepEqual(places, places.toSorted((a, b) => a - b), result.stdout);
  assert.equal(result.stdout.match(/\[y\/N\]/g)!.length, 1);
  assert.equal(ran(), "patched\n");
  assert.equal(git(home, "rev-parse", "HEAD^"), base);
  assert.match(git(home, "log", "-1", "--format=%B"), new RegExp(`^Churn-Order: ${orderId}$`, "m"));
  assert.equal(config(), commented(headOfHome()));
  assert.equal(shownPatch(state), undefined);
});

test("no, end of input, a worker and --yes without a SHA apply nothing", { timeout: TEST_LIMIT_MS }, () => {
  const { state } = ready();
  const before = untouched();
  for (const input of ["n\n", ""]) {
    const result = answer(state, input);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Nothing was changed/);
  }
  const worker = approve([], { CHURN_WORKER: "1", CHURN_STATE_DIR: state });
  assert.equal(worker.status, 1);
  assert.match(worker.stderr, /a worker may run no churn command/);
  const unreviewed = approve(["--yes"], { CHURN_STATE_DIR: state });
  assert.equal(unreviewed.status, 1);
  assert.match(unreviewed.stderr, /full SHA/);
  assert.deepEqual(untouched(), before);
});

test("a failed check keeps the commit, and a second run approves it", { timeout: TEST_LIMIT_MS }, () => {
  const flag = join(root, "failing");
  const { base, state } = ready(`${echo("patched")}; test ! -e ${flag}`);
  writeFileSync(flag, "");
  const failed = answer(state, "y\n");
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /failed: keep, log /);
  assert.ok(failed.stderr.includes(`churn home approve '${repo}'`), failed.stderr);
  const commit = headOfHome();
  assert.equal(commitsSince(base), "1");
  assert.equal(config(), commented(base));

  rmSync(flag);
  const again = answer(state, "y\n");
  assert.equal(again.status, 0, again.stderr);
  assert.equal(headOfHome(), commit);
  assert.equal(commitsSince(base), "1");
  assert.equal(config(), commented(commit));
});

test("a failing pre-commit hook leaves the home clean at the base", { timeout: TEST_LIMIT_MS }, () => {
  const { base, state } = ready();
  hooked("exit 1", () => {
    const result = answer(state, "y\n");
    assert.equal(result.status, 1);
    assert.match(result.stderr, /could not commit the patch[\s\S]*Nothing was changed/);
  });
  assert.equal(headOfHome(), base);
  assert.equal(git(home, "status", "--porcelain"), "");
  assert.equal(config(), commented(base));
});

test("a commit that a hook changed stays, unapproved", { timeout: TEST_LIMIT_MS }, () => {
  const { base, state } = ready();
  hooked("echo x > added.txt; git add added.txt", () => {
    const result = answer(state, "y\n");
    assert.equal(result.status, 1);
    assert.match(result.stderr, /a hook changed the commit[\s\S]*is not approved/);
  });
  assert.equal(git(home, "rev-parse", "HEAD^"), base);
  assert.equal(config(), commented(base));
  assert.equal(ran(), "");
});
