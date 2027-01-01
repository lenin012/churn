// Work orders that wait for others: the stand-in foreman against a fake model, with stub workers in real hc terminals.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { blockOrder, createOrder, migrations, openDb, setMerged, waitsFor } from "../../src/db.ts";
import { cli, git, HOME, makeRepo, PROJECT_STATE_DIR, repo, root, CHURN_STATE_DIR, churn, TEST_LIMIT_MS, until } from "../env.ts";
import { type Call, fakeModel } from "../fake.ts";
import { foremanFactory } from "../foreman-factory.ts";
import { drained, merging, pending, waking } from "../wait-state.ts";

const files = foremanFactory();
// The check waits while this file exists, which keeps a worker running.
const hold = join(root, "hold");
files[".factory/factory.yaml"] = files[".factory/factory.yaml"]!
  .replace('fixed: { run: "', `fixed: { run: "while test -e ${hold}; do sleep 0.1; done; `);
makeRepo(files);
const model = await fakeModel(CHURN_STATE_DIR!, HOME!);
const options = { timeout: TEST_LIMIT_MS };

// Each worker also writes a file of its own, so that every order has a commit to merge.
const startsOne = (slug: string) => (prompt: string): Call[] => {
  const brief = `Do it.\n\nstub:\nwrite fixed yes\nwrite ${slug} yes\nsay Did it.\\nCOMMIT: test: add ${slug} marker\\nOUTCOME: done`;
  return prompt.includes("a new work order")
    ? [["add_task", { role: "implementer", brief }], ["start_attempt", { task: 1 }]]
    : [];
};

const dbPath = join(PROJECT_STATE_DIR, "churn.sqlite");

function withDb<T>(run: (db: ReturnType<typeof openDb>) => T): T {
  const db = openDb(dbPath);
  try {
    return run(db);
  } finally {
    db.close();
  }
}
const rows = (sql: string, ...values: string[]): any[] =>
  withDb((db) => db.prepare(sql).all(...values).map((row) => ({ ...row })));
const order = (slug: string) => rows("SELECT state, reason FROM orders WHERE slug = ?", slug)[0];
const attempts = (slug: string) => rows("SELECT attempt_id FROM attempts WHERE order_id = ?", `t/${slug}`);
const unsettled = (slug: string) => rows("SELECT 1 FROM events WHERE order_id = ? AND settled_at IS NULL", `t/${slug}`).length;
const running = (slug: string) => rows("SELECT 1 FROM tasks WHERE order_id = ? AND state = 'running'", `t/${slug}`).length;

/** An order whose foreman would start a worker, if it were asked. */
function create(slug: string, dependsOn?: string[]) {
  model.scripts[slug] = startsOne(slug);
  return withDb((db) =>
    createOrder(db, {
      factory: "t", repo, slug, title: slug, goal: `The goal of ${slug}.`, direct: true, definitionHash: "h", dependsOn,
    }),
  ).orderId;
}

/** An order with no unhandled event, which `churn reconcile` and `churn roster` leave alone. */
function createSettled(slug: string) {
  const orderId = create(slug);
  withDb((db) => db.prepare("UPDATE events SET settled_at = created_at WHERE order_id = ?").run(orderId));
  return orderId;
}

/** `churn wake-run`, without blocking this process, which serves the model. */
async function wake(slug: string): Promise<string> {
  const child = spawn(process.execPath, [cli, "wake-run",`t/${slug}`], { cwd: repo });
  let output = "";
  for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", (text) => (output += text));
  const status = await new Promise((done) => child.on("close", done));
  assert.equal(status, 0, output);
  return output;
}

function assertWaits(slug: string, events = 1) {
  assert.deepEqual(attempts(slug), []);
  assert.equal(model.prompts[slug], undefined);
  assert.equal(unsettled(slug), events);
  assert.deepEqual(order(slug), { state: "open", reason: null });
}

test("an order waits until every dependency has merged", options, async () => {
  const first = create("first");
  const second = create("second");
  const waiter = create("waiter", [second, first]);
  const waits = () => withDb((db) => waitsFor(db, waiter));

  assert.match(await wake("waiter"), /t\/waiter waits for t\/second \(open\), t\/first \(open\)/);
  assert.deepEqual(waits(), [
    { order: second, slug: "second", title: "second", state: "open", reason: null },
    { order: first, slug: "first", title: "first", state: "open", reason: null },
  ]);
  assertWaits("waiter");

  withDb((db) => setMerged(db, second, "c"));
  await wake("waiter");
  assert.deepEqual(waits().map((w) => w.slug), ["first"]);
  assertWaits("waiter");

  withDb((db) => blockOrder(db, first, "stuck"));
  await wake("waiter");
  assert.deepEqual(waits().map((w) => w.state), ["blocked"]);
  assertWaits("waiter");

  withDb((db) => db.prepare("UPDATE orders SET state = 'cancelled' WHERE order_id = ?").run(first));
  await wake("waiter");
  assert.deepEqual(waits().map((w) => w.state), ["cancelled"]);
  assertWaits("waiter");
});

