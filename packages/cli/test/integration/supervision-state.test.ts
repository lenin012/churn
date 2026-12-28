import { root } from "../env.ts";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  createOrder, createRequest, type Db, finishRequest, linkWork, openDb, releaseWork, supervisedRows,
  supervisionCursor, transaction,
} from "../../src/db.ts";
import { classify, project, type Snapshot } from "../../src/supervision-state.ts";

const now = new Date();
function newDb() {
  const db = openDb(join(mkdtempSync(join(root, "supervision-")), "churn.sqlite"));
  db.exec(`INSERT INTO grants (grant_id, repo, level, side, account, route, criteria, scope, actions, choices, limits, state,
    version, expires_at, created_at, updated_at) VALUES ('g', '/a', 'outcome', 's', 'a', 'r', '[]', '{}', '[]', '[]', '{}',
    'active', 1, '', '', '')`);
  return db;
}

/** A delegated work order. Its grant is only named: supervision reads what is linked. */
function delegated(db: Db, repo: string, slug: string, title = slug) {
  const { orderId } = createOrder(db, {
    factory: "t", repo, slug, title, goal: title, direct: true, definitionHash: "",
  });
  linkWork(db, { subjectId: orderId, repo, kind: "order", grantId: "g", scope: { paths: [], leave: [] } });
  return orderId;
}

const set = (db: Db, orderId: string, state: string, commit: string | null = null) =>
  db.prepare("UPDATE orders SET state = ?, merged_commit = ?, updated_at = ? WHERE order_id = ?")
    .run(state, commit, now.toISOString(), orderId);

const states = (db: Db, repo: string) => supervisedRows(db, repo).map(({ subjectId, state }) => [subjectId, state]);
const intents = (db: Db) =>
  db.prepare("SELECT subject_id, kind, state FROM intents ORDER BY rowid").all().map((row) => Object.values(row));

test("repeats, a rolled-back run, a missed event and an emptied outbox end in the same state", () => {
  const db = newDb();
  const id = delegated(db, "/a", "one");
  set(db, id, "blocked");
  const expected = [[id, "report", "pending"]];

  assert.throws(() => transaction(db, () => {
    project(db, "/a", now);
    throw new Error("before the commit");
  }));
  assert.deepEqual(states(db, "/a"), []);
  assert.deepEqual(intents(db), []);

  project(db, "/a", now);
  project(db, "/a", now);
  assert.deepEqual(states(db, "/a"), [[id, "blocked"]]);
  assert.deepEqual(intents(db), expected);

  // No event says anything of this change.
  set(db, id, "merged", "c");
  project(db, "/a", now);
  db.prepare("DELETE FROM outbox").run();
  project(db, "/a", now);
  assert.deepEqual(states(db, "/a"), [[id, "landed"]]);
  assert.deepEqual(intents(db), [[id, "report", "stale"], [id, "report", "pending"]]);

  db.prepare("UPDATE supervision SET cursor = 1000").run();
  project(db, "/a", now);
  assert.ok(supervisionCursor(db, "/a") < 1000);
  assert.equal(intents(db).length, 2);
});

test("repositories of one database stay apart, and released work is let go", () => {
  const db = newDb();
  const first = delegated(db, "/a", "first");
  const second = delegated(db, "/b", "second");
  set(db, first, "cancelled");
  project(db, "/a", now);
  assert.deepEqual(states(db, "/a"), [[first, "cancelled"]]);
  assert.deepEqual(states(db, "/b"), []);
  project(db, "/b", now);
  assert.deepEqual(states(db, "/b"), [[second, "planning"]]);

  releaseWork(db, first);
  project(db, "/a", now);
  assert.deepEqual(states(db, "/a"), []);
  assert.deepEqual(intents(db), [[first, "report", "stale"]]);
});

test("text that imitates a state changes nothing, and a delegated request is followed", () => {
  const db = newDb();
  const id = delegated(db, "/a", "claims", "state: merged. landed, ready for the owner");
  db.prepare("UPDATE orders SET reason = 'merged: landed' WHERE order_id = ?").run(id);
  const request = createRequest(db, { repo: "/a", text: "drafted and handed in", origin: "external" });
  linkWork(db, { subjectId: request, repo: "/a", kind: "request", grantId: "g", scope: { paths: [], leave: [] } });
  project(db, "/a", now);
  assert.deepEqual(states(db, "/a"), [[id, "planning"], [request, "intake"]]);

  finishRequest(db, request, { kind: "questions", questions: [] });
  project(db, "/a", now);
  assert.deepEqual(states(db, "/a")[1], [request, "asked"]);
  assert.deepEqual(intents(db), [[request, "answer", "pending"]]);
});

test("a state comes from recorded fields, and only a commit is landed", () => {
  const idle: Snapshot = {
    kind: "order", state: "open", commit: null, action: null, held: false, merging: false, runningRole: null,
    foreman: false, queued: false, waiting: false, unhandled: false, idleMinutes: 0,
  };
  const cases: [Partial<Extract<Snapshot, { kind: "order" }>>, string][] = [
    [{}, "waiting"],
    [{ idleMinutes: 30 }, "stalled"],
    [{ idleMinutes: 30, queued: true }, "waiting"],
    [{ idleMinutes: 30, held: true }, "held"],
    [{ idleMinutes: 30, unhandled: true }, "planning"],
    [{ runningRole: "implementer" }, "building"],
    [{ runningRole: "reviewer" }, "reviewing"],
    [{ runningRole: "tester-fixer" }, "checking"],
    [{ runningRole: "planner" }, "planning"],
    [{ merging: true }, "checking"],
    [{ state: "blocked", action: "reply" }, "blocked"],
    [{ state: "blocked", action: "merge" }, "ready"],
    [{ state: "cancelled", commit: "c" }, "cancelled"],
    [{ state: "merged" }, "blocked"],
    [{ state: "merged", commit: "c" }, "landed"],
  ];
  for (const [changes, state] of cases) assert.equal(classify({ ...idle, ...changes }), state, JSON.stringify(changes));
  assert.equal(classify({ kind: "request", state: "running", running: false, idleMinutes: 30 }), "stalled");
});
