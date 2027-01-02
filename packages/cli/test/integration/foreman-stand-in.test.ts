import { churn, cli, HOME, makeRepo, PROJECT_STATE_DIR, repo, root, CHURN_STATE_DIR, TEST_LIMIT_MS, until, WAIT_LIMIT_MS } from "../env.ts";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { createOrder, openDb } from "../../src/db.ts";
import { testForemanPi, writeShim } from "../../src/start.ts";
import { fakeModel, withoutPi } from "../fake.ts";
import { foremanFactory } from "../foreman-factory.ts";
import { waking } from "../wait-state.ts";

makeRepo(foremanFactory());
const model = await fakeModel(CHURN_STATE_DIR!, HOME!);
const options = { timeout: TEST_LIMIT_MS };

function rows(sql: string, ...values: string[]): any[] {
  const db = new DatabaseSync(join(PROJECT_STATE_DIR, "churn.sqlite"), { readOnly: true, timeout: WAIT_LIMIT_MS });
  try {
    return db.prepare(sql).all(...values).map((row) => ({ ...row }));
  } finally {
    db.close();
  }
}
const order = (slug: string) => rows("SELECT state, reason FROM orders WHERE slug = ?", slug)[0];
const blocked = (slug: string) =>
  until(() => order(slug).state === "blocked" && !waking(`t/${slug}`), `${slug} to block`);

/** A file that says so when it is run. */
function marker(name: string) {
  const path = join(root, name);
  const ran = `${path}.ran`;
  writeFileSync(path, `#!/bin/sh\ntouch '${ran}'\nexit 1\n`, { mode: 0o700 });
  return { path, ran };
}