test("a reply to a waiting order starts nothing", options, async () => {
  create("told", [createSettled("unmerged")]);
  writeFileSync(join(root, "go"), "Go on.");
  const said = churn(["say", "t/told", "--text-file", join(root, "go")]);
  assert.equal(said.status, 0, said.stderr);
  await drained("main.ts wake-run t/told$");
  await wake("told");
  assertWaits("told", 2);
});

test("an independent order starts while another order's worker is running", options, async () => {
  writeFileSync(hold, "");
  try {
    const busy = create("busy");
    await wake("busy");
    assert.equal(running("busy"), 1);
    create("behind", [busy]);
    create("apart");
    await wake("behind");
    await wake("apart");
    assertWaits("behind");
    assert.deepEqual(attempts("apart"), [{ attempt_id: "apart/implementer/1" }]);
    assert.equal(running("busy"), 1);
  } finally {
    rmSync(hold);
  }
  for (const slug of ["busy", "apart"]) {
    await until(() => !running(slug) && !pending(`t/${slug}`) && !waking(`t/${slug}`), `${slug} to settle`);
  }
});

/** Until the order's only attempt has ended and the foreman is done with its events. */
const settled = (slug: string) =>
  until(
    // The order of the reads matters: an attempt's end changes its task and adds its event in one step.
    () => attempts(slug).length === 1 && !running(slug) && !pending(`t/${slug}`) && !waking(`t/${slug}`),
    `${slug} to settle`,
  );
const wakeLogged = (slug: string) => existsSync(join(PROJECT_STATE_DIR, "orders", slug, "wake.log"));

/** `churn merge`, until it has landed. Returns the commit. */
async function merge(slug: string): Promise<string> {
  const result = churn(["merge", `t/${slug}`]);
  assert.equal(result.status, 0, result.stderr);
  await until(() => !merging(`t/${slug}`), `the merge of ${slug}`);
  assert.equal(order(slug).state, "merged", order(slug).reason);
  return rows("SELECT merged_commit FROM orders WHERE slug = ?", slug)[0].merged_commit;
}

const assertContains = (slug: string, commit: string) =>
  git(`${repo}.churn-${slug}`, "merge-base", "--is-ancestor", commit, "HEAD");

test("an order starts by itself once the one it depends on has merged", options, async () => {
  const base = create("base");
  create("next", [base]);
  await wake("base");
  await settled("base");
  assertWaits("next");
  assert.equal(wakeLogged("next"), false);

  const commit = await merge("base");
  await settled("next");

  assert.deepEqual(attempts("next"), [{ attempt_id: "next/implementer/1" }]);
  assertContains("next", commit);
});

test("an order with two dependencies starts once, after the second merge", options, async () => {
  const left = create("left");
  const right = create("right");
  create("both", [left, right]);
  for (const slug of ["left", "right"]) {
    await wake(slug);
    await settled(slug);
  }

  const first = await merge("left");
  assertWaits("both");
  assert.equal(wakeLogged("both"), false);
  const second = await merge("right");
  await settled("both");

  assert.deepEqual(attempts("both"), [{ attempt_id: "both/implementer/1" }]);
  assertContains("both", first);
  assertContains("both", second);
});

test("churn reconcile starts an order whose wake after the merge was lost", options, async () => {
  const gone = createSettled("gone");
  create("stranded", [gone]);

  assert.equal(churn(["reconcile"]).status, 0);
  assert.equal(wakeLogged("stranded"), false);
  assertWaits("stranded");

  withDb((db) => setMerged(db, gone, "c"));
  assert.equal(churn(["reconcile"]).status, 0);
  await settled("stranded");
  assert.deepEqual(attempts("stranded"), [{ attempt_id: "stranded/implementer/1" }]);
});

