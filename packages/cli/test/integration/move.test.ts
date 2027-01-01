import { HOME, makeRepo, PROJECT_STATE_DIR, repo, root, CHURN_STATE_DIR, churn, TEST_LIMIT_MS, until } from "../env.ts";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { dirname, join, sep } from "node:path";
import { test } from "node:test";
import {
  addMerge as addChurnMerge, copyRecords, type Db, dropRecords, featureOf, handIn, joinLine, landingOf, lineTickets, lock,
  moveRefusal, openDb, recordsOf, recordTables, restartMerge, setFeatureBase, setLanding, setMerged,
} from "../../src/db.ts";
import { fakeModel } from "../fake.ts";
import { foremanFactory } from "../foreman-factory.ts";
import { waking } from "../wait-state.ts";

makeRepo(foremanFactory());

const newDb = () => openDb(join(mkdtempSync(join(root, "move-")), "churn.sqlite"));

const insert = (db: Db, table: string, row: Record<string, string | number>) => {
  const columns = Object.keys(row);
  db.prepare(`INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`)
    .run(...Object.values(row));
};

const at = "2026-01-01";

function addOrder(db: Db, repo: string, slug: string, state = "merged", createdAt = at) {
  const id = `t/${slug}`;
  insert(db, "orders", {
    order_id: id, factory: "t", repo, slug, title: slug, goal: "g", state, branch: `churn/${slug}`, definition_hash: "h",
    created_at: createdAt, updated_at: at,
  });
  return id;
}

function addTask(db: Db, orderId: string, state = "passed", n = 1) {
  insert(db, "tasks", {
    task_id: `${orderId}#${n}`, order_id: orderId, n, role: "r", brief: "b", state, checks: "[]", created_at: at, updated_at: at,
  });
}

function addRequest(db: Db, repo: string, id: string, state = "drafted", pid = process.pid, origin = "owner") {
  insert(db, "requests", { request_id: id, repo, text: "x", state, origin, runner_pid: pid, created_at: at, updated_at: at });
}

function addMerge(db: Db, orderId: string, pid: number) {
  insert(db, "merges", { order_id: orderId, pid, asked_at: at, doing: "waiting", asked_by: "owner" });
}

/** A row in every table that the repository owns by itself: its driver sessions and an isolated run. */
function addRepoRows(db: Db, repo: string, name: string, state = "released") {
  insert(db, "driver_sessions", {
    repo, session_id: `${name}-claude`, started_at: at, transcript_path: `/old/${name}/claude.jsonl`,
  });
  insert(db, "codex_driver_sessions", {
    repo, session_id: `${name}-codex`, started_at: at, transcript_path: `/old/${name}/codex.jsonl`,
  });
  insert(db, "isolated_runs", {
    run_id: `${name}-isolated`, factory: "t", repo, state, created_at: at, ...(state === "released" && { released_at: at }),
  });
  insert(db, "isolated_run_lifecycle", {
    run_id: `${name}-isolated`, owner_pid: 1, owner_started: at, checkout: `/old/${name}/checkout`, launch_state: "exited",
  });
}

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

