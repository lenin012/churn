// An adaptation order of a project home: its workers edit a copy in the worktree, and its result is a patch of the home.
import {
  CHURN_CONFIG_DIR, CHURN_STATE_DIR, churn, git, HOME, makeRepo, PROJECT_STATE_DIR, repo, root, TEST_LIMIT_MS, until,
  worker,
} from "../env.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { order } from "../../src/order.ts";
import { agentDir } from "../../src/pi.ts";
import { type Call, fakeModel } from "../fake.ts";
import { foremanFactory } from "../foreman-factory.ts";
import { landed, pending, waking } from "../wait-state.ts";

makeRepo({ "README.md": "code\n" });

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

const home = join(root, "flow-home");
mkdirSync(home);
git(home, "init", "-q", "-b", "main");
// Only a planner and an implementer work on a patch order.
const approved = commitFiles(home, { ...foremanFactory(), ".factory/workers/implementer/worker.md": worker("implement") });

const signIn = join(root, "sign-in");
mkdirSync(signIn);
writeFileSync(join(signIn, "auth.json"), "{}");

const model = await fakeModel(CHURN_STATE_DIR!, HOME!);
copyFileSync(
  join(CHURN_STATE_DIR!, "pi-agent/models.json"),
  join(agentDir(CHURN_STATE_DIR!, join(signIn, "auth.json")), "models.json"),
);

