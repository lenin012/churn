// How an owner's stop of an attempt is stored, and how what runs for it is ended.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import type { HcDriver, HcRunRequest, HcTerminal } from "@churn/contracts";
import {
  addTask, claimAttempt, claimTask, createOrder, type Db, findPass, finishAttempt, isStopped, latestReview,
  markStopped, migrations, openDb, orderById, orderHistory, pendingStops, recordPass, recordProof, recordResult,
  setAttemptGroup, setHeadCommit, setNotStarted, setPreTurn, settleLost, settleNotStarted, settleStopped, settleUnbegun,
  type StopCause, unfinishedAttempts, unstartedAttempt,
} from "../../src/db.ts";
import { finishStop, reconcile } from "../../src/reconcile.ts";
import { type Factory, launchAttempt, loadFactory } from "../../src/start.ts";
import { pathsForNew } from "../../src/state.ts";
import { agentRunning, finished, hc, json, makeRepo, processes, repo, root, churn, TEST_LIMIT_MS, until } from "../env.ts";
import { foremanFactory } from "../foreman-factory.ts";
import { exited } from "../wait-state.ts";

// A check that says which process group it is, and then waits until a test lets it end.
const checkGroup = join(root, "check-group");
const files = foremanFactory();
files[".factory/factory.yaml"] = files[".factory/factory.yaml"]!.replace(
  "  checks:\n",
  // A function, because "$$" in a replacement string stands for one "$".
  () =>
    `  checks:\n    waits: { required: false, run: "echo $$ > ${checkGroup}; while test ! -e ${root}/release; do sleep 0.1; done" }\n`,
);
makeRepo(files);
const factory = await loadFactory(repo);
const paths = pathsForNew(repo, "t");
const options = { timeout: TEST_LIMIT_MS };

const rows = (db: Db, sql: string) => db.prepare(sql).all().map((row) => ({ ...row }));
const attempt = (db: Db, id: string) => ({ ...db.prepare("SELECT * FROM attempts WHERE attempt_id = ?").get(id)! });

/** An order with one task, and a way to start an attempt of it. */
function setup(name: string) {
  const db = openDb(join(root, `${name}.sqlite`));
  const { orderId } = createOrder(db, {
    factory: "t", repo, slug: name, title: "a title", goal: "a goal", direct: true, definitionHash: "h",
  });
  addTask(db, orderId, { role: "implementer", brief: "a brief", checks: ["unit"] });
  const start = (eventId: string, attempts = 1) =>
    claimTask(db, {
      orderId, n: 1, eventId, starterPid: process.pid, attempts, workers: 9,
      minutes: { implementer: 1 }, lastRunDir: () => 0, runDir: (id) => join(root, id),
    });
  const started = (eventId: string, attempts?: number) => {
    const claimed = start(eventId, attempts);
    assert.ok("attemptId" in claimed, JSON.stringify(claimed));
    return claimed.attemptId;
  };
  const manual = () =>
    claimAttempt(db, {
      factory: "t", repo, slug: name, title: "a title", goal: "a goal", definitionHash: "h", role: "implementer",
      checks: [], minutes: 1, lastRunDir: 0, runDir: (id) => join(root, id),
    });
  const taskState = () => db.prepare("SELECT state FROM tasks WHERE order_id = ?").get(orderId)!.state;
  return { db, orderId, start, started, manual, taskState };
}

const proof = {
  name: "unit", command: "true", exitCode: 0, passed: true, timedOut: false, logPath: "/log", outputSha256: "s",
};