test("a feature's slices keep its base and landing commits, and their merges do not join the test line", () => {
  const db = newDb();
  addRequest(db, "/a", "q");
  const slice = (id: string, after: string[]) => ({ id, title: id, slug: id, goal: "g", after, kind: "fix", need: "n", files: [] });
  const brief = { need: "n", decisions: { follows: [], needs_adr: null }, assumptions: [], slices: [], settled: [] };
  const landing = { title: "Land f", slug: "land-f", goal: "g", brief: "b", role: "r", checks: [], files: [] };
  const [first, second, last] = handIn(
    db, "q", { id: "t", hash: "h" }, () => [slice("s1", []), slice("s2", ["s1"])],
    () => ({ title: "f", target: "churn/f", brief, landing }),
  );
  assert.deepEqual(last, { orderId: "t/land-f", slug: "land-f", waits: true });
  // The landing order is of the request too.
  assert.deepEqual(
    db.prepare("SELECT order_id, request_id FROM request_orders ORDER BY rowid").all().map((row) => ({ ...row })),
    [first!, second!, last!].map(({ orderId }) => ({ order_id: orderId, request_id: "q" })),
  );
  assert.equal(featureOf(db, last!.orderId), undefined);
  assert.equal(landingOf(db, first!.orderId), undefined);
  assert.deepEqual(landingOf(db, last!.orderId), {
    featureId: "q", title: "f", target: "churn/f", base: null, brief,
    slices: [
      { orderId: first!.orderId, sliceId: "s1", state: "open", landingCommit: null },
      { orderId: second!.orderId, sliceId: "s2", state: "open", landingCommit: null },
    ],
  });
  const feature = { featureId: "q", target: "churn/f", base: null, landingCommit: null, merged: false };
  assert.deepEqual(featureOf(db, second!.orderId), feature);
  assert.equal(featureOf(db, addOrder(db, "/a", "own")), undefined);

  assert.equal(setFeatureBase(db, "q", "b1"), "b1");
  assert.equal(setFeatureBase(db, "q", "b2"), "b1");
  setLanding(db, first!.orderId, "l");
  setMerged(db, first!.orderId, "l");
  assert.deepEqual(featureOf(db, first!.orderId), { ...feature, base: "b1", landingCommit: "l", merged: true });
  assert.deepEqual(featureOf(db, second!.orderId), { ...feature, base: "b1", merged: true });

  addTask(db, second!.orderId);
  assert.equal(addChurnMerge(db, second!.orderId, "owner", () => process.pid), undefined);
  assert.deepEqual(lineTickets(db, "/a"), []);
  db.prepare("UPDATE merges SET pid = ?").run(spawnSync("true").pid!);
  restartMerge(db, second!.orderId, () => process.pid);
  assert.deepEqual(lineTickets(db, "/a"), []);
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
  for (const row of moved.home_patches!) row.patch_path = newPath(row.patch_path as string);
  for (const row of moved.events!) row.payload = newPath(row.payload as string);
  for (const row of moved.supervision!) row.cursor = 0;

  const ids = idsOf(from, "/a");
  copyRecords(from, to, ids, newPath, "/a");
  dropRecords(from, ids, "/a");
  assert.deepEqual(dump(to), moved);
  assert.deepEqual(dump(from), dump(other));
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

const projectDb = join(PROJECT_STATE_DIR, "churn.sqlite");
const inShared = (...path: string[]) => join(CHURN_STATE_DIR!, ...path);
const inProject = (...path: string[]) => join(PROJECT_STATE_DIR, ...path);

function write(path: string, text = "x") {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

function using<T>(path: string, run: (db: Db) => T): T {
  const db = openDb(path);
  try {
    return run(db);
  } finally {
    db.close();
  }
}

const rowsIn = (path: string) => using(path, dump);

/** Every path under the state directory, but for SQLite's own files. */
const listing = () =>
  readdirSync(CHURN_STATE_DIR!, { recursive: true, encoding: "utf8" }).filter((path) => !/churn\.sqlite/.test(path)).sort();

/** A merged work order with an ended attempt, a proof, and their files in the shared directory. */
function addRecords(db: Db, repo: string, slug: string) {
  const order = addOrder(db, repo, slug);
  addTask(db, order);
  db.prepare("UPDATE tasks SET checks = ? WHERE order_id = ?").run('["test"]', order);
  const attempt = `${slug}/implementer/1`;
  const runDir = inShared("orders", slug, "attempts", "implementer-1");
  const logPath = inShared("orders", slug, "merge", "abc", "test.log");
  write(join(runDir, "report.md"));
  write(logPath, `log of ${slug}`);
  insert(db, "attempts", {
    attempt_id: attempt, order_id: order, task_id: `${order}#1`, starter_pid: 1, run_dir: runDir, head_commit: "abc",
    result: "reported", minutes: 1, started_at: at,
  });
  insert(db, "proofs", {
    order_id: order, name: "test", commit_sha: "abc", task_id: `${order}#1`, attempt_id: attempt, command: "x", passed: 1,
    timed_out: 0, log_path: logPath, output_sha256: "s", ran_at: at,
  });
  insert(db, "events", {
    event_id: `ended:${attempt}`, order_id: order, kind: "attempt_ended", payload: "{}", created_at: at, settled_at: at,
  });
}

function addRequestWithFiles(db: Db, repo: string, id: string, origin = "owner") {
  addRequest(db, repo, id, "drafted", process.pid, origin);
  write(inShared("requests", id, "curate.log"));
}

/** Records of the repository and of another one, all in the shared directory. */
function seed() {
  rmSync(CHURN_STATE_DIR!, { recursive: true, force: true });
  using(inShared("churn.sqlite"), (db) => {
    addRecords(db, repo, "done");
    addOrder(db, repo, "stuck", "blocked");
    write(inShared("orders", "stuck", "wake.log"));
    addRequestWithFiles(db, repo, "mine");
    addRecords(db, "/other", "elsewhere");
    addRequestWithFiles(db, "/other", "theirs");
  });
}

function ran(args: string[]) {
  const result = churn(args);
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

const moved = (orders: number, requests: number) => ({ repo, state: PROJECT_STATE_DIR, orders, requests });
const moveState = () => JSON.parse(ran(["move-state"]));
const roster = () => JSON.parse(ran(["roster", "--json"]));
const listedOrders = () => roster().repos.flatMap((r: any) => r.orders.map((o: any) => o.order)).sort();
const allOrders = ["t/done", "t/elsewhere", "t/stuck"];

function assertMoved() {
  using(projectDb, (db) => {
    const [attempt, ...attempts] = db.prepare("SELECT run_dir FROM attempts").all();
    const [proof, ...proofs] = db.prepare("SELECT log_path FROM proofs").all();
    assert.deepEqual([attempts, proofs], [[], []]);
    for (const path of [attempt!.run_dir, proof!.log_path] as string[]) {
      assert.ok(path.startsWith(PROJECT_STATE_DIR + sep), path);
      assert.ok(existsSync(path), path);
    }
    assert.equal(readFileSync(proof!.log_path as string, "utf8"), "log of done");
    assert.deepEqual(idsOf(db, repo), ["t/done", "t/stuck", "mine"]);
  });
  using(inShared("churn.sqlite"), (db) => {
    assert.deepEqual(idsOf(db, repo), []);
    assert.deepEqual(idsOf(db, "/other"), ["t/elsewhere", "theirs"]);
  });
  for (const path of ["orders/done", "orders/stuck", "requests/mine"]) {
    assert.ok(!existsSync(inShared(path)), path);
    assert.ok(existsSync(inProject(path)), path);
  }
}

test("churn move-state moves one repository's records into its project directory", { timeout: TEST_LIMIT_MS }, () => {
  seed();
  const before = roster();
  const other = () => using(inShared("churn.sqlite"), (db) => {
    const rows = dump(db);
    const mine = (row: any) => /elsewhere|theirs/.test(JSON.stringify(row));
    return Object.fromEntries(Object.entries(rows).map(([table, all]) => [table, all.filter(mine)]));
  });
  const otherFiles = () => listing().filter((path) => /elsewhere|theirs/.test(path));
  const [rows, files] = [other(), otherFiles()];

  assert.deepEqual(moveState(), moved(2, 1));

  assertMoved();
  assert.deepEqual([other(), otherFiles()], [rows, files]);
  const expected = JSON.stringify(before).replaceAll(inShared("orders", "done") + sep, inProject("orders", "done") + sep);
  assert.deepEqual(roster(), JSON.parse(expected));
  assert.ok(JSON.parse(ran(["curate", "list", "--json"])).requests.some((r: any) => r.request === "mine"));

  const state = () => [rowsIn(inShared("churn.sqlite")), rowsIn(projectDb), listing()];
  const once = state();
  assert.deepEqual(moveState(), moved(0, 0));
  assert.deepEqual(state(), once);
});

test("churn move-state keeps the origin of each request", { timeout: TEST_LIMIT_MS }, () => {
  seed();
  using(inShared("churn.sqlite"), (db) => addRequestWithFiles(db, repo, "outside", "external"));
  const origins = () =>
    Object.fromEntries(
      JSON.parse(ran(["curate", "list", "--json"])).requests
        .filter((r: any) => r.request === "mine" || r.request === "outside")
        .map((r: any) => [r.request, r.origin]),
    );
  const expected = { mine: "owner", outside: "external" };
  assert.deepEqual(origins(), expected);

  assert.deepEqual(moveState(), moved(2, 2));

  using(projectDb, (db) => {
    const rows = db.prepare("SELECT request_id, origin FROM requests").all();
    assert.deepEqual(Object.fromEntries(rows.map((row) => [row.request_id, row.origin])), expected);
  });
  assert.deepEqual(origins(), expected);
});

test("a new work order after the move is stored in the project directory", { timeout: TEST_LIMIT_MS }, async () => {
  seed();
  moveState();
  await fakeModel(CHURN_STATE_DIR!, HOME!);
  const goal = join(root, "goal");
  writeFileSync(goal, "The goal.\n");
  ran(["order", "--title", "new", "--slug", "new", "--goal-file", goal, "--direct"]);

  const state = (path: string) =>
    using(path, (db) => db.prepare("SELECT state FROM orders WHERE order_id = 't/new'").get()?.state);
  assert.ok(state(projectDb));
  assert.equal(state(inShared("churn.sqlite")), undefined);
  await until(() => state(projectDb) === "blocked" && !waking("t/new"), "the wake to end");
});

test("churn move-state creates no database for a repository without records", () => {
  rmSync(CHURN_STATE_DIR!, { recursive: true, force: true });
  assert.deepEqual(moveState(), moved(0, 0));
  assert.equal(existsSync(inShared("churn.sqlite")), false);

  using(inShared("churn.sqlite"), (db) => {
    addOrder(db, "/other", "elsewhere");
    addRepoRows(db, "/other", "theirs");
  });
  assert.deepEqual(moveState(), moved(0, 0));
  assert.equal(existsSync(projectDb), false);
});

test("churn move-state moves a repository's own rows when it has no work order or request", () => {
  rmSync(CHURN_STATE_DIR!, { recursive: true, force: true });
  using(inShared("churn.sqlite"), (db) => {
    addRepoRows(db, repo, "mine");
    addRepoRows(db, "/other", "theirs");
  });
  using(projectDb, (db) => addRepoRows(db, repo, "kept"));
  const [both, others] = [newDb(), newDb()];
  addRepoRows(both, repo, "kept");
  addRepoRows(both, repo, "mine");
  addRepoRows(others, "/other", "theirs");

  for (let run = 0; run < 2; run++) {
    assert.deepEqual(moveState(), moved(0, 0));
    assert.deepEqual(rowsIn(projectDb), dump(both));
    assert.deepEqual(rowsIn(inShared("churn.sqlite")), dump(others));
  }
});

for (const runState of ["reserved", "running"]) {
  test(`churn move-state refuses a ${runState} isolated run and changes nothing`, () => {
    rmSync(CHURN_STATE_DIR!, { recursive: true, force: true });
    using(inShared("churn.sqlite"), (db) => addRepoRows(db, repo, "mine", runState));
    using(projectDb, (db) => addRepoRows(db, repo, "kept"));
    const state = () => [rowsIn(inShared("churn.sqlite")), rowsIn(projectDb)];
    const before = state();
    const result = churn(["move-state"]);
    assert.equal(result.status, 1, result.stdout);
    assert.equal(result.stderr.trim(), `cannot move ${repo}: isolated run mine-isolated is not released`);
    assert.deepEqual(state(), before);
  });
}

const refusals: [name: string, add: (db: Db) => void | (() => void), reason: string][] = [
  ["an open order", (db) => void addOrder(db, repo, "open", "open"), "work order t/open is open"],
  ["a running request", (db) => addRequest(db, repo, "run", "running"), "the curator is running on request run"],
  ["a live merge", (db) => addMerge(db, "t/done", process.pid), "work order t/done has a merge that has not ended"],
  [
    "a runner in the test line",
    (db) => void joinLine(db, { orderId: "t/done", repo, pid: process.pid }),
    "work order t/done is in the test line",
  ],
  ["a held wake.lock", () => lock(inShared("orders", "done", "wake.lock")), "work order t/done has a wake or a merge at work"],
  [
    "an order of another factory id",
    (db) => void db.prepare("UPDATE orders SET factory = 'u' WHERE order_id = 't/done'").run(),
    "work order t/done is not of the factory t",
  ],
];
for (const [name, add, reason] of refusals) {
  test(`churn move-state refuses ${name} and changes nothing`, () => {
    seed();
    const release = using(inShared("churn.sqlite"), add);
    try {
      const state = () => [rowsIn(inShared("churn.sqlite")), listing()];
      const before = state();
      const result = churn(["move-state"]);
      assert.equal(result.status, 1, result.stdout);
      assert.equal(result.stderr.trim(), `cannot move ${repo}: ${reason}`);
      assert.equal(existsSync(projectDb), false);
      assert.deepEqual(state(), before);
    } finally {
      release?.();
    }
  });
}

test("a stopped move is finished by the next run", { timeout: TEST_LIMIT_MS }, () => {
  seed();
  // The run fails here, after it has moved the folders of the orders.
  write(inProject("requests"));
  assert.equal(churn(["move-state"]).status, 1);
  assert.ok(existsSync(inProject("orders", "done")));
  using(inShared("churn.sqlite"), (db) => assert.deepEqual(idsOf(db, repo), ["t/done", "t/stuck", "mine"]));
  assert.deepEqual(listedOrders(), allOrders);

  // What `churn` wrote meanwhile, into directories that the new place has too.
  write(inShared("orders", "done", "attempts", "implementer-2", "report.md"), "later");
  symlinkSync(join(root, "nowhere"), inShared("orders", "done", "dangling"));
  rmSync(inProject("requests"));

  assert.deepEqual(moveState(), moved(2, 1));
  assertMoved();
  assert.equal(readFileSync(inProject("orders", "done", "attempts", "implementer-2", "report.md"), "utf8"), "later");
  assert.ok(lstatSync(inProject("orders", "done", "dangling")).isSymbolicLink());
  assert.deepEqual(listedOrders(), allOrders);
});

test("a folder that another repository's order uses too is copied", () => {
  seed();
  using(inShared("churn.sqlite"), (db) => {
    insert(db, "orders", {
      order_id: "u/done", factory: "u", repo: "/other", slug: "done", title: "done", goal: "g", state: "merged",
      branch: "churn/done", definition_hash: "h", created_at: at, updated_at: at,
    });
  });

  assert.deepEqual(moveState(), moved(2, 1));
  for (const dir of [inShared, inProject]) {
    assert.equal(readFileSync(dir("orders", "done", "merge", "abc", "test.log"), "utf8"), "log of done");
  }
  assert.ok(!existsSync(inShared("orders", "stuck")));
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
  for (const state of ["reserved", "running"]) {
    assert.equal(refusal((db) => addRepoRows(db, "/a", "x", state)), "isolated run x-isolated is not released");
  }
  assert.equal(refusal((db) => addRepoRows(db, "/a", "x")), undefined);
  assert.equal(refusal((db) => addRepoRows(db, "/b", "x", "reserved")), undefined);
  // A runner that is gone, whose check still runs.
  const check = spawn("sleep", ["100"], { detached: true, stdio: "ignore" });
  const entry = (db: Db, group: number | null) => {
    insert(db, "test_line", { repo: "/a", order_id: addOrder(db, "/a", "x"), pid: dead, ...(group && { group_pid: group }) });
  };
  try {
    assert.equal(refusal((db) => entry(db, check.pid!)), "work order t/x is in the test line");
  } finally {
    check.kill("SIGKILL");
  }
  assert.equal(refusal((db) => entry(db, null)), undefined);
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
