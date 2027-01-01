// A patch of a project home that is planned, implemented and reviewed before the owner is offered it. The real hc, wt and
// git, the foreman's stand-in, and stub workers.
import {
  CHURN_CONFIG_DIR, CHURN_STATE_DIR, churn, cli, git, HOME, makeRepo, PROJECT_STATE_DIR, repo, root, TEST_LIMIT_MS, until,
  worker,
} from "../env.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { createOrder, openDb } from "../../src/db.ts";
import { agentDir } from "../../src/pi.ts";
import { type Call, fakeModel } from "../fake.ts";
import { foremanFactory } from "../foreman-factory.ts";
import { pending, waking } from "../wait-state.ts";

makeRepo({ "README.md": "code\n" });

const LANE = `  lanes:
    line-assembly:
      goal: Change the factory.
      checks:
        definition: { run: churn validate-definition, required: false }
      blueprint:
        worker: foreman
        start: { to: plan }
        stages:
          plan: { worker: planner, prompt: Plan., to: implement }
          implement: { worker: implementer, prompt: Change., to: review }
          review:
            worker: reviewer
            prompt: Review.
            to:
              - stage: implement
                when: Changes.
                x-churn: { outcomes: [changes_requested] }
              - stage: end
                when: Approved.
                x-churn: { outcomes: [approve] }
`;

const files: Record<string, string> = {
  ...foremanFactory(),
  ".factory/workers/implementer/worker.md": worker("implement"),
  ".factory/workers/reviewer/worker.md": worker("review"),
};
files[".factory/factory.yaml"] = files[".factory/factory.yaml"]!.replace("\nblueprint:\n", () => `\n${LANE}blueprint:\n`);

const home = join(root, "home");
for (const [name, text] of Object.entries(files)) {
  mkdirSync(dirname(join(home, name)), { recursive: true });
  writeFileSync(join(home, name), text);
}
git(home, "init", "-q", "-b", "main");
git(home, "add", ".");
git(home, "-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false",
  "commit", "-q", "-m", "factory");
const approved = git(home, "rev-parse", "HEAD");

const signIn = join(root, "sign-in");
mkdirSync(signIn);
writeFileSync(join(signIn, "auth.json"), "{}");
const model = await fakeModel(CHURN_STATE_DIR!, HOME!);
copyFileSync(
  join(CHURN_STATE_DIR!, "pi-agent/models.json"),
  join(agentDir(CHURN_STATE_DIR!, join(signIn, "auth.json")), "models.json"),
);
writeFileSync(
  join(CHURN_CONFIG_DIR!, "config.yaml"),
  `side: personal\naccounts: { personal: { piSignInDir: ${signIn} } }\n` +
    `factories: [{ path: ${repo}, home: { path: ${home}, commit: "${approved}" } }]\n` +
    `trees: [{ path: ${root}, accounts: [personal] }]\n`,
);

function rows(sql: string, ...values: string[]): any[] {
  const db = new DatabaseSync(join(PROJECT_STATE_DIR, "churn.sqlite"), { readOnly: true, timeout: 60_000 });
  try {
    return db.prepare(sql).all(...values).map((row) => ({ ...row }));
  } finally {
    db.close();
  }
}

const orderRow = (slug: string) => rows("SELECT state, reason, merged_commit FROM orders WHERE slug = ?", slug)[0];
const patchRow = (slug: string) =>
  rows("SELECT patch_path, proposed_path, tree FROM home_patches WHERE order_id = ?", `t/${slug}`)[0];
const attemptRow = (id: string) => rows("SELECT run_dir, reviewed_change FROM attempts WHERE attempt_id = ?", id)[0];
const busy = (slug: string) => pending(`t/${slug}`) || waking(`t/${slug}`);
const briefOf = (id: string) => readFileSync(join(attemptRow(id).run_dir, "brief.md"), "utf8");
const state = () => [git(repo, "rev-parse", "main"), git(home, "rev-parse", "HEAD"), git(home, "status", "--porcelain")];

const task = (role: string, script: string): Call => ["add_task", { role, brief: `Do it.\n\nstub:\n${script}` }];
const start = (n: number): Call => ["start_attempt", { task: n }];
const done = "say Done.\\nOUTCOME: done";
const change = (word: string) => `write .churn-home/.factory/notes.md ${word}\n${done}`;