for (const by of ["hold", "cancel"] satisfies StopCause[]) {
  test(`a ${by} stop waits to be settled, and then frees the task without using an attempt`, () => {
    const { db, orderId, start, started, manual, taskState } = setup(`stop-${by}`);
    const id = started("first");
    setAttemptGroup(db, id, process.pid);
    const before = attempt(db, id);

    assert.equal(markStopped(db, id, by), true);
    assert.equal(markStopped(db, id, by === "hold" ? "cancel" : "hold"), false);
    assert.equal(isStopped(db, id), true);
    assert.deepEqual(attempt(db, id), { ...before, result: "stopped", stopped_by: by });
    assert.equal(taskState(), "running");
    assert.deepEqual(pendingStops(db), [
      { attemptId: id, terminal: null, starterPid: process.pid, group: process.pid, groupStarted: before.group_started },
    ]);
    assert.ok(before.group_started);
    assert.deepEqual(unfinishedAttempts(db), []);
    assert.ok("refused" in start("early"));
    assert.throws(manual, /still being stopped/);

    assert.equal(settleStopped(db, id), true);
    const settled = attempt(db, id);
    assert.ok(settled.ended_at);
    assert.equal(settleStopped(db, id), false);
    assert.deepEqual(attempt(db, id), settled);
    assert.deepEqual(pendingStops(db), []);
    assert.equal(taskState(), "waiting");
    assert.deepEqual(
      rows(db, "SELECT data ->> 'state' AS state FROM outbox WHERE name = 'attempt.ended'"),
      [{ state: "stopped" }],
    );
    assert.deepEqual(rows(db, "SELECT * FROM events WHERE kind = 'attempt_ended'"), []);
    const [task] = orderHistory(db, orderId).tasks;
    assert.equal(task!.used, 0);
    assert.equal(task!.attempts.length, 1);

    assert.match(started("second"), /\/2$/);
    db.close();
  });
}

test("late writes of a stopped attempt change nothing", () => {
  const { db, orderId, started, taskState } = setup("late");
  const id = started("first");
  setHeadCommit(db, id, "before");
  recordResult(db, id, {
    result: "reported", outcome: "approve", summary: "Fine.", changedLines: 1, endedAt: new Date().toISOString(),
  });
  const reported = attempt(db, id);
  // It reported, and its proofs still run.
  assert.equal(markStopped(db, id, "hold"), true);
  const stopped = { ...reported, result: "stopped", stopped_by: "hold", ended_at: null };
  assert.deepEqual(attempt(db, id), stopped);
  const order = orderById(db, orderId);

  const late = () => {
    const usage = {
      tokens: { input: 1, cacheRead: 2, cacheCreation: 3, output: 4 }, refusedCalls: 5,
      model: "m", modelCalls: 6, cacheLifetimes: { fiveMinutes: 1, oneHour: 2 },
    };
    assert.equal(recordResult(db, id, { result: "reported", changedLines: 9, endedAt: new Date().toISOString(), usage }), false);
    finishAttempt(db, id, true, undefined, "change");
    setHeadCommit(db, id, "after");
    setPreTurn(db, id, "late");
    assert.equal(setNotStarted(db, id, "late"), false);
    assert.equal(settleNotStarted(db, id, "late"), undefined);
    assert.equal(settleUnbegun(db, id), undefined);
    assert.equal(settleLost(db, id), false);
    recordProof(db, id, { ...proof, commit: "before" });
    recordPass(db, id, "tree", { ...proof, ranAt: new Date().toISOString() });
  };
  const unchanged = (row: object) => {
    assert.deepEqual(attempt(db, id), row);
    assert.deepEqual(orderById(db, orderId), order);
    assert.deepEqual(rows(db, "SELECT * FROM proofs"), []);
    assert.equal(findPass(db, id, "unit", "tree", "true"), undefined);
    assert.equal(latestReview(db, orderId), undefined);
  };
  late();
  unchanged(stopped);
  assert.equal(taskState(), "running");

  settleStopped(db, id);
  const settled = attempt(db, id);
  const settledOrder = orderById(db, orderId);
  late();
  assert.deepEqual(orderById(db, orderId), settledOrder);
  unchanged(settled);
  assert.equal(taskState(), "waiting");
  db.close();
});

test("an attempt that ended cannot be stopped", () => {
  const { db, started } = setup("ended");
  const finished = started("first", 2);
  finishAttempt(db, finished, false);
  assert.equal(markStopped(db, finished, "cancel"), false);
  assert.equal(isStopped(db, finished), false);

  const unstarted = started("second", 2);
  assert.equal(setNotStarted(db, unstarted, "no"), true);
  assert.equal(markStopped(db, unstarted, "cancel"), false);
  db.close();
});

test("a retry gets the failed checks of the attempt before a stopped one", () => {
  const { db, started } = setup("previous");
  const first = started("first", 2);
  recordResult(db, first, { result: "reported", outcome: "done", changedLines: 1, endedAt: new Date().toISOString() });
  recordProof(db, first, { ...proof, commit: "c", passed: false, exitCode: 1 });
  finishAttempt(db, first, false);
  const stopped = started("second", 2);
  markStopped(db, stopped, "hold");
  settleStopped(db, stopped);
  started("third", 2);
  assert.deepEqual(unstartedAttempt(db, "third")?.failedChecks, [{ name: "unit", logPath: "/log" }]);
  db.close();
});

