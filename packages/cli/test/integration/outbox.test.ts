// The outbox of outward events.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { statePaths } from "@churn/journal";
import {
  addInput, addTask, blockIfIdle, blockOrder, claimAttempt, claimTask, createOrder, createRequest, type Db, failRequest,
  failRun, finishAttempt, finishRequest, migrations, openDb, orderById, recordMergeFailure, recordResult, setMerged,
  setNotStarted, setPreTurn, settleEvent, settleLost, settleNotStarted, settleUnbegun, timingRecords,
} from "../../src/db.ts";
import { lostReading } from "../../src/rejection.ts";
import { git, makeRepo, PROJECT_STATE_DIR, repo, root, CHURN_STATE_DIR, churn } from "../env.ts";
import { foremanFactory } from "../foreman-factory.ts";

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

/** Says whether the result was recorded. */
const report = (db: Db, id: string) =>
  recordResult(db, id, { result: "reported", changedLines: 0, endedAt: new Date().toISOString() });

const order = (db: Db, slug: string, of = repo) =>
  createOrder(db, { factory: "t", repo: of, slug, title: "a title", goal: "a goal", direct: true, definitionHash: "h" });
/** The outward events of one order or request, without the attempts'. */
const eventsOf = (db: Db, id: string) => events(db).filter((event) => event.data.id === id);
const event = (name: string, id: string, state: string) => ({ name, data: { repo, id, state } });
const failure = { cause: "conflict" as const, files: ["a"] };

const outbox = (...args: string[]) => {
  const result = churn(["outbox", "--json", ...args]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^[^\n]*\n$/);
  return JSON.parse(result.stdout);
};

test("churn outbox prints the events after a cursor", () => {
  assert.deepEqual(outbox(), { events: [], cursor: 0 });
  assert.deepEqual(outbox("--after", "7"), { events: [], cursor: 7 });

  const db = openDb(statePaths(process.env).db);
  const { orderId } = order(db, "read");
  blockOrder(db, orderId, "a reason");
  const attemptId = claim(db, "read-attempt");
  const requestId = createRequest(db, { repo, text: "a request" });
  failRequest(db, requestId, "a reason");
  const [first, second, third] = rows(db, "SELECT seq, at FROM outbox ORDER BY seq");
  db.close();

  const all = [
    { ...first, name: "order.blocked", data: { repo, id: orderId, state: "blocked" } },
    { ...second, name: "attempt.started", data: { repo, id: attemptId, state: "running", orderId: "t/read-attempt" } },
    { ...third, name: "request.failed", data: { repo, id: requestId, state: "failed" } },
  ];
  const cursor = third!.seq as number;
  assert.deepEqual(outbox(), { events: all, cursor });
  assert.deepEqual(outbox("--after", String(first!.seq)), { events: all.slice(1), cursor });
  assert.deepEqual(outbox("--after", String(cursor)), { events: [], cursor });
});

test("churn outbox refuses an --after that is not a whole number", () => {
  for (const after of ["-1", "1.5", "x", "", "9007199254740993"]) {
    const result = churn(["outbox", "--json", `--after=${after}`]);
    assert.equal(result.status, 1, after);
    assert.equal(result.stderr.trim(), `--after must be a whole number, not "${after}"`);
  }
  assert.match(churn([]).stderr, /churn outbox --json \[--after <seq>\] \[--repo <path>\]/);
});

const using = <T>(path: string, run: (db: Db) => T): T => {
  const db = openDb(path);
  try {
    return run(db);
  } finally {
    db.close();
  }
};
const stored = (path: string) =>
  using(path, (db) => rows(db, "SELECT seq, name, at, data FROM outbox ORDER BY seq"))
    .map((row): Record<string, unknown> => ({ ...row, data: JSON.parse(row.data as string) }));
const shared = () => statePaths(process.env).db;
const project = () => statePaths(process.env, "t").db;
const reset = () => rmSync(CHURN_STATE_DIR!, { recursive: true, force: true });
const merged = (db: Db, slug: string, of = repo) => setMerged(db, order(db, slug, of).orderId, "commit");

