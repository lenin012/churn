import assert from "node:assert/strict";
import { test } from "node:test";
import { copyRecords, type Db, dropRecords, openDb, recordsOf } from "../../src/db.ts";
import { addMerge, addOrder, addRepoRows, addRequest, addTask, at, dump, idsOf, insert } from "../move-records-fixtures.ts";

const newDb = () => openDb(":memory:");

/** A row in every table, for a work order, a request, and the repository itself. */
function fill(db: Db, repo: string, name: string, pid: number) {
  const first = addOrder(db, repo, `${name}-first`);
  const order = addOrder(db, repo, name);
  addTask(db, order);
  addTask(db, order, "passed", 2);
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
  insert(db, "task_replacements", { order_id: order, event_id: `${name}-z`, targets: "[1]", result_task_id: `${order}#2` });
  insert(db, "decisions", { event_id: `${name}-z`, tool: "t", args: "{}", result: "r", is_error: 0, at });
  insert(db, "queued_starts", { order_id: order, n: 1, event_id: `${name}-z`, queued_at: at });
  insert(db, "order_dependencies", { order_id: order, depends_on: first });
  insert(db, "holds", { order_id: order, held_by: "ann", at, until: first });
  insert(db, "hold_intervals", { order_id: order, started_at: at, end_known: 1, held_by: "ann" });
  insert(db, "check_passes", {
    order_id: order, name: "test", tree_sha: "t", command: "x", exit_code: 0, log_path: `/old/${name}/pass.log`,
    output_sha256: "s", ran_at: at,
  });
  insert(db, "foreman_merges", { pid, order_id: order, asked_at: at, doing: "waiting" });
  addMerge(db, order, pid);
  insert(db, "adr_numbers", {
    order_id: order, number: 1, decision: "d", directory: "docs/adr", filename_pattern: "(\\d+)", reserved_at: at,
  });
  insert(db, "gate_runs", { order_id: order, name: "test", commit_sha: "c", started_at: at, ended_at: at });
  insert(db, "owner_gates", {
    attempt_id: attempt, order_id: order, change: "c", digest: "d", code: "0", answers: "[]", opened_at: at,
  });
  insert(db, "foreman_runs", { order_id: order, pid, asked_at: at });
  insert(db, "test_line", { repo, order_id: order, pid });
  addRequest(db, repo, `${name}-request`);
  insert(db, "request_entries", { request_id: `${name}-request`, kind: "answer", body: "{}", at });
  insert(db, "pi_runs", { run_id: `${name}-curator`, kind: "curator", request_id: `${name}-request`, started_at: at, ended_at: at });
  insert(db, "pi_runs", { run_id: `${name}-foreman`, kind: "foreman", order_id: order, started_at: at, ended_at: at });
  insert(db, "feedback_notes", {
    note_id: `${name}-foreman-note`, repo, role: "foreman", run_id: `${name}-foreman`, order_id: order, recorded_at: at,
    note: "WISH: x",
  });
  insert(db, "feedback_notes", {
    note_id: `${name}-curator-note`, repo, role: "curator", run_id: `${name}-curator`, request_id: `${name}-request`,
    recorded_at: at, note: "WISH: x",
  });
  insert(db, "features", {
    request_id: `${name}-request`, repo, title: name, target: `churn/feature-${name}`, base_commit: "b", brief: "{}",
    created_at: at, landing_order_id: first,
  });
  insert(db, "feature_slices", { order_id: order, feature_id: `${name}-request`, slice_id: "s1", landing_commit: "l" });
  insert(db, "default_landings", { order_id: order, attempt_id: attempt, target: "main", commit_sha: "c" });
  insert(db, "restored_landings", { order_id: order, commit_sha: "c", target: "main", committed_at: at, restored_at: at });
  insert(db, "restored_landing_metrics", {
    order_id: order, commit_sha: "c", metric: "changed_lines", value: 1, source: "trailers", restored_at: at,
  });
  insert(db, "home_patches", { order_id: order, base_commit: "b", attempt_id: attempt, patch_path: `/old/${name}/home.patch`, ready_at: at });
  insert(db, "one_order_features", { order_id: order, request_id: `${name}-request`, reviewer: "r", verifier: "v" });
  insert(db, "request_orders", { order_id: order, request_id: `${name}-request` });
  insert(db, "outbox", { name: "order.merged",data: JSON.stringify({ id: order }), at });
  insert(db, "outbox", { name: "attempt.ended", data: JSON.stringify({ id: attempt, orderId: order }), at });
  insert(db, "outbox", { name: "request.drafted", data: JSON.stringify({ id: `${name}-request` }), at });
  insert(db, "command_keys", { command: "say", key: `${name}-say`, result: JSON.stringify({ order }), at });
  insert(db, "command_keys", { command: "curate new", key: `${name}-new`, result: JSON.stringify({ request: `${name}-request` }), at });
  insert(db, "grants", {
    grant_id: `${name}-grant`, repo, level: "outcome", side: "personal", account: "a", route: "r", criteria: "[]",
    scope: "{}", actions: "[]", choices: "[]", limits: "{}", state: "active", version: 1, expires_at: at, created_at: at,
    updated_at: at,
  });
  insert(db, "reservations", {
    launch_id: `${name}-launch`, repo, grant_id: `${name}-grant`, subject_id: order, kind: "worker", worst: 1, state: "held",
    created_at: at,
  });
  insert(db, "delegated_work", { subject_id: order, repo, kind: "order", grant_id: `${name}-grant`, scope: "{}" });
  insert(db, "confirmations", {
    confirmation_id: `${name}-yes`, repo, action: "a", target: order, revision: "1", input_hash: "h", side: "personal",
    account: "a", route: "r", expires_at: at,
  });
  insert(db, "operations", {
    operation_id: `${name}-op`, repo, grant_id: `${name}-grant`, actor: "owner", action: "a", target: order,
    input_hash: "h", outcome: "committed", result: "{}", at,
  });
  insert(db, "supervision", { repo, cursor: 7 });
  insert(db, "supervised", {
    subject_id: order, repo, grant_id: `${name}-grant`, state: "blocked", state_key: "k", since: at,
  });
  insert(db, "intents", {
    id: `${name}-intent`, repo, subject_id: order, state_key: "k", kind: "report", state: "pending", at,
  });
  insert(db, "packets", {
    id: `${name}-packet`, repo, grant_id: `${name}-grant`, subject_id: order, state_key: "k", body: "{}", state: "open",
    created_at: at,
  });
  insert(db, "milestones", { repo, subject_id: order, name: "planned", at });
  insert(db, "full_check_projects", { repo, opted_in_commit: "c", opted_in_at: at, every_merges: 10 });
  insert(db, "full_check_landings", { order_id: order, repo, commit_sha: "c", landed_at: at });
  insert(db, "full_check_runs", {
    run_id: `${name}-run`, repo, source: "manual", commit_sha: "c", state: "failed", pid, failures: "[]", asked_at: at,
  });
  insert(db, "full_check_periods", {
    period_id: `${name}-period`, repo, since_commit: "c", since_at: at, from_commit: "b", run_id: `${name}-run`,
  });
  insert(db, "pending_runtime_updates", {
    repo, order_id: order, target: "main", commit_sha: "c", reason: "r", recorded_at: at, landed_at: at,
  });
  insert(db, "worker_harness", { repo, harness: "codex", changed_at: at });
  addRepoRows(db, repo, name);
}