/** A claimed attempt of a new order, and a way to launch its worker, which stays at work unless `script` ends it. */
function claimed(slug: string, { script = "sleep 600", checks = [] as string[] } = {}) {
  const db = openDb(paths.db);
  mkdirSync(paths.attempts(slug), { recursive: true, mode: 0o700 });
  const claim = claimAttempt(db, {
    factory: "t", repo, slug, title: slug, goal: "a goal", definitionHash: factory.hash, role: "implementer",
    checks, minutes: 5, lastRunDir: 0, runDir: paths.attempt,
  });
  assert.ok("attemptId" in claim);
  const { attemptId: id, runDir, startedAt } = claim;
  const launch = (driver: HcDriver = hc, used: Factory = factory) =>
    launchAttempt({ db, hc: driver, paths, factory: used }, {
      id, order: slug, role: "implementer", repo, title: slug, brief: `Do it.\n\nstub:\n${script}\n`, checks,
      runDir, startedAt,
    });
  const state = () => ({
    ...db
      .prepare(
        `SELECT tasks.state AS task, orders.state AS "order" FROM tasks JOIN orders USING (order_id)
         WHERE order_id = ?`,
      )
      .get(`t/${slug}`)!,
  });
  const pending = () => pendingStops(db).some((stop) => stop.attemptId === id);
  return { db, id, runDir, launch, state, pending };
}

const live = async (id: string) => (await hc.list({ "churn.attempt": id })).filter((t) => t.state !== "finished");

test("a stop ends the worker and its group before the task is free, and no other project's terminal", options, async () => {
  const { db, id, runDir, launch, state } = claimed("working");
  assert.ok(await launch());
  await until(agentRunning(runDir), "the agent");
  const other = await hc.run({
    name: "other-project", cwd: repo, command: { argv: ["sleep", "600"] }, env: {},
    labels: { "churn.state": join(root, "elsewhere"), "churn.attempt": id },
  });
  const child = spawn("sleep", ["600"], { detached: true, stdio: "ignore" });
  setAttemptGroup(db, id, child.pid!);
  const worker = processes(runDir).map(Number);

  markStopped(db, id, "hold");
  assert.equal(await finishStop(db, hc, paths, id), true);
  assert.ok(child.signalCode === "SIGKILL");
  assert.deepEqual((await live(id)).map((t) => t.address), [other.address]);
  await exited(worker);
  assert.deepEqual(state(), { task: "waiting", order: "open" });
  await hc.kill(other.address);
  db.close();
});

