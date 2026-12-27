// The lead is asked again when an order merges or blocks: the real pi against a fake model, with stub workers in real
// hc terminals. The tests share one queue, so an order that one leaves unfinished is in the digest of the next.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { addInput, addTask, claimTask, createOrder, openDb, setLeadWaits, settleEvent, waitsFor } from "../src/db.ts";
import { cli, HOME, makeRepo, PROJECT_STATE_DIR, repo, root, CHURN_STATE_DIR, churn, until } from "./env.ts";
import { type Call, fakeModel, withoutPi } from "./fake.ts";
import { foremanFactory } from "./foreman-factory.ts";

makeRepo({
  ...foremanFactory(),
  ".factory/workers/lead/worker.md": `---
description: The lead of the test factory.
harness:
  type: pi
  model: fake/fake
---
You are the lead of the test factory.
`,
});
const model = await fakeModel(CHURN_STATE_DIR!, HOME!);
const options = { skip: withoutPi, timeout: 120_000 };

/** How often the lead has been asked. Its prompts name no work order, so they are under the slug "". */
const asked = () => model.prompts[""]?.length ?? 0;

/** The lead's answer: an entry for every order it was asked about. */
function answer(prompt: string, waits: Record<string, string[]> = {}): Call[] {
  const ids = prompt.split("\n").at(-1)!.replace("Answer for these orders: ", "").split(", ");
  return [["set_waits", { orders: ids.map((order) => ({ order, waitsFor: waits[order] ?? [], reason: "A test." })) }]];
}

// Each worker also writes a file of its own, so that every order has a commit to merge.
const briefOf = (slug: string) => `Do it.\n\nstub:\nwrite fixed yes\nwrite ${slug} yes\nsay Did it.\\nOUTCOME: done`;
const startsOne = (slug: string) => (prompt: string): Call[] =>
  prompt.includes("a new work order")
    ? [["add_task", { role: "implementer", brief: briefOf(slug) }], ["start_attempt", { task: 1 }]]
    : [];
const blocks = (): Call[] => [["block", { reason: "Stuck." }]];

