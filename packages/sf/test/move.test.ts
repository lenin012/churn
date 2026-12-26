import { root } from "./env.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { copyRecords, type Db, dropRecords, moveRefusal, openDb, recordsOf, recordTables } from "../src/db.ts";

const newDb = () => openDb(join(mkdtempSync(join(root, "move-")), "sf.sqlite"));

const insert = (db: Db, table: string, row: Record<string, string | number>) => {
  const columns = Object.keys(row);
  db.prepare(`INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`)
    .run(...Object.values(row));
};

const at = "2026-01-01";

function addOrder(db: Db, repo: string, slug: string, state = "merged", createdAt = at) {
  const id = `t/${slug}`;
  insert(db, "orders", {
    order_id: id, factory: "t", repo, slug, title: slug, goal: "g", state, branch: `sf/${slug}`, definition_hash: "h",
    created_at: createdAt, updated_at: at,
  });
  return id;
}

function addTask(db: Db, orderId: string, state = "passed") {
  insert(db, "tasks", {
    task_id: `${orderId}#1`, order_id: orderId, n: 1, role: "r", brief: "b", state, checks: "[]", created_at: at, updated_at: at,
  });
}

function addRequest(db: Db, repo: string, id: string, state = "drafted", pid = process.pid) {
  insert(db, "requests", { request_id: id, repo, text: "x", state, runner_pid: pid, created_at: at, updated_at: at });
}

function addMerge(db: Db, orderId: string, pid: number) {
  insert(db, "merges", { order_id: orderId, pid, asked_at: at, doing: "waiting", asked_by: "owner" });
}

/** A row in every table, for a work order and a request of the repository. */
function fill(db: Db, repo: string, name: string, pid: number) {
  const first = addOrder(db, repo, `${name}-first`);
  const order = addOrder(db, repo, name);
  addTask(db, order);
  const attempt = `${name}/r/1`;
  insert(db, "attempts", {
    attempt_id: attempt, order_id: order, task_id: `${order}#1`, starter_pid: 1, run_dir: `/old/${name}/run`,
    result: "reported", minutes: 1, started_at: at,
  });
  insert(db, "proofs", {
    order_id: order, name: "test", commit_sha: "c", task_id: `${order}#1`, attempt_id: attempt, command: "x", passed: 1,
    timed_out: 0, log_path: `/old/${name}/proof.log`, output_sha256: "s", ran_at: at,
  });
  // Ids that sort against the order of the rows.
  const failure = { cause: "check", commit: "c", checks: [{ name: "test", logPath: `/old/${name}/merge.log` }] };
  for (const [id, kind, payload] of [["z", "input", { text: "go" }], ["a", "merge_failed", failure]] as const) {
    insert(db, "events", { event_id: `${name}-${id}`, order_id: order, kind, payload: JSON.stringify(payload), created_at: at });
  }
  insert(db, "decisions", { event_id: `${name}-z`, tool: "t", args: "{}", result: "r", is_error: 0, at });
  insert(db, "queued_starts", { order_id: order, n: 1, event_id: `${name}-z`, queued_at: at });
  insert(db, "order_dependencies", { order_id: order, depends_on: first });
  insert(db, "check_passes", {
    order_id: order, name: "test", tree_sha: "t", command: "x", exit_code: 0, log_path: `/old/${name}/pass.log`,
    output_sha256: "s", ran_at: at,
  });
  insert(db, "foreman_merges", { pid, order_id: order, asked_at: at, doing: "waiting" });
  addMerge(db, order, pid);
  insert(db, "foreman_runs", { order_id: order, pid, asked_at: at });
  addRequest(db, repo, `${name}-request`);
  insert(db, "request_entries", { request_id: `${name}-request`, kind: "answer", body: "{}", at });
  insert(db, "outbox", { name: "order.merged", data: JSON.stringify({ id: order }), at });
  insert(db, "outbox", { name: "attempt.ended", data: JSON.stringify({ id: attempt, orderId: order }), at });
  insert(db, "outbox", { name: "request.drafted", data: JSON.stringify({ id: `${name}-request` }), at });
  insert(db, "command_keys", { command: "say", key: `${name}-say`, result: JSON.stringify({ order }), at });
  insert(db, "command_keys", { command: "curate new", key: `${name}-new`, result: JSON.stringify({ request: `${name}-request` }), at });
}

/** Every row of every table, without the outbox numbers. */
const dump = (db: Db) =>
  Object.fromEntries(
    recordTables.map(([table]) => [
      table,
      db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all().map((row) => {
        const { seq, ...rest } = row;
        return rest;
      }),
    ]),
  );