const newPath = (path: string) => path.replace("/old/", "/new/");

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
  for (const row of moved.home_patches!) row.patch_path = newPath(row.patch_path as string);
  for (const row of moved.events!) row.payload = newPath(row.payload as string);
  for (const row of moved.supervision!) row.cursor = 0;

  const ids = idsOf(from, "/a");
  copyRecords(from, to, ids, newPath, "/a");
  dropRecords(from, ids, "/a");
  assert.deepEqual(dump(to), moved);
  assert.deepEqual(dump(from), dump(other));
  const noteIds = (db: Db) => dump(db).feedback_notes!.map((row) => row.note_id);
  assert.deepEqual(noteIds(to), ["a-foreman-note", "a-curator-note", "a-driver-note"]);
  assert.deepEqual(noteIds(from), ["b-foreman-note", "b-curator-note", "b-driver-note"]);
  assert.deepEqual(to.prepare("SELECT event_id FROM events ORDER BY rowid").all().map((row) => row.event_id), ["a-z", "a-a"]);
});

test("copying twice gives the same rows as copying once, and keeps rows of other ids", () => {
  const [from, to] = [newDb(), newDb()];
  fill(from, "/a", "a", 1);
  addOrder(to, "/a", "kept");
  const ids = idsOf(from, "/a");
  copyRecords(from, to, ids, newPath, "/a");
  const once = dump(to);
  copyRecords(from, to, ids, newPath, "/a");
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
    assert.throws(() => copyRecords(from, to, idsOf(from, "/a"), newPath, "/a"), {
      message: "another work order t/a is there already",
    });
    assert.deepEqual(dump(to), before);
  }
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

test("copying a repository's own rows adds them once to the rows that the destination has", () => {
  const [from, to] = [newDb(), newDb()];
  addRepoRows(from, "/a", "a");
  addRepoRows(to, "/a", "kept");
  insert(to, "grants", {
    grant_id: "kept-grant", repo: "/a", level: "outcome", side: "personal", account: "a", route: "r", criteria: "[]",
    scope: "{}", actions: "[]", choices: "[]", limits: "{}", state: "active", version: 1, expires_at: at, created_at: at,
    updated_at: at,
  });
  insert(to, "worker_harness", { repo: "/a", harness: "codex", changed_at: at });
  const [source, kept] = [dump(from), dump(to)];
  const expected = Object.fromEntries(Object.entries(kept).map(([table, rows]) => [table, [...rows, ...source[table]!]]));

  copyRecords(from, to, [], newPath, "/a");
  copyRecords(from, to, [], newPath, "/a");
  assert.deepEqual(dump(to), expected);
});