/**
 * A reviewed patch order in the lane, and its wake. `steps` is what the foreman does on a new order, under `new`, and
 * after each attempt, under its `<role>/<n>`.
 */
function order(slug: string, steps: Record<string, Call[] | (() => Call[])>) {
  model.scripts[slug] = (prompt) => {
    const event = /Event: attempt [\w-]+\/([\w-]+\/\d+) of/.exec(prompt)?.[1] ?? "new";
    const step = steps[event] ?? [];
    return typeof step === "function" ? step() : step;
  };
  mkdirSync(PROJECT_STATE_DIR, { recursive: true });
  const db = openDb(join(PROJECT_STATE_DIR, "churn.sqlite"));
  try {
    createOrder(db, {
      factory: "t", repo, slug, title: slug, goal: "Change the factory.", direct: true, definitionHash: "h",
      homeCommit: approved, homePatch: true, reviewedPatch: true, lane: "line-assembly",
    });
  } finally {
    db.close();
  }
  const woken = churn(["wake", `t/${slug}`]);
  assert.equal(woken.status, 0, woken.stderr);
}

const ended = (slug: string) => until(() => orderRow(slug).state !== "open" && !busy(slug), `${slug} to end`);
const options = { timeout: TEST_LIMIT_MS };

test("only the approval of the newest patch offers it, and findings lead to a fix", options, async () => {
  const before = state();
  const release = join(root, "release-review");
  order("reviewed", {
    new: [task("planner", done), task("implementer", change("first")), start(1)],
    "planner/1": [start(2)],
    "implementer/1": [task("reviewer", "say notes.md is wrong.\\nOUTCOME: changes_requested"), start(3)],
    "reviewer/1": [task("implementer", change("second")), start(4)],
    "implementer/2": [task("reviewer", `wait ${release}\nsay Right.\\nOUTCOME: approve`), start(5)],
  });
  await until(
    () => orderRow("reviewed").state !== "open" || existsSync(join(attemptRow("reviewed/reviewer/2")?.run_dir ?? root, "brief.md")),
    "the second review",
  );

  assert.equal(orderRow("reviewed").state, "open", orderRow("reviewed").reason);
  assert.equal(patchRow("reviewed").patch_path, null);
  assert.match(patchRow("reviewed").proposed_path, /home\.patch$/);
  const roster = () => {
    const shown = churn(["roster", "--json"]);
    assert.equal(shown.status, 0, shown.stderr);
    return JSON.parse(shown.stdout).repos[0].orders.find((o: { slug: string }) => o.slug === "reviewed");
  };
  assert.equal(roster().homePatch, undefined);
  const first = briefOf("reviewed/reviewer/1");
  assert.match(first, /## Home patch\n[\s\S]*\+\+\+ b\/\.factory\/notes\.md[\s\S]*\n\+first\n/);
  const second = briefOf("reviewed/reviewer/2");
  assert.match(second, /## The fix diff\n[\s\S]*\n-first\n\+second\n/);
  assert.match(second, /It read the home patch that gives the tree `[0-9a-f]+`/);
  for (const id of ["planner/1", "implementer/1", "reviewer/1"]) {
    assert.match(briefOf(`reviewed/${id}`), /\n## Factory definition reference\n/);
  }

  writeFileSync(release, "");
  await ended("reviewed");
  assert.deepEqual(orderRow("reviewed"), { state: "merged", reason: null, merged_commit: null });
  const { patch_path: patch, tree } = patchRow("reviewed");
  assert.match(readFileSync(patch, "utf8"), /\n\+second\n/);
  assert.equal(attemptRow("reviewed/reviewer/2").reviewed_change, `home:${approved}:${tree}`);
  assert.equal(roster().homePatch.patch, patch);
  assert.deepEqual(state(), before);
  assert.equal(git(repo, "branch", "--list", "churn/reviewed"), "");
  const db = openDb(join(PROJECT_STATE_DIR, "churn.sqlite"));
  try {
    db.prepare("UPDATE home_patches SET patch_path = NULL, ready_at = NULL WHERE order_id = ?").run("t/reviewed");
  } finally {
    db.close();
  }
});

/** An order whose one implementer proposes a patch, and whose review then does `review`. */
const oneReview = (review: string, before = () => {}, word = "proposed") => ({
  // A lane's first task is at its entry stage.
  new: [task("planner", done), task("implementer", change(word)), start(1)],
  "planner/1": [start(2)],
  "implementer/1": () => {
    before();
    return [task("reviewer", review), start(3)];
  },
});

for (const [slug, review, tamper] of [
  ["before-review", "say OUTCOME: approve", true],
  ["during-review", "write .churn-home/.factory/notes.md other\nsay OUTCOME: approve", false],
] as const) {
  test(`a copy that changed ${slug.replace("-", " the ")} stops it, and nothing is offered`, options, async () => {
    const before = state();
    const copy = join(`${repo}.churn-${slug}`, ".churn-home/.factory/notes.md");
    order(slug, oneReview(review, () => tamper && writeFileSync(copy, "other\n")));
    await ended(slug);
    assert.equal(orderRow(slug).state, "blocked");
    assert.equal(patchRow(slug).patch_path, null);
    assert.equal(attemptRow(`${slug}/reviewer/1`)?.reviewed_change ?? null, null);
    const recorded = tamper
      ? orderRow(slug).reason
      : JSON.parse(rows("SELECT payload FROM events WHERE event_id = ?", `ended:${slug}/reviewer/1`)[0].payload).error;
    assert.match(recorded, /no longer holds the proposed patch/);
    assert.deepEqual(state(), before);
  });
}

test("a change outside .factory/ fails the implementer and names the path", options, async () => {
  const before = state();
  order("outside", {
    new: [task("planner", done), task("implementer", `write .churn-home/README.md x\n${done}`), start(1)],
    "planner/1": [start(2)],
  });
  await ended("outside");
  assert.equal(orderRow("outside").state, "blocked");
  const [{ payload }] = rows("SELECT payload FROM events WHERE event_id = 'ended:outside/implementer/1'");
  assert.match(JSON.parse(payload).error, /may change only \.factory\/, and these changed too: README\.md/);
  assert.deepEqual(patchRow("outside"), { patch_path: null, proposed_path: null, tree: null });
  assert.deepEqual(state(), before);
});

// Last, because it moves the approved commit of the home.
test("home approve applies exactly the reviewed tree, and no other or stale patch", options, async () => {
  order("approval", oneReview("say OUTCOME: approve", () => {}, "second"));
  await ended("approval");
  assert.equal(orderRow("approval").state, "merged", orderRow("approval").reason);
  order("second", oneReview("say OUTCOME: approve"));
  await ended("second");
  assert.equal(orderRow("second").state, "merged", orderRow("second").reason);
  const approve = () =>
    spawnSync(process.execPath, [cli, "home", "approve"], { cwd: repo, input: "y\n", encoding: "utf8" });
  const { patch_path: patch, tree } = patchRow("approval");
  const reviewed = readFileSync(patch, "utf8");
  const before = state();

  // The other patch is put aside, so that only the changed one could be taken.
  const other = patchRow("second").patch_path;
  const config = join(CHURN_CONFIG_DIR!, "config.yaml");
  const registration = readFileSync(config, "utf8");
  try {
    renameSync(other, `${other}.aside`);
    writeFileSync(patch, reviewed.replace("\n+second\n", "\n+tampered\n"));
    const refused = approve();
    assert.notEqual(refused.status, 0, refused.stdout);
    assert.match(refused.stdout, /the patch of t\/approval is not taken: it is not the reviewed patch of the order\. Hand in a new order/);
    assert.deepEqual(state(), before);

    writeFileSync(patch, reviewed);
    renameSync(`${other}.aside`, other);
    const applied = approve();
    assert.equal(applied.status, 0, applied.stderr);
    assert.equal(git(home, "rev-parse", "HEAD^{tree}"), tree);

    const after = state();
    const stale = approve();
    assert.equal(stale.status, 0, stale.stderr);
    assert.match(stale.stdout, /the patch of t\/second is not taken: it is stale/);
    assert.deepEqual(state(), after);
  } finally {
    writeFileSync(patch, reviewed);
    if (existsSync(`${other}.aside`)) renameSync(`${other}.aside`, other);
    git(home, "reset", "--hard", approved);
    writeFileSync(config, registration);
  }
});
