// Which landings count toward a full run (ADR 0085).
import {
  cli, finished, git, PROJECT_STATE_DIR, repo, root, churn, started, TEST_LIMIT_MS, until,
} from "../env.ts";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { addPendingLanding, alive, createOrder, createRequest, openDb, setLandingLanded } from "../../src/db.ts";
import { settleLandings } from "../../src/periodic-full-checks.ts";
import { commitOnMain, mainHead, orderOf, rows, withDb } from "../feature-landing-env.ts";
import { integrationLane, integrationWorker } from "../integration-lane.ts";

const limit = { timeout: TEST_LIMIT_MS };
const failing = join(root, "fail-checks");
const factoryFile = ".factory/factory.yaml";

// What the check of level `full` does: nothing, or the shell line in this file.
const fullScript = join(root, "full-script");
const held = join(root, "held-run");

// What every run of the full check appends its commit to.
const ledger = join(root, "full-ledger");

const factory = (enabled: boolean, every?: number) => `schemaVersion: "0.2.0"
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
  layeredChecks: { enabled: ${enabled}${every ? `, fullEveryMerges: ${every}` : ""} }
  checks:
    typecheck: { run: "test ! -e ${failing}", level: station }
    integration: { run: 'echo "integration $(git rev-parse HEAD)" >> ${ledger}; test ! -e ${fullScript} || . ${fullScript}', level: full }
  lanes:
${integrationLane().replace("      blueprint:\n", () => `      checks:
        links: { run: 'echo "links $(git rev-parse HEAD)" >> ${ledger}', level: merge }
      blueprint:
`).replace("[typecheck, integration]", "[typecheck, integration, links]")}blueprint:
  worker: foreman
  start:
    to: work
  stages:
    work:
      worker: implementer
      prompt: Do the work.
      x-churn: { checks: [typecheck, integration] }
      to: end
`;

// The import of the feature landing tests has made the repository, with the other workers.
for (const [name, text] of Object.entries({ [factoryFile]: factory(false), ...integrationWorker })) {
  mkdirSync(dirname(join(repo, name)), { recursive: true });
  writeFileSync(join(repo, name), text);
}
git(repo, "add", ".factory");
git(repo, "commit", "-q", "-m", "layered checks");

/** An owner's commit, which is no landing of Churn. */
function turn(enabled: boolean, every?: number) {
  writeFileSync(join(repo, factoryFile), factory(enabled, every));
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
  await attempt(lane ? "integration" : "implementer", slug, `${script}say Did it.\\nCOMMIT: test: add ${slug}-file\\nOUTCOME: done`);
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
  await attempt("integration", "slice", "write slice-file yes\nsay Did it.\\nCOMMIT: test: add slice-file\\nOUTCOME: done");
  await attempt("reviewer", "slice", "stub reviewer:\nsay OUTCOME: approve");
  await merge("slice");

  assert.equal(orderOf("slice").state, "merged", orderOf("slice").reason);
  assert.equal(mainHead(), main);
  assert.deepEqual(landings(), before);
});

test("a pending landing is kept if the target holds its commit, and dropped if not", limit, async () => {
  const before = landings();
  git(repo, "switch", "-q", "-c", "aside");
  commitOnMain("aside-file");
  const unlanded = git(repo, "rev-parse", "aside");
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

test("a result for a commit before the opt-in tip changes no status", limit, () => {
  const before = git(repo, "rev-parse", `${project()!.opted_in_commit}~1`);
  assert.equal(fullRun(before, "exit 1").status, 1);
  assert.deepEqual(newestRun(), { state: "failed", source: "manual" });
  assert.deepEqual(status(), [null, null]);
  assert.deepEqual(periods(), []);
});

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
  // The second kills a child of the check's shell, which then exits with 137.
  for (const script of [
    "kill -9 $$", "sh -c 'kill -9 $$'; exit $?", "exit 127", "echo x > stray", "echo x > stray; exit 1",
  ]) {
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

const runs = () =>
  rows("SELECT state, restarted, commit_sha FROM full_check_runs WHERE source = 'periodic' ORDER BY rowid")
    .map((row) => [row.state, Number(row.restarted), row.commit_sha]);
const runner = () => Number(rows("SELECT pid FROM full_check_runs WHERE state = 'running'")[0]!.pid);
/** How often the full check of `commit` has started. */
const begun = (commit: string, name = "integration") =>
  readFileSync(ledger, "utf8").split("\n").filter((line) => line === `${name} ${commit}`).length;
const ran = (count: number) =>
  until(() => runs().length === count && runs().every(([state]) => state !== "running"), `${count} periodic runs`);

/** Holds every run of the full check, while `run` runs. */
async function holdingRuns(run: (release: () => void) => Promise<void>) {
  const release = () => rmSync(held, { force: true });
  writeFileSync(held, "");
  writeFileSync(fullScript, `while test -e ${held}; do sleep 0.1; done\n`);
  try {
    await run(release);
  } finally {
    release();
    await until(() => !rows("SELECT * FROM full_check_runs WHERE state = 'running'").length, "the runs to end");
    rmSync(fullScript);
  }
}

test("every second landing starts one run of every check on the tip", limit, async () => {
  turn(false);
  await land("off-one");
  await land("off-two");
  turn(true, 2);
  await land("first");
  await land("no-op", { script: "" });
  assert.deepEqual(runs(), []);

  await holdingRuns(async (release) => {
    await land("second");
    const tip = mainHead();
    await until(() => begun(tip) === 1, "the run");
    assert.deepEqual(runs(), [["running", 0, tip]]);

    // These land while the run is held, and count toward the next one.
    await land("third");
    await land("fourth");
    assert.equal(runs().length, 1);
    release();
    await ran(2);
    assert.deepEqual(runs(), [["passed", 0, tip], ["passed", 0, mainHead()]]);
    // The checks of the lanes run too, after the held one.
    assert.equal(begun(tip, "links"), 1);
  });
});

test("a dead run is started again once, and after a second death ends", limit, async () => {
  const before = runs();
  await holdingRuns(async () => {
    await land("fifth");
    await land("sixth");
    const tip = mainHead();
    const kill = async (starts: number) => {
      await until(() => begun(tip) === starts, `start ${starts} of the run`);
      const pid = runner();
      process.kill(pid, "SIGKILL");
      await until(() => !alive(pid), "the runner to end");
      for (let i = 0; i < 2; i++) assert.equal(churn(["reconcile"]).status, 0);
    };
    await kill(1);
    await until(() => begun(tip) === 2, "the restart");
    assert.deepEqual(runs(), [...before, ["running", 1, tip]]);

    await kill(2);
    assert.deepEqual(runs(), [...before, ["interrupted", 1, tip]]);
    assert.equal(begun(tip), 2);
  });
});

test("a reconcile starts the run that a killed merge never scheduled", limit, async () => {
  const before = runs();
  const tip = mainHead();
  withDb((db) => {
    for (const orderId of ["t/killed-one", "t/killed-two"]) {
      addPendingLanding(db, { repo, orderId, commit: tip, tip, every: 2 });
      setLandingLanded(db, orderId, tip);
    }
  });
  assert.equal(churn(["reconcile"]).status, 0);
  await ran(before.length + 1);
  assert.deepEqual(runs(), [...before, ["passed", 0, tip]]);
});
