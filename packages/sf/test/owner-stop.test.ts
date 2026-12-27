// How an owner's stop of an attempt is stored.
import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import {
  addTask, claimAttempt, claimTask, createOrder, type Db, findPass, finishAttempt, isStopped, latestReview,
  markStopped, migrations, openDb, orderById, orderHistory, pendingStops, recordPass, recordProof, recordResult,
  setAttemptGroup, setHeadCommit, setNotStarted, setPreTurn, settleLost, settleNotStarted, settleStopped, settleUnbegun,
  type StopCause, unfinishedAttempts, unstartedAttempt,
} from "../src/db.ts";
import { repo, root } from "./env.ts";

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
    assert.equal(recordResult(db, id, { result: "reported", changedLines: 9, endedAt: new Date().toISOString() }), false);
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
  recordProof(db, first, { ...proof, commit: "c", passed: false, exitCode: 1 });
  finishAttempt(db, first, false);
  const stopped = started("second", 2);
  markStopped(db, stopped, "hold");
  settleStopped(db, stopped);
  started("third", 2);
  assert.deepEqual(unstartedAttempt(db, "third")?.failedChecks, [{ name: "unit", logPath: "/log" }]);
  db.close();
});

test("a file at schema version 21 keeps its attempts and proofs, and takes a stop", () => {
  const path = join(root, "twenty-one.sqlite");
  const old = new DatabaseSync(path);
  for (const migration of migrations.slice(0, 21)) old.exec(migration);
  old.exec(`CREATE TABLE schema_version (version INTEGER NOT NULL); INSERT INTO schema_version VALUES (21);
    INSERT INTO orders (order_id, factory, repo, slug, title, goal, state, branch, definition_hash, created_at, updated_at)
      VALUES ('t/o', 't', '/repo', 'o', 'o', 'g', 'open', 'sf/o', 'h', 'at', 'at');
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
  assert.deepEqual(rowsOf(db), [
    attempts!.map((row) => ({ ...row, stopped_by: null, group_pid: null, group_started: null })),
    proofs,
  ]);
  assert.deepEqual(rows(db, "PRAGMA foreign_key_check"), []);
  assert.throws(() => db.exec("INSERT INTO proofs VALUES ('t/o', 'x', 'c', 't/o#1', 'none', 'true', 0, 1, 0, '', '', 'at')"),
    /FOREIGN KEY/);
  const stop = (by: string | null) =>
    db.prepare("UPDATE attempts SET result = 'stopped', stopped_by = ? WHERE attempt_id = 'b'").run(by);
  assert.throws(() => stop("other"), /CHECK constraint failed/);
  assert.throws(() => stop(null), /CHECK constraint failed/);
  assert.throws(() => db.exec("UPDATE attempts SET stopped_by = 'hold' WHERE attempt_id = 'b'"), /CHECK constraint failed/);
  stop("hold");
  db.close();
});