function withDb<T>(run: (db: ReturnType<typeof openDb>) => T): T {
  const db = openDb(join(PROJECT_STATE_DIR, "churn.sqlite"));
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

const processes = (pattern: string) => spawnSync("pgrep", ["-f", pattern]).status === 0;
const waking = (slug: string) => processes(`main.ts wake-run t/${slug}$`);
const merging = (slug: string) => processes(`main.ts merge-run t/${slug}$`);
// Every slug here starts with "rr-", which keeps the processes of other test files out.
const idle = () =>
  until(
    () =>
      !processes("main.ts wake-run t/rr-") &&
      !processes("main.ts merge-run t/rr-") &&
      !processes(`main.ts lead-run --again ${repo}$`),
    "the wakes, merges and lead runs to end",
  );

/** An order whose foreman would start a worker, if it were asked. */
function create(slug: string, dependsOn?: string[]) {
  model.scripts[slug] = startsOne(slug);
  return withDb((db) =>
    createOrder(db, {
      factory: "t", repo, slug, title: slug, goal: `The goal of ${slug}.`, direct: true, definitionHash: "h", dependsOn,
    }),
  );
}

const leadWaits = (...waits: [order: string, waitsFor: string][]) =>
  withDb((db) =>
    setLeadWaits(db, repo, waits.map(([order, on]) => ({ order, waitsFor: [on], reason: "A test." }))),
  );

/** `churn wake-run`, without blocking this process, which serves the model. */
async function wake(slug: string): Promise<string> {
  const child = spawn(process.execPath, [cli, "wake-run",`t/${slug}`], { cwd: repo });
  let output = "";
  for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", (text) => (output += text));
  const status = await new Promise((done) => child.on("close", done));
  assert.equal(status, 0, output);
  return output;
}

/** Until the order's only attempt has ended and the foreman is done with its events. */
const settled = (slug: string) =>
  until(
    // The order of the reads matters: an attempt's end changes its task and adds its event in one step.
    () => attempts(slug).length === 1 && !running(slug) && unsettled(slug) === 0 && !waking(slug),
    `${slug} to settle`,
  );

/** `churn merge`, until it has landed. */
async function merge(slug: string) {
  const result = churn(["merge", `t/${slug}`]);
  assert.equal(result.status, 0, result.stderr);
  await until(() => !merging(slug), `the merge of ${slug}`);
  assert.equal(order(slug).state, "merged", order(slug).reason);
}

/** Creates an order and lets its worker finish. */
async function finish(slug: string) {
  create(slug);
  await wake(slug);
  await settled(slug);
}

// First, because it needs a queue with no order that has not started.
test("with only started orders left, a merge and a block ask the lead nothing", options, async () => {
  for (const slug of ["rr-landed", "rr-stopped", "rr-left"]) await finish(slug);

  await merge("rr-landed");
  model.scripts["rr-stopped"] = blocks;
  withDb((db) => addInput(db, "t/rr-stopped", "Stop."));
  await wake("rr-stopped");
  await idle();

  assert.equal(order("rr-stopped").state, "blocked");
  assert.equal(asked(), 0);
  assert.equal(existsSync(join(PROJECT_STATE_DIR, "lead", "lead.log")), false);
});

test("a merge asks the lead once, and starts what it released before the lead answers", options, async () => {
  await finish("rr-base");
  const other = create("rr-other").orderId;
  const follower = create("rr-follower").orderId;
  const freed = create("rr-freed").orderId;
  const queued = create("rr-queued");
  leadWaits([follower, "t/rr-base"], [freed, other], [queued.orderId, other]);
  withDb((db) => {
    addTask(db, queued.orderId, { role: "implementer", brief: briefOf("rr-queued"), checks: ["fixed"] });
    const claim = claimTask(db, {
      orderId: queued.orderId, n: 1, eventId: queued.eventId, starterPid: process.pid, attempts: 2, workers: 100,
      minutes: { implementer: 1 }, lastRunDir: () => 0, runDir: (id) => join(root, id),
    });
    assert.deepEqual(claim, { queued: true });
    settleEvent(db, queued.eventId);
  });

  const before = asked();
  let release!: () => void;
  const held = new Promise<void>((done) => (release = done));
  model.scripts[""] = async (prompt) => {
    await held;
    return answer(prompt);
  };
  try {
    await merge("rr-base");
    await until(() => asked() === before + 1, "the lead to be asked");
    await settled("rr-follower");
    assert.deepEqual([attempts("rr-freed"), attempts("rr-queued")], [[], []]);
  } finally {
    release();
  }
  for (const slug of ["rr-freed", "rr-queued", "rr-other"]) await settled(slug);
  await idle();

  assert.equal(order("rr-other").state, "open");
  assert.equal(asked(), before + 1);
});

test("a block asks the lead once, and an order that waited for the blocked one starts", options, async () => {
  model.scripts[""] = (prompt) => answer(prompt);
  const ways = {
    tool: blocks,
    idle: (): Call[] => [],
    failed: () => "fail" as const,
  };
  for (const [way, script] of Object.entries(ways)) {
    const blocker = create(`rr-${way}`).orderId;
    const waiter = create(`rr-after-${way}`).orderId;
    model.scripts[`rr-${way}`] = script;
    leadWaits([waiter, blocker]);
    const before = asked();

    await wake(`rr-${way}`);
    await settled(`rr-after-${way}`);
    await idle();

    assert.equal(order(`rr-${way}`).state, "blocked", way);
    assert.equal(asked(), before + 1, way);
  }
  assert.match(order("rr-tool").reason, /Stuck/);
  assert.match(order("rr-idle").reason, /foreman took no action/);
  assert.match(order("rr-failed").reason, /foreman failed/);
});

test("a merge that fails asks the lead once, and not again for the order it left blocked", options, async () => {
  model.scripts[""] = (prompt) => answer(prompt);
  await finish("rr-dirty");
  const waiter = create("rr-after-dirty").orderId;
  leadWaits([waiter, "t/rr-dirty"]);
  writeFileSync(join(`${repo}.churn-rr-dirty`, "uncommitted"), "x");
  const failMerge = async () => {
    const result = churn(["merge", "t/rr-dirty"]);
    assert.equal(result.status, 0, result.stderr);
    await until(() => !merging("rr-dirty"), "the merge of rr-dirty");
  };
  const before = asked();

  await failMerge();
  await settled("rr-after-dirty");
  await idle();
  assert.equal(order("rr-dirty").state, "blocked");
  assert.match(order("rr-dirty").reason, /uncommitted changes/);
  assert.equal(asked(), before + 1);

  // An unstarted order, so that the lead would have something to order.
  create("rr-unstarted");
  await failMerge();
  await idle();
  assert.match(order("rr-dirty").reason, /uncommitted changes/);
  assert.equal(asked(), before + 1);
  withDb((db) => db.prepare("UPDATE orders SET state = 'cancelled' WHERE slug = 'rr-unstarted'").run());
});

test("a lead that fails drops its own waits and keeps the slice waits", options, async () => {
  model.scripts[""] = () => "fail";
  const blocker = create("rr-broken").orderId;
  const earlier = create("rr-earlier").orderId;
  const slice = create("rr-slice", [blocker]).orderId;
  leadWaits([earlier, blocker]);
  model.scripts["rr-broken"] = blocks;

  await wake("rr-broken");
  await settled("rr-earlier");
  await idle();

  assert.deepEqual(attempts("rr-slice"), []);
  assert.deepEqual(withDb((db) => waitsFor(db, slice).map((wait) => [wait.order, wait.reason])), [[blocker, null]]);
  assert.match(readFileSync(join(PROJECT_STATE_DIR, "lead", "lead.log"), "utf8"), /fake model error/);
});