/** Whether nothing of the process group runs. */
function groupGone(group: number) {
  try {
    process.kill(-group, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}

test("a wrapper that comes after a stop runs no agent and changes nothing", options, async () => {
  const { db, id, runDir, launch } = claimed("late-wrapper", { script: "say Late.\\nOUTCOME: done" });
  // No terminal is made, so no wrapper runs until the test runs one.
  assert.ok(await launch({ ...hc, run: async () => ({ address: "none" }) as HcTerminal }));
  markStopped(db, id, "hold");
  assert.equal(await finishStop(db, hc, paths, id), true);
  const state = () =>
    ["attempts", "tasks", "orders", "proofs", "events", "outbox"].map((table) => rows(db, `SELECT * FROM ${table}`));
  const settled = state();

  const late = churn(["attempt", runDir]);
  assert.equal(late.status, 1, late.stderr);
  assert.equal(existsSync(json(runDir, "attempt.json").transcriptPath), false);
  assert.equal(existsSync(join(runDir, "attempt-result.json")), false);
  assert.deepEqual(state(), settled);
  db.close();
});

test("a stop ends the agent of a killed wrapper before the task is free", options, async () => {
  const { db, id, runDir, launch, state } = claimed("orphan");
  const terminal = await launch();
  assert.ok(terminal);
  await until(agentRunning(runDir), "the agent");
  const group = await until(() => attempt(db, id).group_pid as number | null, "the agent's group");
  const [wrapper] = spawnSync("pgrep", ["-f", `main.ts attempt ${runDir}`], { encoding: "utf8" }).stdout.split("\n");
  assert.ok(wrapper);
  process.kill(Number(wrapper), "SIGKILL");
  await finished(terminal);
  assert.equal(groupGone(group), false);

  markStopped(db, id, "hold");
  assert.equal(state().task, "running");
  assert.equal(await finishStop(db, hc, paths, id), true);
  assert.equal(groupGone(group), true);
  assert.equal(state().task, "waiting");
  db.close();
});

test("a stop after the report ends the check, and gives no proof and no event", options, async () => {
  const script = "write a.txt x\nsay Done.\\nCOMMIT: test: add a.txt\\nOUTCOME: done";
  const { db, id, runDir, launch, state } = claimed("proving", { script, checks: ["waits"] });
  assert.ok(await launch());
  const group = await until(
    () => existsSync(checkGroup) && Number(readFileSync(checkGroup, "utf8")),
    "the check",
  );
  assert.equal(attempt(db, id).result, "reported");
  assert.equal(attempt(db, id).group_pid, group);
  const worker = processes(runDir).map(Number);

  markStopped(db, id, "cancel");
  assert.equal(await finishStop(db, hc, paths, id), true);
  assert.equal(groupGone(group), true);
  await exited(worker);
  assert.equal(attempt(db, id).result, "stopped");
  assert.equal(state().task, "waiting");
  assert.deepEqual(rows(db, `SELECT * FROM proofs WHERE attempt_id = '${id}'`), []);
  assert.deepEqual(rows(db, `SELECT * FROM events WHERE event_id = 'ended:${id}'`), []);
  db.close();
});

test("a stop just before hc.run makes no terminal", options, async () => {
  const { db, id, launch, state, pending } = claimed("before-run");
  let runs = 0;
  const driver = { ...hc, run: (request: HcRunRequest) => (runs++, hc.run(request)) };
  const stopping = {
    ...factory,
    assertAccount: (dir: string) => {
      markStopped(db, id, "hold");
      factory.assertAccount(dir);
    },
  };
  assert.equal(await launch(driver, stopping), null);
  assert.equal(runs, 0);
  assert.equal(pending(), false);
  assert.deepEqual(state(), { task: "waiting", order: "open" });
  db.close();
});

test("a stop during hc.run leaves no terminal", options, async () => {
  const { db, id, launch, state, pending } = claimed("during-run");
  const driver = {
    ...hc,
    run: (request: HcRunRequest) => {
      markStopped(db, id, "cancel");
      return hc.run(request);
    },
  };
  assert.equal(await launch(driver), null);
  assert.deepEqual(await live(id), []);
  assert.equal(pending(), false);
  assert.deepEqual(state(), { task: "waiting", order: "open" });
  db.close();
});

test("a launch that fails after a stop is not thrown", options, async () => {
  const { db, id, launch, state } = claimed("failed-run");
  const driver = {
    ...hc,
    run: async () => {
      markStopped(db, id, "hold");
      throw new Error("no terminal");
    },
  };
  assert.equal(await launch(driver), null);
  assert.deepEqual(state(), { task: "waiting", order: "open" });
  db.close();
});

test("a live starter with no terminal keeps the task running", options, async () => {
  const { db, id, state, pending } = claimed("starting");
  markStopped(db, id, "hold");
  assert.equal(await finishStop(db, hc, paths, id), false);
  assert.equal(pending(), true);
  assert.equal(state().task, "running");
  assert.equal(await finishStop(db, hc, paths, id, { gaveUp: true }), true);
  assert.equal(state().task, "waiting");
  db.close();
});

test("a stop whose kill fails stays pending, and a later reconcile settles it once", options, async () => {
  const { db, id, launch, state, pending } = claimed("kill-fails");
  assert.ok(await launch());
  markStopped(db, id, "hold");
  const driver = {
    ...hc,
    kill: async () => {
      throw new Error("no kill");
    },
  };
  assert.equal(await finishStop(db, driver, paths, id), false);
  assert.equal(pending(), true);
  assert.equal(state().task, "running");

  await reconcile(db, hc, paths);
  await reconcile(db, hc, paths);
  assert.equal(pending(), false);
  assert.deepEqual(await live(id), []);
  assert.equal(state().task, "waiting");
  assert.deepEqual(
    rows(db, `SELECT data ->> 'state' AS state FROM outbox WHERE name = 'attempt.ended' AND data ->> 'id' = '${id}'`),
    [{ state: "stopped" }],
  );
  db.close();
});

/** The rows with only the columns of `like`, so a column that a later migration adds changes nothing. */
const pick = (from: Record<string, unknown>[], like: object) =>
  from.map((row) => Object.fromEntries(Object.keys(like).map((column) => [column, row[column]])));

test("a file at schema version 21 keeps its attempts and proofs, and takes a stop", () => {
  const path = join(root, "twenty-one.sqlite");
  const old = new DatabaseSync(path);
  for (const migration of migrations.slice(0, 21)) old.exec(migration);
  old.exec(`CREATE TABLE schema_version (version INTEGER NOT NULL); INSERT INTO schema_version VALUES (21);
    INSERT INTO orders (order_id, factory, repo, slug, title, goal, state, branch, definition_hash, created_at, updated_at)
      VALUES ('t/o', 't', '/repo', 'o', 'o', 'g', 'open', 'churn/o', 'h', 'at', 'at');
    INSERT INTO tasks (task_id, order_id, n, role, brief, state, checks, created_at, updated_at)
      VALUES ('t/o#1', 't/o', 1, 'implementer', 'b', 'running', '[]', 'at', 'at');
    INSERT INTO attempts (rowid, attempt_id, order_id, task_id, event_id, starter_pid, terminal, run_dir, base_commit,
        head_commit, result, outcome, summary, changed_lines, minutes, started_at, ended_at, note, reviewed_change)
      VALUES (7, 'b', 't/o', 't/o#1', NULL, 1, NULL, '/b', NULL, NULL, 'running', NULL, NULL, NULL, 5, 'at', NULL, NULL, NULL),
        (3, 'a', 't/o', 't/o#1', 'e', 2, 'term', '/a', 'base', 'head', 'reported', 'approve', 's', 4, 5, 'at', 'end', 'n', 'c');
    INSERT INTO proofs (rowid, order_id, name, commit_sha, task_id, attempt_id, command, exit_code, passed, timed_out,
        log_path, output_sha256, ran_at)
      VALUES (9, 't/o', 'unit', 'head', 't/o#1', 'a', 'true', 0, 1, 0, '/log', 's', 'at');`);
  const rowsOf = (from: Db) => ["attempts", "proofs"].map((table) => rows(from, `SELECT rowid, * FROM ${table} ORDER BY rowid`));
  const [attempts, proofs] = rowsOf(old);
  old.close();

  const db = openDb(path);
  const [migratedAttempts, migratedProofs] = rowsOf(db);
  const addedToAttempts = { stopped_by: null, group_pid: null, group_started: null, queued_at: null, allowance: null, direct: null, session_id: null, resumed: null, input_tokens: null, cache_read_tokens: null, cache_creation_tokens: null, output_tokens: null, refused_calls: null, home_commit: null, launched_at: null, end_reason: null, model: null, model_calls: null, cache_creation_5m_tokens: null, cache_creation_1h_tokens: null, tokens_lower_bound: null, model_parts: null, harness: null, model_source: null };
  const addedToProofs = { home_commit: null };
  assert.deepEqual(pick(migratedAttempts!, attempts![0]!), attempts);
  assert.deepEqual(pick(migratedAttempts!, addedToAttempts), attempts!.map(() => addedToAttempts));
  assert.deepEqual(pick(migratedProofs!, proofs![0]!), proofs);
  assert.deepEqual(pick(migratedProofs!, addedToProofs), proofs!.map(() => addedToProofs));
  assert.deepEqual(rows(db, "PRAGMA foreign_key_check"), []);
  assert.throws(() => db.exec(`INSERT INTO proofs (order_id, name, commit_sha, task_id, attempt_id, command, exit_code, passed,
    timed_out, log_path, output_sha256, ran_at) VALUES ('t/o', 'x', 'c', 't/o#1', 'none', 'true', 0, 1, 0, '', '', 'at')`),
    /FOREIGN KEY/);
  const stop = (by: string | null) =>
    db.prepare("UPDATE attempts SET result = 'stopped', stopped_by = ? WHERE attempt_id = 'b'").run(by);
  assert.throws(() => stop("other"), /CHECK constraint failed/);
  assert.throws(() => stop(null), /CHECK constraint failed/);
  assert.throws(() => db.exec("UPDATE attempts SET stopped_by = 'hold' WHERE attempt_id = 'b'"), /CHECK constraint failed/);
  stop("hold");
  db.close();
});