function handIn(slug: string, env: Record<string, string> = {}) {
  const goal = join(root, `${slug}.goal`);
  writeFileSync(goal, "The goal.\n");
  const result = churn(["order", "--title", slug, "--goal-file", goal, "--direct"], env);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

test("an isolated wake runs a scripted real tool, and the decision is recorded", options, async () => {
  model.scripts.asks = () => [["block", { reason: "Which way?" }]];
  const { event } = handIn("asks");
  await blocked("asks");

  assert.equal(order("asks").reason, "Which way?");
  assert.deepEqual(rows("SELECT tool, model, args, is_error FROM decisions WHERE event_id = ?", event), [
    { tool: "block", model: "fake/fake", args: '{"reason":"Which way?"}', is_error: 0 },
  ]);
  const sessions = join(PROJECT_STATE_DIR, "orders/asks/foreman/sessions");
  const [invocationId, ...others] = readdirSync(sessions);
  assert.deepEqual(others, []);
  assert.match(invocationId!, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.deepEqual(readdirSync(join(sessions, invocationId!)), [`${invocationId}.stand-in.json`]);
});

const piRuns = (slug: string) =>
  rows(
    `SELECT kind, request_id, model, model_calls, input_tokens, cache_read_tokens, cache_creation_tokens, output_tokens,
       cache_creation_5m_tokens, cache_creation_1h_tokens FROM pi_runs WHERE order_id = ?`,
    `t/${slug}`,
  );
const foremanRun = {
  kind: "foreman", request_id: null, cache_creation_tokens: 0, cache_creation_5m_tokens: null,
  cache_creation_1h_tokens: null,
};

test("a foreman run with a tool call leaves one row with the usage of both its replies", () => {
  assert.deepEqual(piRuns("asks"), [
    { ...foremanRun, model: "fake", model_calls: 2, input_tokens: 120, cache_read_tokens: 80, output_tokens: 20 },
  ]);
});

const notes = (slug: string) =>
  rows("SELECT role, run_id, note FROM feedback_notes WHERE order_id = ?", `t/${slug}`);
const decided = (event: string) => rows("SELECT tool FROM decisions WHERE event_id = ?", event).map(({ tool }) => tool);

test("feedback is stored with its run and is no decision", options, async () => {
  model.scripts.noted = () => [
    ["feedback", { text: "WISH: qzfirst-foreman-note" }],
    ["feedback", { text: "WISH: qzsecond-foreman-note" }],
    ["block", { reason: "Which way?" }],
  ];
  const { event } = handIn("noted");
  await blocked("noted");

  const [run, ...others] = rows("SELECT run_id FROM pi_runs WHERE order_id = ?", "t/noted");
  assert.deepEqual(others, []);
  assert.deepEqual(notes("noted"), [{ role: "foreman", run_id: run.run_id, note: "WISH: qzsecond-foreman-note" }]);
  assert.deepEqual(decided(event), ["block"]);
});

test("feedback reaches neither the history nor a later wake", options, async () => {
  model.scripts.again = () => [["feedback", { text: "WISH: qzagain-note" }], ["block", { reason: "Which way?" }]];
  handIn("again");
  await blocked("again");

  model.scripts.again = () => [["block", { reason: "Still which way?" }]];
  const asked = model.bodies.length;
  const answer = join(root, "again.answer");
  writeFileSync(answer, "That way.\n");
  const said = churn(["say", "t/again", "--text-file", answer]);
  assert.equal(said.status, 0, said.stderr);
  await until(() => order("again").reason === "Still which way?" && !waking("t/again"), "again to block again");

  assert.ok(model.bodies.length > asked);
  assert.deepEqual(model.bodies.slice(asked).filter((body) => body.includes("qzagain")), []);
});

test("refused feedback leaves no note and no decision", options, async () => {
  model.scripts.unlabelled = () => [["feedback", { text: "no label" }], ["block", { reason: "Which way?" }]];
  const { event } = handIn("unlabelled");
  await blocked("unlabelled");

  assert.deepEqual(notes("unlabelled"), []);
  assert.deepEqual(decided(event), ["block"]);
});

test("a wake with only feedback still took no action", options, async () => {
  model.scripts.idle = () => [["feedback", { text: "WISH: qzidle-note" }]];
  const { event } = handIn("idle");
  await blocked("idle");

  assert.match(order("idle").reason, /^foreman took no action: /);
  assert.deepEqual(decided(event), []);
  assert.equal(notes("idle").length, 1);
});

test("a model error blocks the order as a failed foreman", options, async () => {
  model.scripts.broken = () => "fail";
  handIn("broken");
  await blocked("broken");
  assert.match(order("broken").reason, /^foreman failed: .*fake model error/);
  assert.deepEqual(piRuns("broken"), [
    { ...foremanRun, model: null, model_calls: 0, input_tokens: 0, cache_read_tokens: 0, output_tokens: 0 },
  ]);
});

test("the foreman does not run what CHURN_PI names", options, async () => {
  const other = marker("churn-pi");
  model.scripts.named = () => [["block", { reason: "Stand-in." }]];
  handIn("named", { CHURN_PI: other.path });
  await blocked("named");
  assert.equal(order("named").reason, "Stand-in.");
  assert.equal(existsSync(other.ran), false);
});

test("a wake outside a test ignores the stand-in variable", options, async () => {
  const other = marker("test-pi");
  const db = openDb(join(PROJECT_STATE_DIR, "churn.sqlite"));
  createOrder(db, { factory: "t", repo, slug: "outside", title: "outside", goal: "g", direct: true, definitionHash: "h" });
  db.close();

  const { NODE_TEST_CONTEXT: _, ...env } = process.env;
  const asked = model.bodies.length;
  // It runs pi, which has only the fake model to pay. Not `spawnSync`, which would stop the fake model from answering.
  const child = spawn(process.execPath, [cli, "wake-run", "t/outside"], {
    cwd: repo,
    env: { ...env, CHURN_TEST_FOREMAN_PI: other.path },
    stdio: "inherit",
    timeout: WAIT_LIMIT_MS,
  });
  assert.equal((await once(child, "close"))[0], 0);
  assert.equal(existsSync(other.ran), false);
  if (!withoutPi) assert.ok(model.bodies.length > asked);
});

test("testForemanPi names the stand-in only for a test that is kept apart", () => {
  const apart = {
    CHURN_TEST_FOREMAN_PI: "stand-in",
    NODE_TEST_CONTEXT: "child",
    HC_SESSION: "s",
    CHURN_STATE_DIR: join(root, "state"),
    CHURN_CONFIG_DIR: join(root, "not-made-yet", "config"),
  };
  assert.equal(testForemanPi(apart), "stand-in");

  const away = join(root, "away");
  symlinkSync("/usr", away);
  for (const change of [
    { CHURN_TEST_FOREMAN_PI: undefined },
    { NODE_TEST_CONTEXT: undefined },
    { HC_SESSION: undefined },
    { CHURN_STATE_DIR: undefined },
    { CHURN_STATE_DIR: "/usr/state" },
    { CHURN_STATE_DIR: "/tmp/../usr/state" },
    { CHURN_CONFIG_DIR: "/usr/config" },
    { CHURN_CONFIG_DIR: join(away, "config") },
  ]) {
    assert.equal(testForemanPi({ ...apart, ...change }), undefined, JSON.stringify(change));
  }
});

test("the shim carries the stand-in only for a test that is kept apart", (t) => {
  const path = join(root, "shim");
  const shim = () => (writeShim(path), readFileSync(path, "utf8"));
  assert.match(shim(), /^export CHURN_TEST_FOREMAN_PI=/m);
  assert.match(shim(), /^export NODE_TEST_CONTEXT=/m);

  const session = process.env.HC_SESSION!;
  t.after(() => void (process.env.HC_SESSION = session));
  delete process.env.HC_SESSION;
  assert.doesNotMatch(shim(), /CHURN_TEST_FOREMAN_PI|NODE_TEST_CONTEXT/);
});