test("churn outbox --repo creates no project state", () => {
  reset();
  assert.deepEqual(outbox("--repo", repo), { events: [], cursor: 0 });
  assert.deepEqual(outbox("--repo", repo, "--after", "7"), { events: [], cursor: 7 });
  assert.equal(existsSync(CHURN_STATE_DIR!), false);

  using(shared(), (db) => merged(db, "only-shared"));
  assert.deepEqual(outbox("--repo", repo), { events: [], cursor: 0 });
  assert.equal(existsSync(PROJECT_STATE_DIR), false);
});

test("churn outbox --repo reads only the repository's events in its project's database", () => {
  reset();
  using(shared(), (db) => merged(db, "shared"));
  using(statePaths(process.env, "u").db, (db) => merged(db, "another-project"));
  using(project(), (db) => {
    merged(db, "first");
    merged(db, "elsewhere", "/other");
    merged(db, "second");
  });

  const [first, , second] = stored(project());
  const cursor = second!.seq as number;
  const all = { events: [first, second], cursor };
  assert.deepEqual(outbox("--repo", repo), all);
  assert.deepEqual(outbox(), { events: stored(shared()), cursor: 1 });
  assert.deepEqual(outbox("--repo", repo, "--after", String(first!.seq)), { events: [second], cursor });
  assert.deepEqual(outbox("--repo", repo, "--after", String(cursor)), { events: [], cursor });

  const linked = join(root, "linked");
  git(repo, "worktree", "add", "-q", "-b", "linked", linked);
  assert.deepEqual(outbox("--repo", linked), all);

  using(project(), (db) => merged(db, "third"));
  const third = stored(project()).at(-1)!;
  assert.deepEqual(outbox("--repo", repo, "--after", String(cursor)), { events: [third], cursor: third.seq });
});

test("churn outbox --repo reads the moved events above a saved cursor", () => {
  reset();
  using(project(), (db) => merged(db, "before"));
  using(shared(), (db) => {
    merged(db, "moved");
    merged(db, "unrelated", "/other");
    failRequest(db, createRequest(db, { repo, text: "a request" }), "a reason");
  });
  const saved = outbox("--repo", repo).cursor as number;
  const [moved, unrelated, request] = stored(shared());

  const result = churn(["move-state"]);
  assert.equal(result.status, 0, result.stderr);

  const after = outbox("--repo", repo, "--after", String(saved));
  assert.deepEqual(after.events, [{ ...moved, seq: saved + 1 }, { ...request, seq: saved + 2 }]);
  assert.equal(after.cursor, saved + 2);
  assert.deepEqual(stored(shared()), [unrelated]);
});

test("an order is blocked once, whichever path blocks it", () => {
  const db = openDb(join(root, "blocked.sqlite"));

  const direct = order(db, "direct").orderId;
  assert.equal(blockOrder(db, direct, "first"), true);
  assert.equal(blockOrder(db, direct, "second"), false);
  assert.equal(orderById(db, direct).reason, "second");
  assert.deepEqual(eventsOf(db, direct), [event("order.blocked", direct, "blocked")]);

  const { orderId: idle, eventId } = order(db, "idle");
  settleEvent(db, eventId);
  assert.equal(blockIfIdle(db, idle, "idle"), true);
  assert.equal(blockIfIdle(db, idle, "idle"), false);
  assert.deepEqual(eventsOf(db, idle), [event("order.blocked", idle, "blocked")]);

  const failed = order(db, "failed-run").orderId;
  failRun(db, failed, "event", "no");
  failRun(db, failed, "event", "no");
  assert.deepEqual(eventsOf(db, failed), [event("order.blocked", failed, "blocked")]);

  const merged = order(db, "merged").orderId;
  setMerged(db, merged, "commit");
  assert.equal(blockOrder(db, merged, "no"), false);
  failRun(db, merged, "event", "no");
  assert.equal(orderById(db, merged).state, "merged");
  assert.deepEqual(eventsOf(db, merged), [event("order.merged", merged, "merged")]);
  db.close();
});