const idsOf = (db: Db, repo: string) => {
  const { orders, requests } = recordsOf(db, repo);
  return [...orders.map((order) => order.orderId), ...requests];
};

const newPath = (path: string) => path.replace("/old/", "/new/");

test("recordTables has every table of the database", () => {
  const tables = newDb()
    .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT IN ('schema_version', 'sqlite_sequence')")
    .all()
    .map((row) => row.name as string);
  assert.deepEqual(recordTables.map(([table]) => table).toSorted(), tables.toSorted());
});

test("recordsOf says which slugs another repository has too", () => {
  const db = newDb();
  addOrder(db, "/a", "own");
  addOrder(db, "/a", "both");
  insert(db, "orders", {
    order_id: "u/both", factory: "u", repo: "/b", slug: "both", title: "b", goal: "g", state: "merged", branch: "b",
    definition_hash: "h", created_at: at, updated_at: at,
  });
  addRequest(db, "/a", "q");
  assert.deepEqual(recordsOf(db, "/a"), {
    orders: [
      { orderId: "t/own", slug: "own", factory: "t", createdAt: at, sharedSlug: false },
      { orderId: "t/both", slug: "both", factory: "t", createdAt: at, sharedSlug: true },
    ],
    requests: ["q"],
  });
});

test("a copy and a drop move every row of one repository and no other", () => {
  const [from, to, expected, other] = [newDb(), newDb(), newDb(), newDb()];
  fill(from, "/a", "a", 1);
  fill(from, "/b", "b", 2);
  fill(expected, "/a", "a", 1);
  fill(other, "/b", "b", 2);
  const moved = dump(expected);
  for (const [table, rows] of Object.entries(moved)) assert.ok(rows.length, table);
  for (const row of moved.attempts!) row.run_dir = newPath(row.run_dir as string);
  for (const row of [...moved.proofs!, ...moved.check_passes!]) row.log_path = newPath(row.log_path as string);
  for (const row of moved.events!) row.payload = newPath(row.payload as string);

  const ids = idsOf(from, "/a");
  copyRecords(from, to, ids, newPath);
  dropRecords(from, ids);
  assert.deepEqual(dump(to), moved);
  assert.deepEqual(dump(from), dump(other));
  assert.deepEqual(to.prepare("SELECT event_id FROM events ORDER BY rowid").all().map((row) => row.event_id), ["a-z", "a-a"]);
});

test("copying twice gives the same rows as copying once, and keeps rows of other ids", () => {
  const [from, to] = [newDb(), newDb()];
  fill(from, "/a", "a", 1);
  addOrder(to, "/a", "kept");
  const ids = idsOf(from, "/a");
  copyRecords(from, to, ids, newPath);
  const once = dump(to);
  copyRecords(from, to, ids, newPath);
  assert.deepEqual(dump(to), once);
  assert.ok(once.orders!.some((order) => order.order_id === "t/kept"));
});

test("a copy refuses another order under the same id and changes nothing", () => {
  for (const [repo, createdAt] of [["/other", at], ["/a", "2025-01-01"]] as const) {
    const [from, to] = [newDb(), newDb()];
    fill(from, "/a", "a", 1);
    addOrder(to, repo, "a", "merged", createdAt);
    addRequest(to, "/a", "a-request");
    const before = dump(to);
    assert.throws(() => copyRecords(from, to, idsOf(from, "/a"), newPath), { message: "another work order t/a is there already" });
    assert.deepEqual(dump(to), before);
  }
});

test("moveRefusal says why a repository cannot move", () => {
  const dead = spawnSync("true").pid!;
  const refusal = (add: (db: Db) => void) => {
    const db = newDb();
    add(db);
    return moveRefusal(db, "/a");
  };
  assert.equal(refusal((db) => addOrder(db, "/a", "x", "open")), "work order t/x is open");
  assert.equal(refusal((db) => addTask(db, addOrder(db, "/a", "x", "blocked"), "running")), "task t/x#1 is running");
  assert.equal(refusal((db) => addMerge(db, addOrder(db, "/a", "x"), dead)), "work order t/x has a merge that has not ended");
  assert.equal(refusal((db) => addRequest(db, "/a", "q", "running")), "the curator is running on request q");
  assert.equal(
    refusal((db) => {
      addTask(db, addOrder(db, "/a", "merged"));
      addOrder(db, "/a", "blocked", "blocked");
      addOrder(db, "/b", "elsewhere", "open");
      addRequest(db, "/a", "q", "running", dead);
    }),
    undefined,
  );
});