function register(at?: { path: string; commit: string }) {
  const entry = at ? `, home: { path: ${at.path}, commit: "${at.commit}" }` : "";
  writeFileSync(
    join(CHURN_CONFIG_DIR!, "config.yaml"),
    `side: personal\naccounts: { personal: { piSignInDir: ${signIn} } }\nfactories: [{ path: ${repo}${entry} }]\n` +
      `trees: [{ path: ${root}, accounts: [personal] }]\n`,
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

const orderRow = (slug: string) => rows("SELECT state, reason, merged_commit FROM orders WHERE slug = ?", slug)[0];
const busy = (slug: string) => pending(`t/${slug}`) || waking(`t/${slug}`);

/** The foreman gives the implementer this stub script. */
function script(slug: string, stub: string) {
  model.scripts[slug] = (prompt) =>
    prompt.includes("a new work order")
      ? [["add_task", { role: "implementer", brief: `Adapt it.\n\nstub:\n${stub}` }], ["start_attempt", { task: 1 }]]
      : [];
}

async function adapt(slug: string, stub: string) {
  script(slug, stub);
  await handIn(slug);
}

async function handIn(slug: string) {
  const goal = join(root, "goal.md");
  writeFileSync(goal, "Adapt the factory.\n");
  await order({ title: slug, goalFile: goal, repo, direct: true, homePatch: true });
}

const history = (dir: string) => git(dir, "log", "--all", "--format=%H");
const done = "say Adapted.\\nOUTCOME: done";
const options = { timeout: TEST_LIMIT_MS };

test("a patch order settles with a patch of the home, and nothing lands", options, async () => {
  register({ path: home, commit: approved });
  const before = [history(repo), history(home)];
  await adapt("adapted", `write .churn-home/notes.md adapted\n${done}`);
  await until(
    () => orderRow("adapted").state === "blocked" || (orderRow("adapted").state === "merged" && !busy("adapted")),
    "the patch",
  );
  assert.deepEqual(orderRow("adapted"), { state: "merged", reason: null, merged_commit: null });
  assert.equal(git(repo, "branch", "--list", "churn/adapted"), "");
  assert.deepEqual([history(repo), history(home)], before);
  assert.equal(git(home, "status", "--porcelain"), "");
  assert.match(readFileSync(join(CHURN_CONFIG_DIR!, "config.yaml"), "utf8"), new RegExp(approved));
  assert.ok(rows("SELECT * FROM outbox").every((row) => !JSON.stringify(row).includes("order.merged")));

  const [{ run_dir: runDir }] = rows("SELECT run_dir FROM attempts WHERE order_id = 't/adapted'");
  const result = JSON.parse(readFileSync(join(runDir, "attempt-result.json"), "utf8"));
  assert.equal(result.base, approved);
  const [{ patch_path: patch }] = rows("SELECT patch_path FROM home_patches WHERE order_id = 't/adapted'");
  assert.ok(result.command.endsWith(` apply --index '${patch}'`), result.command);

  const roster = (...args: string[]) => {
    const shown = churn(["roster", "--json", ...args]);
    assert.equal(shown.status, 0, shown.stderr);
    return JSON.parse(shown.stdout).repos[0].orders.find((o: any) => o.slug === "adapted");
  };
  assert.deepEqual(roster().homePatch, { patch, base: approved, command: result.command });
  const { order: id, slug, title, state, lane, mergedCommit, updatedAt, unreadReply, homePatch } = roster();
  assert.deepEqual(roster("--short"), {
    order: id, slug, title, state, lane, mergedCommit, updatedAt, unreadReply, attemptCount: 1, homePatch,
  });

  const clone = join(root, "clone");
  git(root, "clone", "-q", home, clone);
  const applied = spawnSync("sh", ["-c", result.command.replace(/^git -C '[^']*'/, `git -C '${clone}'`)], { encoding: "utf8" });
  assert.equal(applied.status, 0, applied.stderr);
  assert.equal(readFileSync(join(clone, "notes.md"), "utf8"), "adapted\n");

  const refused = churn(["merge", "t/adapted"]);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /only you apply/);

  // Once the owner approves another commit, the patch no longer fits.
  register({ path: home, commit: commitFiles(home, { "other.md": "newer\n" }) });
  assert.equal(roster().homePatch, undefined);
  assert.ok(!("homePatch" in roster("--short")));
  register({ path: home, commit: approved });
});

test("an order of two steps makes one patch, after the second", options, async () => {
  register({ path: home, commit: approved });
  const step = (file: string): Call =>
    ["add_task", { role: "implementer", brief: `Adapt it.\n\nstub:\nwrite .churn-home/${file} yes\n${done}` }];
  model.scripts.steps = (prompt) =>
    prompt.includes("a new work order")
      ? [step("one.md"), step("two.md"), ["start_attempt", { task: 1 }]]
      : [["start_attempt", { task: 2 }]];
  await handIn("steps");
  await until(() => orderRow("steps").state !== "open" && !busy("steps"), "the steps");
  assert.deepEqual(orderRow("steps"), { state: "merged", reason: null, merged_commit: null });
  assert.deepEqual(rows("SELECT n, state FROM tasks WHERE order_id = 't/steps' ORDER BY n"), [
    { n: 1, state: "passed" }, { n: 2, state: "passed" },
  ]);
  const [{ patch_path: patch, attempt_id: attempt }] = rows("SELECT patch_path, attempt_id FROM home_patches WHERE order_id = 't/steps'");
  assert.equal(attempt, "steps/implementer/2");
  const text = readFileSync(patch, "utf8");
  for (const file of ["one.md", "two.md"]) assert.ok(text.includes(`+++ b/${file}\n`), text);
});

for (const [name, stub, error] of [
  ["empty", "", /there is no patch/],
  ["invalid", "write .churn-home/.factory/factory.yaml nonsense\n", /no valid factory/],
  ["code-edit", "write stray.ts x\n", /only \.churn-home\/ may change.*stray\.ts/],
] as const) {
  test(`the attempt fails: ${name}`, options, async () => {
    register({ path: home, commit: approved });
    await adapt(name, `${stub}${done}`);
    await until(() => orderRow(name).state !== "open" && !busy(name), `${name} to fail`);
    assert.equal(orderRow(name).state, "blocked");
    assert.deepEqual(rows("SELECT state FROM tasks WHERE order_id = ?", `t/${name}`), [{ state: "failed" }]);
    const [{ payload }] = rows("SELECT payload FROM events WHERE order_id = ? AND kind = 'attempt_ended'", `t/${name}`);
    assert.match(JSON.parse(payload).error, error);
    assert.deepEqual(rows("SELECT patch_path FROM home_patches WHERE order_id = ?", `t/${name}`), [{ patch_path: null }]);
    // Unfinished pinned work would refuse the legacy test, which registers no home.
    assert.equal(churn(["cancel", `t/${name}`]).status, 0);
  });
}

test("a legacy adaptation order still lands", options, async () => {
  commitFiles(repo, foremanFactory());
  register();
  script("legacy", "write fixed yes\nwrite .factory/notes.md adapted\nsay Adapted.\\nCOMMIT: fix: adapt the factory\\nOUTCOME: done");
  const goal = fileURLToPath(new URL("../../assets/adapt-factory.md", import.meta.url));
  const made = churn(["order", "--title", "legacy", "--goal-file", goal, "--direct"]);
  assert.equal(made.status, 0, made.stderr);
  await until(
    () => orderRow("legacy").state === "blocked" ||
      (rows("SELECT 1 FROM tasks WHERE order_id = 't/legacy' AND state = 'passed'").length > 0 && !busy("legacy")),
    "legacy to pass",
  );
  const merged = churn(["merge", "t/legacy"]);
  assert.equal(merged.status, 0, merged.stderr);
  await until(() => landed("t/legacy"), "legacy to merge");
  assert.equal(orderRow("legacy").state, "merged", orderRow("legacy").reason);
  assert.equal(git(repo, "branch", "--list", "churn/legacy"), "");
  assert.ok(existsSync(join(repo, ".factory/notes.md")));
});