test("a blocked order is reopened by an input or a merge failure", () => {
  const db = openDb(join(root, "reopened.sqlite"));

  const input = order(db, "input").orderId;
  addInput(db, input, "more");
  assert.deepEqual(eventsOf(db, input), []);
  blockOrder(db, input, "stuck");
  addInput(db, input, "more");
  assert.deepEqual(eventsOf(db, input).slice(1), [event("order.reopened", input, "open")]);

  const merge = order(db, "merge").orderId;
  assert.equal(recordMergeFailure(db, merge, failure, 5), true);
  assert.deepEqual(eventsOf(db, merge), []);
  blockOrder(db, merge, "stuck");
  assert.equal(recordMergeFailure(db, merge, failure, 1), false);
  assert.equal(eventsOf(db, merge).length, 1);
  assert.equal(recordMergeFailure(db, merge, failure, 5), true);
  assert.deepEqual(eventsOf(db, merge).slice(1), [event("order.reopened", merge, "open")]);
  db.close();
});

test("an order is merged once", () => {
  const db = openDb(join(root, "merged.sqlite"));
  const { orderId } = order(db, "twice-merged");
  setMerged(db, orderId, "commit");
  setMerged(db, orderId, "commit");
  assert.deepEqual(eventsOf(db, orderId), [event("order.merged", orderId, "merged")]);
  db.close();
});

test("a state change whose event cannot be written does not happen", () => {
  const db = openDb(join(root, "atomic.sqlite"));
  const { orderId, eventId } = order(db, "atomic");
  addTask(db, orderId, { role: "implementer", brief: "a brief", checks: [] });
  // No worker is free, so the start is queued.
  claimTask(db, {
    orderId, n: 1, eventId, starterPid: process.pid, attempts: 2, workers: 0,
    minutes: { implementer: 1 }, lastRunDir: () => 0, runDir: (id) => join(root, id),
  });
  const queued = () => rows(db, "SELECT * FROM queued_starts");
  const before = queued();
  assert.equal(before.length, 1);
  const refuse = () => db.exec("CREATE TRIGGER refuse BEFORE INSERT ON outbox BEGIN SELECT RAISE(ABORT, 'no'); END");

  refuse();
  assert.throws(() => blockOrder(db, orderId, "stuck"), /no/);
  assert.equal(orderById(db, orderId).state, "open");
  assert.deepEqual(queued(), before);
  assert.throws(() => setMerged(db, orderId, "commit"), /no/);
  assert.equal(orderById(db, orderId).state, "open");

  db.exec("DROP TRIGGER refuse");
  blockOrder(db, orderId, "stuck");
  refuse();
  assert.throws(() => addInput(db, orderId, "more"), /no/);
  assert.equal(orderById(db, orderId).state, "blocked");
  db.exec("DROP TRIGGER refuse");
  db.close();
});

test("a running request that ends gives one event", () => {
  const db = openDb(join(root, "requests.sqlite"));
  const request = () => createRequest(db, { repo, text: "a request" });

  const asked = request();
  finishRequest(db, asked, { kind: "questions", questions: [] });
  finishRequest(db, asked, { kind: "questions", questions: [] });
  failRequest(db, asked, "late");
  assert.deepEqual(eventsOf(db, asked), [event("request.asked", asked, "asked")]);

  const drafted = request();
  finishRequest(db, drafted, { kind: "order", order: {} as never });
  assert.deepEqual(eventsOf(db, drafted), [event("request.drafted", drafted, "drafted")]);

  const failed = request();
  failRequest(db, failed, "handed on", process.pid + 1);
  assert.deepEqual(eventsOf(db, failed), []);
  failRequest(db, failed, "gone", process.pid);
  failRequest(db, failed, "again");
  finishRequest(db, failed, { kind: "questions", questions: [] });
  assert.deepEqual(eventsOf(db, failed), [event("request.failed", failed, "failed")]);
  db.close();
});