test("churn reconcile does not wake an order that a wake is at work on", options, async () => {
  const done = create("done");
  create("slow", [done]);
  let answer = () => {};
  const held = new Promise<void>((resolve) => (answer = resolve));
  model.scripts.slow = async (prompt) => {
    await held;
    return startsOne("slow")(prompt);
  };
  withDb((db) => setMerged(db, done, "c"));
  try {
    assert.equal(churn(["reconcile"]).status, 0);
    await until(() => model.prompts.slow, "the foreman to be asked");
    for (let n = 0; n < 3; n++) assert.equal(churn(["reconcile"]).status, 0);
    const wakes = spawnSync("pgrep", ["-f", "main.ts wake-run t/slow$"], { encoding: "utf8" }).stdout.split("\n").filter(Boolean);
    assert.equal(wakes.length, 1);
  } finally {
    answer();
  }
  await settled("slow");
  assert.equal(model.prompts.slow!.filter((prompt) => prompt.includes("a new work order")).length, 1);
  assert.deepEqual(attempts("slow"), [{ attempt_id: "slow/implementer/1" }]);
});

test("churn roster names what each order still waits for", () => {
  const open = createSettled("roster-open");
  const stuck = create("roster-stuck");
  create("roster-waiter", [open, stuck]);
  withDb((db) => blockOrder(db, stuck, "stuck"));
  const waitsOf = (slug: string) =>
    JSON.parse(churn(["roster", "--json"]).stdout).repos[0].orders.find((o: { slug: string }) => o.slug === slug).waitsFor;
  const blocked = { order: stuck, slug: "roster-stuck", title: "roster-stuck", state: "blocked", reason: null };

  assert.deepEqual(waitsOf("roster-waiter"), [
    { order: open, slug: "roster-open", title: "roster-open", state: "open", reason: null },
    blocked,
  ]);
  assert.deepEqual(waitsOf("roster-open"), []);

  withDb((db) => setMerged(db, open, "c"));
  assert.deepEqual(waitsOf("roster-waiter"), [blocked]);
});

// This leaves `late` released, so it comes after the last test that runs churn: a reconcile would wake it, and the wake
// would outlive the tests and write into the directory that they delete.
test("a merge moves the updated time of the orders that waited for it", () => {
  const dependency = create("early");
  create("late", [dependency]);
  withDb((db) => db.prepare("UPDATE orders SET updated_at = 'before' WHERE slug = 'late'").run());

  withDb((db) => setMerged(db, dependency, "c"));

  const [early, late] = ["early", "late"].map((slug) => rows("SELECT updated_at FROM orders WHERE slug = ?", slug)[0]);
  assert.equal(late.updated_at, early.updated_at);
});

test("an unknown dependency leaves no order behind", () => {
  assert.throws(() => create("orphan", ["t/none"]), /FOREIGN KEY/);
  assert.equal(order("orphan"), undefined);
  assert.deepEqual(rows("SELECT 1 FROM events WHERE order_id = 't/orphan'"), []);
});

/** The rows with only the columns of `like`, so a column that a later migration adds changes nothing. */
const pick = (from: Record<string, unknown>[], like: object) =>
  from.map((row) => Object.fromEntries(Object.keys(like).map((column) => [column, row[column]])));

test("a file at schema version 6 keeps its rows", () => {
  const path = join(root, "six.sqlite");
  const old = new DatabaseSync(path);
  for (const migration of migrations.slice(0, 6)) old.exec(migration);
  old.exec(`CREATE TABLE schema_version (version INTEGER NOT NULL); INSERT INTO schema_version VALUES (6);
    INSERT INTO orders (order_id, factory, repo, slug, title, goal, state, branch, definition_hash, created_at, updated_at)
      VALUES ('t/o', 't', '/repo', 'o', 'o', 'g', 'open', 'churn/o', 'h', 'at', 'at');
    INSERT INTO events (event_id, order_id, kind, payload, created_at) VALUES ('a', 't/o', 'input', '{}', 'at');
    INSERT INTO requests VALUES ('r', '/repo', 'x', 'asked', NULL, 1, 'at', 'at');`);
  const rowsOf = (from: DatabaseSync) =>
    ["orders", "events", "requests"].map((table) => from.prepare(`SELECT * FROM ${table}`).all().map((row) => ({ ...row })));
  const before = rowsOf(old);
  old.close();
  const addedToOrders = {
    owner_released: 0, kind: null, need: null, files: null, lead_pid: null, owner_action: null, lead_wait_cancelled: 0,
    home_commit: null, landed_home_commit: null, block_cause: null, lane: null,
  };
  const addedToRequests = { origin: "owner", lane: null, runner_started: null, assume_defaults: 0, taken_defaults: "[]" };

  const db = openDb(path);
  const after = rowsOf(db);
  before.forEach((old, n) => assert.deepEqual(pick(after[n]!, old[0]!), old));
  assert.deepEqual(pick(after[0]!, addedToOrders), before[0]!.map(() => addedToOrders));
  assert.deepEqual(pick(after[2]!, addedToRequests), before[2]!.map(() => addedToRequests));
  assert.deepEqual(db.prepare("SELECT * FROM order_dependencies").all(), []);
  db.close();
});
