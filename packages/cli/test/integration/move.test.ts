import { HOME, makeRepo, PROJECT_STATE_DIR, repo, root, CHURN_STATE_DIR, churn, TEST_LIMIT_MS, until } from "../env.ts";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { dirname, join, sep } from "node:path";
import { test } from "node:test";
import {
  addMerge as addChurnMerge, type Db, featureOf, handIn, joinLine, landingOf, lineTickets, lock,
  moveRefusal, openDb, restartMerge, setFeatureBase, setLanding, setMerged,
} from "../../src/db.ts";
import { fakeModel } from "../fake.ts";
import { foremanFactory } from "../foreman-factory.ts";
import { addMerge, addOrder, addRepoRows, addRequest, addTask, at, dump, idsOf, insert } from "../move-records-fixtures.ts";
import { waking } from "../wait-state.ts";

makeRepo(foremanFactory());

const newDb = () => openDb(join(mkdtempSync(join(root, "move-")), "churn.sqlite"));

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