/** The rows with only the columns of `like`, so a column that a later migration adds changes nothing. */
const pick = (from: Record<string, unknown>[], like: object) =>
  from.map((row) => Object.fromEntries(Object.keys(like).map((column) => [column, row[column]])));

test("an existing database keeps its rows and gets an empty outbox", () => {
  const path = join(root, "eleven.sqlite");
  const old = new DatabaseSync(path);
  for (const migration of migrations.slice(0, 11)) old.exec(migration);
  old.exec(`CREATE TABLE schema_version (version INTEGER NOT NULL); INSERT INTO schema_version VALUES (11);
    INSERT INTO orders (order_id, factory, repo, slug, title, goal, state, branch, definition_hash, created_at, updated_at)
      VALUES ('t/o', 't', '/repo', 'o', 'o', 'g', 'open', 'churn/o', 'h', 'at', 'at');
    INSERT INTO tasks (task_id, order_id, n, role, brief, state, checks, created_at, updated_at)
      VALUES ('t/o#1', 't/o', 1, 'implementer', 'b', 'passed', '[]', 'at', 'at');
    INSERT INTO attempts (attempt_id, order_id, task_id, starter_pid, run_dir, result, minutes, started_at)
      VALUES ('o/implementer/1', 't/o', 't/o#1', 1, '/run', 'reported', 5, 'at');
    INSERT INTO requests (request_id, repo, text, state, runner_pid, created_at, updated_at)
      VALUES ('r', '/repo', 'x', 'asked', 1, 'at', 'at');`);
  const rowsOf = (from: Db) => ["orders", "tasks", "attempts", "requests"].map((table) => rows(from, `SELECT * FROM ${table}`));
  const before = rowsOf(old);
  old.close();
  const added = [
    { owner_action: null, lead_wait_cancelled: 0, home_commit: null, landed_home_commit: null, block_cause: null, lane: null },
    { retired_by: null, retired_at: null, retired_reason: null, stage: null },
    { reviewed_change: null, stopped_by: null, group_pid: null, group_started: null, queued_at: null, allowance: null, direct: null, session_id: null, resumed: null, input_tokens: null, cache_read_tokens: null, cache_creation_tokens: null, output_tokens: null, refused_calls: null, home_commit: null, launched_at: null, end_reason: null, model: null, model_calls: null, cache_creation_5m_tokens: null, cache_creation_1h_tokens: null, tokens_lower_bound: null, model_parts: null, harness: null, model_source: null },
    { origin: "owner", lane: null, runner_started: null, assume_defaults: 0, taken_defaults: "[]" },
  ];

  const db = openDb(path);
  rowsOf(db).forEach((after, n) => {
    assert.deepEqual(pick(after, before[n]![0]!), before[n]);
    assert.deepEqual(pick(after, added[n]!), before[n]!.map(() => added[n]));
  });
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

test("a lost wrapper's own result keeps its usage", () => {
  const db = openDb(join(root, "usage.sqlite"));
  const usage = (n: number) => ({
    tokens: { input: n, cacheRead: n, cacheCreation: n, output: n },
    refusedCalls: n,
    model: `model-${n}`,
    modelCalls: n,
    cacheLifetimes: { fiveMinutes: n, oneHour: 0 },
    modelParts: [{ model: `part-${n}`, tokens: { input: n, cacheRead: n, cacheCreation: n, output: n } }],
    lowerBound: n === 1,
  });
  const provenance = (attemptId: string) => {
    const row = db.prepare("SELECT tokens_lower_bound, model_parts FROM attempts WHERE attempt_id = ?").get(attemptId)!;
    return [row.tokens_lower_bound, JSON.parse(row.model_parts as string)];
  };
  const running = claim(db, "running");
  assert.equal(settleLost(db, running, usage(2)), true);
  assert.deepEqual(provenance(running), [0, usage(2).modelParts]);

  const id = claim(db, "written");
  assert.equal(recordResult(db, id, { result: "reported", changedLines: 0, endedAt: new Date().toISOString(), usage: usage(1) }), true);
  assert.equal(settleLost(db, id, usage(2)), true);
  assert.deepEqual(
    rows(db, `SELECT result, input_tokens, cache_read_tokens, cache_creation_tokens, output_tokens, refused_calls,
      model, model_calls, cache_creation_5m_tokens, cache_creation_1h_tokens FROM attempts WHERE attempt_id = '${id}'`),
    [{
      result: "reported", input_tokens: 1, cache_read_tokens: 1, cache_creation_tokens: 1, output_tokens: 1,
      refused_calls: 1, model: "model-1", model_calls: 1, cache_creation_5m_tokens: 1, cache_creation_1h_tokens: 0,
    }],
  );
  assert.deepEqual(provenance(id), [1, usage(1).modelParts]);
  assert.deepEqual(
    timingRecords(db).attempts.map((attempt) => [attempt.tokensLowerBound, attempt.modelParts]),
    [[0, usage(2).modelParts], [1, usage(1).modelParts]],
  );
  db.close();
});

test("the reading of a lost wrapper's run takes the session's totals", async () => {
  const runDir = mkdtempSync(join(root, "lost-run-"));
  const transcriptPath = join(runDir, "session.jsonl");
  const counts = { inputTokens: 5, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, outputTokens: 2 };
  writeFileSync(transcriptPath, `${JSON.stringify({ type: "cost-state", modelUsage: { helper: counts } })}\n`);
  writeFileSync(join(runDir, "attempt.json"), JSON.stringify({ transcriptPath }));
  const { direction } = (await lostReading(runDir))!;
  assert.equal(direction?.lowerBound, false);
  assert.deepEqual(direction?.tokens, { input: 5, cacheRead: 0, cacheCreation: 0, output: 2 });
});

test("a failed start is settled once, and a late wrapper adds nothing", () => {
  const db = openDb(join(root, "unbegun.sqlite"));
  const stored = (id: string) => ({ ...db.prepare("SELECT result, summary FROM attempts WHERE attempt_id = ?").get(id)! });
  const completions = () => rows(db, "SELECT * FROM events WHERE kind = 'attempt_ended'");

  const failed = claim(db, "failed-start");
  assert.ok(settleNotStarted(db, failed, "no turn")?.newlyBlocked);
  assert.equal(settleNotStarted(db, failed, "again"), undefined);
  assert.equal(settleUnbegun(db, failed), undefined);
  assert.equal(settleLost(db, failed), false);
  assert.equal(report(db, failed), false);
  setPreTurn(db, failed, "later");
  finishAttempt(db, failed, true);
  assert.deepEqual(stored(failed), { result: "not_started", summary: "no turn" });
  assert.deepEqual(ended(db, failed), ["not_started"]);
  assert.deepEqual(eventsOf(db, "t/failed-start"), [event("order.blocked", "t/failed-start", "blocked")]);
  assert.equal(orderById(db, "t/failed-start").reason, "no turn");

  const noted = claim(db, "noted");
  setPreTurn(db, noted, "at a prompt");
  blockOrder(db, "t/noted", "held already");
  // An order that was blocked before is not newly blocked.
  assert.deepEqual(settleUnbegun(db, noted), { newlyBlocked: undefined });
  assert.deepEqual(stored(noted), { result: "not_started", summary: "at a prompt" });
  assert.equal(orderById(db, "t/noted").state, "blocked");

  const unknown = claim(db, "unknown");
  setPreTurn(db, unknown, "at a prompt");
  setPreTurn(db, unknown, null);
  assert.equal(settleUnbegun(db, unknown), undefined);
  assert.equal(settleLost(db, unknown), true);
  assert.equal(report(db, unknown), false);
  assert.deepEqual(stored(unknown), { result: "lost", summary: null });
  assert.equal(orderById(db, "t/unknown").state, "open");
  // Only the lost attempt gives the foreman something to decide.
  assert.equal(completions().length, 1);
  db.close();
});
