// Which landings count toward a full run (ADR 0085).
import {
  cli, finished, git, makeRepo, PROJECT_STATE_DIR, repo, root, churn, started, TEST_LIMIT_MS, until, worker,
} from "../env.ts";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { addPendingLanding, createOrder, createRequest, openDb } from "../../src/db.ts";
import { settleLandings } from "../../src/periodic-full-checks.ts";
import { commitOnMain, mainHead, orderOf, rows, withDb } from "../feature-landing-env.ts";
import { foremanWorker } from "../foreman-factory.ts";
import { integrationLane, integrationWorker } from "../integration-lane.ts";

const limit = { timeout: TEST_LIMIT_MS };
const failing = join(root, "fail-checks");
const factoryFile = ".factory/factory.yaml";

// What the check of level `full` does: nothing, or the shell line in this file.
const fullScript = join(root, "full-script");
const held = join(root, "held-run");

const factory = (enabled: boolean) => `schemaVersion: "0.2.0"
name: test
description: A factory for tests.
codeForges: [github]
repositories:
  - owner: example
    name: test
workerDefaults:
  harness:
    type: stub
    model: none
x-churn:
  id: t
  account: personal
  merge:
    target: main
  limits:
    attempts: 2
  layeredChecks: { enabled: ${enabled} }
  checks:
    typecheck: { run: "test ! -e ${failing}", level: station }
    integration: { run: "test ! -e ${fullScript} || . ${fullScript}", level: full }
  lanes:
${integrationLane()}blueprint:
  worker: foreman
  start:
    to: work
  stages:
    work:
      worker: implementer
      prompt: Do the work.
      x-churn: { checks: [typecheck] }
      to: end
`;

makeRepo({
  [factoryFile]: factory(false),
  ".factory/workers/foreman/worker.md": foremanWorker,
  ".factory/workers/implementer/worker.md": worker("implement"),
  ".factory/workers/reviewer/worker.md": worker("review"),
  ...integrationWorker,
});

/** An owner's commit, which is no landing of Churn. */
function turn(enabled: boolean) {
  writeFileSync(join(repo, factoryFile), factory(enabled));
  git(repo, "commit", "-qam", `layered checks ${enabled}`);
}

async function attempt(role: string, slug: string, script: string) {
  const { terminal } = started(role, slug, script);
  await finished(terminal);
}

/** A work order whose only task has passed. Without its input it is worked by hand. */
async function ready(slug: string, { lane, script = `write ${slug}-file yes\n` }: { lane?: string; script?: string } = {}) {
  mkdirSync(PROJECT_STATE_DIR, { recursive: true });
  withDb((db) => {
    const { orderId } = createOrder(db, {
      factory: "t", repo, slug, title: slug, goal: "g", direct: true, definitionHash: "", lane,
    });
    db.prepare("DELETE FROM events WHERE order_id = ?").run(orderId);
  });
  await attempt(lane ? "integration" : "implementer", slug, `${script}say Did it.\\nOUTCOME: done`);
}

async function merge(slug: string) {
  const result = churn(["merge", `t/${slug}`]);
  assert.equal(result.status, 0, result.stderr);
  await until(() => !rows("SELECT * FROM merges").length, `the merge of ${slug}`);
}

async function land(slug: string, options?: Parameters<typeof ready>[1]) {
  await ready(slug, options);
  await merge(slug);
  assert.equal(orderOf(slug).state, "merged", orderOf(slug).reason);
}

const project = () => rows("SELECT opted_in_commit, every_merges FROM full_check_projects")[0];
/** The landings that count, with whether each is still pending. */
const landings = () =>
  rows("SELECT order_id, commit_sha, landed_at IS NULL AS pending FROM full_check_landings ORDER BY rowid")
    .map((row) => [row.order_id, row.commit_sha, Boolean(row.pending)]);

test("a disabled project counts nothing, and the landing that turns the switch on only opts in", limit, async () => {
  await land("disabled");
  assert.equal(project(), undefined);
  assert.deepEqual(landings(), []);

  await ready("opting", { script: "write opting-file yes\n" });
  const worktree = `${repo}.churn-opting`;
  writeFileSync(join(worktree, factoryFile), factory(true));
  git(worktree, "commit", "-qam", "layered checks on");
  await merge("opting");

  assert.equal(orderOf("opting").state, "merged", orderOf("opting").reason);
  assert.deepEqual(project(), { opted_in_commit: mainHead(), every_merges: 10 });
  assert.deepEqual(landings(), []);
});

test("each landing counts once, also when its merge is replayed", limit, async () => {
  const tip = project()!.opted_in_commit;
  commitOnMain("outside");
  assert.deepEqual(landings(), []);

  await land("one");
  const one = mainHead();
  await land("two");
  const counted = [["t/one", one, false], ["t/two", mainHead(), false]];
  assert.deepEqual(landings(), counted);
  assert.equal(project()!.opted_in_commit, tip);

  git(repo, "branch", "churn/one", one);
  await merge("one");
  assert.deepEqual(landings(), counted);
});

