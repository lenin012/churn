// The outbox of outward events.
import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import {
  addTask, claimAttempt, claimTask, createOrder, type Db, failRun, finishAttempt, migrations, openDb, recordResult,
  setNotStarted, settleLost,
} from "../src/db.ts";
import { makeRepo, repo, root } from "./env.ts";
import { foremanFactory } from "./foreman-factory.ts";

makeRepo(foremanFactory());

const rows = (db: Db, sql: string) => db.prepare(sql).all().map((row) => ({ ...row }));
const events = (db: Db) =>
  rows(db, "SELECT name, data FROM outbox ORDER BY seq").map((row) => ({
    name: row.name as string,
    data: JSON.parse(row.data as string),
  }));
const ended = (db: Db, id: string) =>
  events(db).filter((event) => event.name === "attempt.ended" && event.data.id === id).map((event) => event.data.state);

const claim = (db: Db, slug: string, eventId?: string) => {
  const claimed = claimAttempt(db, {
    factory: "t", repo, slug, title: "a title", goal: "a goal", definitionHash: "h", role: "implementer", checks: [],
    eventId, minutes: 1, lastRunDir: 0, runDir: (id) => join(root, id),
  });
  assert.ok("attemptId" in claimed);
  return claimed.attemptId;
};

const report = (db: Db, id: string) =>
  recordResult(db, id, { result: "reported", changedLines: 0, endedAt: new Date().toISOString() });

test("an existing database keeps its rows and gets an empty outbox", () => {
  const path = join(root, "eleven.sqlite");
  const old = new DatabaseSync(path);
  for (const migration of migrations.slice(0, 11)) old.exec(migration);
  old.exec(`CREATE TABLE schema_version (version INTEGER NOT NULL); INSERT INTO schema_version VALUES (11);
    INSERT INTO orders (order_id, factory, repo, slug, title, goal, state, branch, definition_hash, created_at, updated_at)
      VALUES ('t/o', 't', '/repo', 'o', 'o', 'g', 'open', 'sf/o', 'h', 'at', 'at');
    INSERT INTO tasks (task_id, order_id, n, role, brief, state, checks, created_at, updated_at)
      VALUES ('t/o#1', 't/o', 1, 'implementer', 'b', 'passed', '[]', 'at', 'at');
    INSERT INTO attempts (attempt_id, order_id, task_id, starter_pid, run_dir, result, minutes, started_at)
      VALUES ('o/implementer/1', 't/o', 't/o#1', 1, '/run', 'reported', 5, 'at');
    INSERT INTO requests (request_id, repo, text, state, runner_pid, created_at, updated_at)
      VALUES ('r', '/repo', 'x', 'asked', 1, 'at', 'at');`);
  const rowsOf = (from: Db) => ["orders", "tasks", "attempts", "requests"].map((table) => rows(from, `SELECT * FROM ${table}`));
  const before = rowsOf(old);
  old.close();

  const db = openDb(path);
  assert.deepEqual(rowsOf(db), before);
  assert.deepEqual(events(db), []);
  db.close();
});

test("the seq of a deleted event is not given out again", () => {
  const db = openDb(join(root, "seq.sqlite"));
  claim(db, "first");
  claim(db, "second");
  const newest = () => Number(db.prepare("SELECT MAX(seq) AS seq FROM outbox").get()!.seq);
  const deleted = newest();
  db.prepare("DELETE FROM outbox WHERE seq = ?").run(deleted);
  claim(db, "third");
  assert.ok(newest() > deleted);
  db.close();
});

test("a claimed attempt has started, however it was claimed", () => {
  const db = openDb(join(root, "started.sqlite"));
  const first = claim(db, "direct");
  const { orderId, eventId } = createOrder(db, {
    factory: "t", repo, slug: "tasked", title: "a title", goal: "a goal", direct: true, definitionHash: "h",
  });
  addTask(db, orderId, { role: "implementer", brief: "a brief", checks: [] });
  const second = claimTask(db, {
    orderId, n: 1, eventId, starterPid: process.pid, attempts: 2, workers: 100,
    minutes: { implementer: 1 }, lastRunDir: () => 0, runDir: (id) => join(root, id),
  });
  assert.ok("attemptId" in second);

  assert.deepEqual(events(db), [
    { name: "attempt.started", data: { repo, id: first, state: "running", orderId: "t/direct" } },
    { name: "attempt.started", data: { repo, id: second.attemptId, state: "running", orderId } },
  ]);
  db.close();
});

test("an attempt ends once, whichever path ends it and however often", () => {
  const db = openDb(join(root, "ended.sqlite"));

  const finished = claim(db, "finished");
  report(db, finished);
  assert.deepEqual(ended(db, finished), []);
  finishAttempt(db, finished, false);
  finishAttempt(db, finished, false);
  assert.deepEqual(ended(db, finished), ["reported"]);

  const lost = claim(db, "lost");
  assert.equal(settleLost(db, lost), true);
  assert.equal(settleLost(db, lost), false);
  assert.deepEqual(ended(db, lost), ["lost"]);

  const notStarted = claim(db, "not-started");
  setNotStarted(db, notStarted, "no");
  setNotStarted(db, notStarted, "no");
  assert.deepEqual(ended(db, notStarted), ["not_started"]);

  const failed = claim(db, "failed", "event");
  failRun(db, "t/failed", "event", "no");
  failRun(db, "t/failed", "event", "no");
  assert.deepEqual(ended(db, failed), ["not_started"]);

  const late = claim(db, "late");
  setNotStarted(db, late, "no");
  report(db, late);
  finishAttempt(db, late, false);
  assert.deepEqual(ended(db, late), ["not_started"]);
  db.close();
});
