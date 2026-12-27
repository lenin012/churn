// A home lands under the approved commit, and only its proofs count. The real hc, wt and pi, and stub workers.
import {
  CHURN_CONFIG_DIR, CHURN_STATE_DIR, churn, git, HOME, makeRepo, PROJECT_STATE_DIR, repo, root, TEST_LIMIT_MS, until,
} from "./env.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileProof, hasPassingProof, migrations, openDb } from "../src/db.ts";
import { agentDir } from "../src/pi.ts";
import { fakeModel, withoutPi } from "./fake.ts";
import { foremanFactory } from "./foreman-factory.ts";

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

const model = await fakeModel(CHURN_STATE_DIR!, HOME!);
copyFileSync(
  join(CHURN_STATE_DIR!, "pi-agent/models.json"),
  join(agentDir(CHURN_STATE_DIR!, join(signIn, "auth.json")), "models.json"),
);

const configOf = (commit: string) =>
  `side: personal\naccounts: { personal: { piSignInDir: ${signIn} } }\n` +
  `factories: [{ path: ${repo}, home: { path: ${home}, commit: "${commit}" } }]\n` +
  `trees: [{ path: ${root}, accounts: [personal] }]\n`;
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
