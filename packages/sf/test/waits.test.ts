// Work orders that wait for others: the real pi against a fake model, with stub workers in real hc terminals.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { blockOrder, createOrder, migrations, openDb, setMerged, waitsFor } from "../src/db.ts";
import { cli, HOME, makeRepo, repo, root, SF_STATE_DIR, sf, until } from "./env.ts";
import { type Call, fakeModel, withoutPi } from "./fake.ts";
import { foremanFactory } from "./foreman-factory.ts";

const files = foremanFactory();
// The check waits while this file exists, which keeps a worker running.
const hold = join(root, "hold");
files[".factory/factory.yaml"] = files[".factory/factory.yaml"]!
  .replace('fixed: { run: "', `fixed: { run: "while test -e ${hold}; do sleep 0.1; done; `);
makeRepo(files);
const model = await fakeModel(SF_STATE_DIR!, HOME!);
const options = { skip: withoutPi, timeout: 120_000 };

const brief = "Do it.\n\nstub:\nwrite fixed yes\nsay Did it.\\nOUTCOME: done";
const startsOne = (prompt: string): Call[] =>
  prompt.includes("a new work order")
    ? [["add_task", { role: "implementer", brief }], ["start_attempt", { task: 1 }]]
    : [];

const dbPath = join(SF_STATE_DIR!, "sf.sqlite");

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
const waking = (slug: string) => spawnSync("pgrep", ["-f", `main.ts wake t/${slug}$`]).status === 0;

/** An order whose foreman would start a worker, if it were asked. */
function create(slug: string, dependsOn?: string[]) {
  model.scripts[slug] = startsOne;
  return withDb((db) =>
    createOrder(db, {
      factory: "t", repo, slug, title: slug, goal: `The goal of ${slug}.`, direct: true, definitionHash: "h", dependsOn,
    }),
  ).orderId;
}

/** `sf wake`, without blocking this process, which serves the model. */
async function wake(slug: string): Promise<string> {
  const child = spawn(process.execPath, [cli, "wake", `t/${slug}`], { cwd: repo });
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
    { order: second, slug: "second", title: "second", state: "open" },
    { order: first, slug: "first", title: "first", state: "open" },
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
  create("told", [create("unmerged")]);
  writeFileSync(join(root, "go"), "Go on.");
  const said = sf(["say", "t/told", "--text-file", join(root, "go")]);
  assert.equal(said.status, 0, said.stderr);
  await until(() => !waking("told"), "the wake of told");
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
    await until(() => !running(slug) && unsettled(slug) === 0 && !waking(slug), `${slug} to settle`);
  }
});

test("an unknown dependency leaves no order behind", () => {
  assert.throws(() => create("orphan", ["t/none"]), /FOREIGN KEY/);
  assert.equal(order("orphan"), undefined);
  assert.deepEqual(rows("SELECT 1 FROM events WHERE order_id = 't/orphan'"), []);
});

test("a file at schema version 6 keeps its rows", () => {
  const path = join(root, "six.sqlite");
  const old = new DatabaseSync(path);
  for (const migration of migrations.slice(0, 6)) old.exec(migration);
  old.exec(`CREATE TABLE schema_version (version INTEGER NOT NULL); INSERT INTO schema_version VALUES (6);
    INSERT INTO orders (order_id, factory, repo, slug, title, goal, state, branch, definition_hash, created_at, updated_at)
      VALUES ('t/o', 't', '/repo', 'o', 'o', 'g', 'open', 'sf/o', 'h', 'at', 'at');
    INSERT INTO events (event_id, order_id, kind, payload, created_at) VALUES ('a', 't/o', 'input', '{}', 'at');
    INSERT INTO requests VALUES ('r', '/repo', 'x', 'asked', NULL, 1, 'at', 'at');`);
  const rowsOf = (from: DatabaseSync) =>
    ["orders", "events", "requests"].map((table) => from.prepare(`SELECT * FROM ${table}`).all().map((row) => ({ ...row })));
  const before = rowsOf(old);
  old.close();

  const db = openDb(path);
  assert.deepEqual(rowsOf(db), before);
  assert.deepEqual(db.prepare("SELECT * FROM order_dependencies").all(), []);
  db.close();
});