test("a no-op, a failed merge and a landing on a feature branch do not count", limit, async () => {
  const before = landings();

  await land("nothing", { script: "" });
  assert.deepEqual(landings(), before);

  await ready("failed");
  writeFileSync(failing, "");
  try {
    await merge("failed");
  } finally {
    rmSync(failing);
  }
  assert.equal(orderOf("failed").state, "blocked");
  assert.deepEqual(landings(), before);

  withDb((db) => {
    const { orderId } = createOrder(db, {
      factory: "t", repo, slug: "slice", title: "slice", goal: "g", direct: true, definitionHash: "", lane: "integration",
    });
    db.prepare("DELETE FROM events WHERE order_id = ?").run(orderId);
    const requestId = createRequest(db, { repo, text: "A feature." });
    db.prepare("INSERT INTO features (request_id, repo, title, target, brief, created_at) VALUES (?, ?, 'f', 'churn/f', '{}', 'x')")
      .run(requestId, repo);
    db.prepare("INSERT INTO feature_slices (order_id, feature_id, slice_id) VALUES (?, ?, 's1')").run(orderId, requestId);
  });
  const main = mainHead();
  await attempt("integration", "slice", "write slice-file yes\nsay Did it.\\nOUTCOME: done");
  await attempt("reviewer", "slice", "stub reviewer:\nsay OUTCOME: approve");
  await merge("slice");

  assert.equal(orderOf("slice").state, "merged", orderOf("slice").reason);
  assert.equal(mainHead(), main);
  assert.deepEqual(landings(), before);
});

test("a pending landing is kept if the target holds its commit, and dropped if not", limit, async () => {
  const before = landings();
  git(repo, "switch", "-q", "-c", "aside");
  const unlanded = commitOnMain("aside-file");
  git(repo, "switch", "-q", "main");
  const landed = commitOnMain("killed-file");
  const pending = (orderId: string, commit: string) =>
    withDb((db) => addPendingLanding(db, { repo, orderId, commit, tip: landed, every: 10 }));
  pending("t/before", unlanded);
  pending("t/after", landed);

  const db = openDb(join(PROJECT_STATE_DIR, "churn.sqlite"));
  try {
    // Twice, as a reconcile after a replay would.
    await settleLandings(db, repo, "refs/heads/main");
    await settleLandings(db, repo, "refs/heads/main");
  } finally {
    db.close();
  }

  assert.deepEqual(landings(), [...before, ["t/after", landed, false]]);
});

test("turning the switch off forgets the count, and turning it on starts a new tip", limit, async () => {
  turn(false);
  await land("while-off");
  assert.equal(project(), undefined);
  assert.deepEqual(landings(), []);

  turn(true);
  const tip = mainHead();
  await land("again");
  assert.equal(project()!.opted_in_commit, tip);
  assert.deepEqual(landings(), [["t/again", mainHead(), false]]);
});

const status = () =>
  rows("SELECT status_commit, last_pass_commit FROM full_check_projects")
    .map((row) => [row.status_commit, row.last_pass_commit])[0];
const periods = () =>
  rows("SELECT from_commit, since_commit, closed_at IS NULL AS open FROM full_check_periods ORDER BY rowid")
    .map((row) => [row.from_commit, row.since_commit, Boolean(row.open)]);
const newestRun = () => rows("SELECT state, source FROM full_check_runs ORDER BY rowid DESC LIMIT 1")[0];

/** A manual full run of `rev`, whose full check does `script`. */
function fullRun(rev: string, script = "true") {
  writeFileSync(fullScript, `${script}\n`);
  try {
    return churn(["full-check", rev]);
  } finally {
    rmSync(fullScript);
  }
}

test("manual results follow the order of commits and keep the count", limit, async () => {
  const counted = landings();
  const older = mainHead();
  const newer = commitOnMain("newer");

  assert.equal(fullRun(older).status, 0);
  assert.deepEqual(status(), [older, older]);

  assert.equal(fullRun(newer, "exit 1").status, 1);
  assert.deepEqual(newestRun(), { state: "failed", source: "manual" });
  assert.deepEqual(status(), [newer, older]);
  assert.deepEqual(periods(), [[older, newer, true]]);

  // A late result of an older commit, and one of an order branch.
  assert.equal(fullRun(older).status, 0);
  await ready("branched");
  assert.equal(fullRun("churn/branched").status, 0);
  assert.deepEqual(status(), [newer, older]);
  assert.deepEqual(periods(), [[older, newer, true]]);

  // The later result of the same commit wins.
  assert.equal(fullRun(newer).status, 0);
  assert.deepEqual(status(), [newer, newer]);
  assert.deepEqual(periods(), [[older, newer, false]]);
  assert.deepEqual(landings(), counted);
});

test("a run without a verdict opens no failing period", limit, () => {
  const before = [status(), periods()];
  commitOnMain("unjudged");
  for (const script of ["kill -9 $$", "exit 127", "echo x > stray"]) {
    fullRun("main", script);
    assert.deepEqual(newestRun(), { state: "interrupted", source: "manual" }, script);
  }
  assert.deepEqual([status(), periods()], before);
});

test("a second run is refused while one lives", limit, async () => {
  writeFileSync(held, "");
  writeFileSync(fullScript, `echo > ${held}-begun; while test -e ${held}; do sleep 0.1; done\n`);
  const child = spawn(process.execPath, [cli, "full-check", "main"], { cwd: repo, stdio: "ignore" });
  const closed = once(child, "close");
  try {
    await until(() => existsSync(`${held}-begun`), "the held run");
    const second = churn(["full-check", "main"]);
    assert.equal(second.status, 1, second.stdout);
    assert.match(second.stderr, new RegExp(`a full run of .* is under way, of ${mainHead()} since `));
  } finally {
    rmSync(held);
    await closed;
    rmSync(fullScript);
  }
  assert.deepEqual(newestRun(), { state: "passed", source: "manual" });
});
