// How the database admits a start against a ready verdict on the allowance, and then the whole policy end to end: the
// stand-in foreman against a fake model, and a stand-in `claude` as both the usage probe and the worker.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import type { CodexWindow } from "@churn/contracts";
import { statePaths } from "@churn/journal";
import { evaluateCodexMeter } from "../../src/codex-meter.ts";
import {
  addTask, claimAttempt, claimTask, createOrder, type Db, lock, markStopped, migrations, openDb, orderById, orderHistory,
  putBack, recheckClaim, rosterRows, setTerminal, type StartAllowance,
} from "../../src/db.ts";
import foreman, { type ForemanContext } from "../../src/foreman.ts";
import { rosterOf } from "../../src/roster.ts";
import { type Factory, loadFactory } from "../../src/start.ts";
import { eligibleStarts, startAllowances } from "../../src/worker-allowance.ts";
import {
  finished, HOME, json, makeRepo, PROJECT_STATE_DIR, repo, root, CHURN_CONFIG_DIR, CHURN_STATE_DIR, churn, start, started, terminals,
  TEST_LIMIT_MS, until, worker,
} from "../env.ts";
import { fakeModel } from "../fake.ts";
import { codexHome, fake, installFakeCodex } from "../fake-codex.ts";
import { foremanFactory } from "../foreman-factory.ts";
import { pending, waking } from "../wait-state.ts";

// Before the first test: the tests made before an `await` can all end during it, and then the root is removed.
const model = await fakeModel(CHURN_STATE_DIR!, HOME!);

const open: StartAllowance = { key: "k", level: "open", reason: "" };
const slow: StartAllowance = { key: "k", level: "slow", reason: "the allowance is slow" };
const hold: StartAllowance = { key: "k", level: "hold", reason: "the allowance is spent" };

const rows = (db: Db, sql: string) => db.prepare(sql).all().map((row) => ({ ...row }));
const queue = (db: Db) => rows(db, "SELECT order_id, n, note, event_id, queued_at, allowance_key FROM queued_starts");

/** An order with one task, and a way to claim it. */
function order(db: Db, slug: string, factory = "t") {
  const { orderId, eventId } = createOrder(db, {
    factory, repo: `/${factory}`, slug, title: "a title", goal: "a goal", direct: true, definitionHash: "h",
  });
  addTask(db, orderId, { role: "implementer", brief: "a brief", checks: [] });
  const claim = (allowance?: StartAllowance, more: { fromQueue?: boolean; workers?: number } = {}) =>
    claimTask(db, {
      orderId, n: 1, note: "a note", eventId, starterPid: process.pid, attempts: 1, workers: 9, ...more,
      minutes: { implementer: 1 }, lastRunDir: () => 0, runDir: (id) => join(root, id),
      allowance: allowance && { implementer: allowance },
    });
  const claimed = (allowance?: StartAllowance) => {
    const result = claim(allowance);
    assert.ok("attemptId" in result, JSON.stringify(result));
    return result.attemptId;
  };
  return { orderId, eventId, claim, claimed };
}

const manual = (db: Db, slug: string, allowance: StartAllowance) =>
  claimAttempt(db, {
    factory: "t", repo: "/t", slug, title: "a title", goal: "a goal", definitionHash: "h", role: "implementer",
    checks: [], minutes: 1, lastRunDir: 0, runDir: (id) => join(root, id), allowance,
  });

test("hold and slow queue a claim, and say why", () => {
  const db = openDb(join(root, "queue.sqlite"));
  const held = order(db, "held");
  assert.deepEqual(held.claim(hold), { queued: true, why: hold.reason });
  // Slow lets the only task run.
  order(db, "first").claimed(slow);
  const second = order(db, "second");
  assert.deepEqual(second.claim(slow), { queued: true, why: slow.reason });
  assert.deepEqual(queue(db).map((row) => row.allowance_key), ["k", "k"]);
  db.close();
});

test("a claim again changes only the key of a queued start", () => {
  const db = openDb(join(root, "again.sqlite"));
  const { claim } = order(db, "again");
  assert.deepEqual(claim(undefined, { workers: 0 }), { queued: true });
  const [before] = queue(db);
  assert.equal(before!.allowance_key, null);
  assert.deepEqual(claim(hold, { fromQueue: true }), { queued: true, why: hold.reason });
  assert.deepEqual(queue(db), [{ ...before, allowance_key: "k" }]);
  db.close();
});

test("a direct claim that the allowance refuses leaves nothing behind", () => {
  const db = openDb(join(root, "direct.sqlite"));
  assert.throws(() => manual(db, "held", hold), /allowance is spent/);
  order(db, "busy").claimed();
  const before = ["orders", "tasks", "attempts"].map((table) => rows(db, `SELECT * FROM ${table}`));
  assert.throws(() => manual(db, "slowed", slow), /allowance is slow/);
  assert.deepEqual(["orders", "tasks", "attempts"].map((table) => rows(db, `SELECT * FROM ${table}`)), before);
  db.close();
});

test("an ungated role starts while others run, and queues under 'none'", () => {
  const db = openDb(join(root, "ungated.sqlite"));
  const ungated: StartAllowance = { key: "none", level: "open", reason: "" };
  order(db, "busy").claimed();
  order(db, "free").claimed(ungated);
  assert.deepEqual(order(db, "full").claim(ungated, { workers: 0 }), { queued: true });
  assert.deepEqual(queue(db).map((row) => row.allowance_key), ["none"]);
  db.close();
});

test("slow counts only the tasks of its own factory", () => {
  const db = openDb(join(root, "shared.sqlite"));
  order(db, "other", "u").claimed();
  order(db, "mine").claimed(slow);
  db.close();
});

test("a claim that is put back starts again for the same event, without using an attempt", () => {
  const db = openDb(join(root, "back.sqlite"));
  const { orderId, eventId, claim, claimed } = order(db, "back");
  claim(undefined, { workers: 0 });
  db.exec("UPDATE queued_starts SET queued_at = 'first'");
  const taken = claim(open, { fromQueue: true });
  assert.ok("attemptId" in taken);

  assert.equal(recheckClaim(db, taken.attemptId, open), undefined);
  // It does not count against itself.
  assert.equal(recheckClaim(db, taken.attemptId, slow), undefined);
  assert.equal(recheckClaim(db, taken.attemptId, hold), hold.reason);
  assert.equal(putBack(db, taken.attemptId, "again", "k"), false);
  assert.deepEqual(queue(db), [
    { order_id: orderId, n: 1, note: "a note", event_id: eventId, queued_at: "first", allowance_key: "k" },
  ]);
  const [task] = orderHistory(db, orderId).tasks;
  assert.equal(task!.used, 0);
  assert.equal(task!.state, "waiting");

  db.exec("DELETE FROM queued_starts");
  claimed(open);
  db.close();
});

test("a claim that was never queued goes back with the time it started", () => {
  const db = openDb(join(root, "fallback.sqlite"));
  const id = order(db, "fallback").claimed();
  assert.equal(putBack(db, id, "no", null), true);
  const { started_at } = db.prepare("SELECT started_at FROM attempts").get()!;
  assert.deepEqual(queue(db).map((row) => [row.queued_at, row.allowance_key]), [[started_at, null]]);
  db.close();
});

test("a stopped or launched attempt is not put back, and a closed order is not queued", () => {
  const db = openDb(join(root, "guard.sqlite"));
  const stopped = order(db, "stopped").claimed();
  markStopped(db, stopped, "hold");
  const launched = order(db, "launched").claimed();
  setTerminal(db, launched, "term");
  assert.equal(putBack(db, stopped, "no", "k"), false);
  assert.equal(putBack(db, launched, "no", "k"), false);
  assert.deepEqual(rows(db, "SELECT result FROM attempts ORDER BY rowid"), [{ result: "stopped" }, { result: "running" }]);

  const cancelled = order(db, "cancelled");
  const id = cancelled.claimed();
  db.prepare("UPDATE orders SET state = 'cancelled' WHERE order_id = ?").run(cancelled.orderId);
  assert.equal(putBack(db, id, "no", "k"), true);
  assert.deepEqual(queue(db), []);
  db.close();
});

test("a queued start of an older database has no allowance key", () => {
  const path = join(root, "old.sqlite");
  const before = migrations.findIndex((migration) => migration.includes("allowance_key"));
  const old = new DatabaseSync(path);
  for (const migration of migrations.slice(0, before)) old.exec(migration);
  old.exec(`CREATE TABLE schema_version (version INTEGER NOT NULL); INSERT INTO schema_version VALUES (${before});
    INSERT INTO orders (order_id, factory, repo, slug, title, goal, state, branch, definition_hash, created_at, updated_at)
      VALUES ('t/o', 't', '/repo', 'o', 'o', 'g', 'open', 'churn/o', 'h', 'at', 'at');
    INSERT INTO queued_starts (order_id, n, event_id, queued_at) VALUES ('t/o', 1, 'e', 'at');`);
  old.close();

  const db = openDb(path);
  assert.deepEqual(queue(db), [{ order_id: "t/o", n: 1, note: null, event_id: "e", queued_at: "at", allowance_key: null }]);
  db.close();
});

test("at 96% the foreman's start is queued for the allowance, and the order is not blocked", async (t) => {
  // It is also the top and the state directory: `openDb` of the foreman's tools finds `churn.sqlite` in it.
  const state = mkdtempSync(join(root, "foreman-"));

  // A fresh reading, so that nothing asks the provider.
  const readAt = new Date().toISOString();
  const resetsAt = new Date(Date.now() + 3_600_000).toISOString();
  const windows = [
    { window: "session", model: null, usedPercent: 96, resetsAt },
    { window: "weekly_all", model: null, usedPercent: 10, resetsAt },
  ];
  const account = { probe: { startedAt: readAt, endedAt: readAt }, reading: { readAt, windows }, holds: [] };
  writeFileSync(join(state, "allowance.json"), JSON.stringify({ version: 1, claude: { main: account } }));

  const role = (name: string, kind: string, type: string) => ({ name, kind, harness: { type, model: "sonnet" } });
  const factory = {
    definition: {
      account: "main",
      foreman: "foreman",
      roles: {
        foreman: role("foreman", "foreman", "claude-code"),
        lead: role("lead", "lead", "claude-code"),
        implementer: role("implementer", "implement", "claude-code"),
        stubbed: role("stubbed", "implement", "stub"),
      },
    },
    config: { accounts: {}, allowance: { claude: { slowPercent: 80, holdPercent: 95 } } },
  } as unknown as Factory;
  const allowance = await startAllowances(factory, state, state, ["foreman", "lead", "implementer", "stubbed"]);
  assert.deepEqual(Object.keys(allowance), ["implementer", "stubbed"]);
  assert.deepEqual(allowance.stubbed, { key: "none", level: "open", reason: "" });
  assert.deepEqual(Object.keys(allowance.implementer!).sort(), ["key", "level", "reason"]);
  assert.equal(allowance.implementer!.level, "hold");
  assert.ok(allowance.implementer!.reason.includes(`session window, which resets at ${resetsAt}`));

  const db = openDb(join(state, "churn.sqlite"));
  t.after(() => db.close());
  const { orderId, slug, eventId } = createOrder(db, {
    factory: "t", repo: state, slug: "held", title: "Held", goal: "Do it.", direct: true, definitionHash: "h",
  });
  addTask(db, orderId, { role: "implementer", brief: "Do it.", checks: [] });

  const context: ForemanContext = {
    state,
    order: orderId,
    slug,
    event: eventId,
    wakePid: process.pid,
    repo: "/repo",
    run: "run",
    roles: { implementer: { minutes: 5, checks: [] } },
    attempts: 2,
    workers: 1,
    merge: false,
    allowance,
  };
  const earlier = process.env.CHURN_FOREMAN;
  t.after(() => {
    if (earlier === undefined) delete process.env.CHURN_FOREMAN;
    else process.env.CHURN_FOREMAN = earlier;
  });
  process.env.CHURN_FOREMAN = JSON.stringify(context);
  const tools = new Map<string, Parameters<Parameters<typeof foreman>[0]["registerTool"]>[0]>();
  foreman({ registerTool: (tool) => void tools.set(tool.name, tool), on: () => {} });

  const answer = (await tools.get("start_attempt")!.execute("call", { task: 1 })).content[0]!.text;
  assert.match(answer, /resets at .* Do not block the order\. Stop now\./);
  assert.equal(orderById(db, orderId).state, "open");
  assert.deepEqual(queue(db).map((row) => [row.n, row.event_id, row.allowance_key]), [
    [1, eventId, JSON.stringify(["claude", "main", "sonnet"])],
  ]);
  assert.deepEqual(rows(db, "SELECT 1 FROM attempts"), []);
});

// What follows shares one repository, and each test leaves it with nothing queued or running.
const files = foremanFactory();
files[".factory/factory.yaml"] = files[".factory/factory.yaml"]!.replace("attempts: 2\n", "attempts: 2\n    workers: 3\n");
const onClaude = (model: string) => `harness:\n  type: claude-code\n  model: ${model}\n`;
files[".factory/workers/implementer/worker.md"] = worker("custom", onClaude("sonnet"));
files[".factory/workers/planner/worker.md"] = worker("spec", onClaude("opus"));
files[".factory/workers/stubbed/worker.md"] = worker("custom");
files[".factory/workers/sol/worker.md"] = worker("spec", "harness:\n  type: codex\n  model: gpt-6.2-sol\n");
makeRepo(files);
writeFileSync(join(HOME!, ".claude.json"), JSON.stringify({ projects: { [repo]: { hasTrustDialogAccepted: true } } }));
const bin = join(root, "bin");
mkdirSync(bin);
// The Codex stand-in goes on by itself once its session is bound.
installFakeCodex();
writeFileSync(fake("go"), "");
const path = `${bin}:${dirname(fake("codex"))}:${process.env.PATH}`;
writeFileSync(
  join(CHURN_CONFIG_DIR!, "config.yaml"),
  `accounts:\n  personal: { env: { PATH: ${JSON.stringify(path)}, CODEX_HOME: ${codexHome} } }\n`,
);
// `-p` is the usage probe, which reads its percentages from `usage.json`. Else it is a worker, which waits while
// `gate-<slug>` exists, writes what the check wants, and reports in its transcript.
writeFileSync(
  join(bin, "claude"),
  `#!${process.execPath}
const fs = require("fs"), path = require("path");
const root = ${JSON.stringify(root)};
const argv = process.argv.slice(2);
const after = (flag) => argv[argv.indexOf(flag) + 1];
const print = (...events) => events.forEach((event) => console.log(JSON.stringify(event)));
if (argv[0] === "-p") {
  fs.appendFileSync(root + "/probes", "probe\\n");
  const used = JSON.parse(fs.readFileSync(root + "/usage.json"));
  const resets_at = new Date(Date.now() + 3600000).toISOString();
  const row = (kind, percent, more) => ({ kind, percent, resets_at, ...more });
  const limits = [row("session", used.session), row("weekly_all", 10),
    row("weekly_scoped", used.opus, { scope: { model: { display_name: "Opus" } } })];
  print({ type: "assistant", usage_report: { rate_limits: { limits } } }, { type: "result", is_error: false });
} else {
  const slug = path.basename(process.cwd()).split(".churn-")[1];
  fs.appendFileSync(root + "/launches", slug + " " + after("--model") + "\\n");
  (function work() {
    if (fs.existsSync(root + "/gate-" + slug)) return setTimeout(work, 50);
    fs.writeFileSync("fixed", "yes");
    const dir = path.join(process.env.HOME, ".claude/projects", process.cwd().replace(/[^a-zA-Z0-9]/g, "-"));
    fs.mkdirSync(dir, { recursive: true });
    const message = { id: "m", content: [{ type: "text", text: "Did it.\\nCOMMIT: test: add fixed file\\nOUTCOME: done" }] };
    fs.writeFileSync(path.join(dir, after("--session-id") + ".jsonl"), JSON.stringify({ type: "assistant", message }) + "\\n");
  })();
}
`,
);
chmodSync(join(bin, "claude"), 0o755);
const options = { timeout: TEST_LIMIT_MS };

/** Moves every time in the cache two hours back: the reading is stale, a probe is due, and each reset has passed. */
function age() {
  const path = join(CHURN_STATE_DIR!, "allowance.json");
  if (!existsSync(path)) return;
  const earlier = (_: string, at: string) => JSON.stringify(new Date(Date.parse(at) - 7_200_000).toISOString());
  writeFileSync(path, readFileSync(path, "utf8").replace(/"(\d{4}-\d\d-\d\dT[\d:.]+Z)"/g, earlier));
}
/** What the next probe says, which is due at once. */
function usage(session: number, opus = 10) {
  writeFileSync(join(root, "usage.json"), JSON.stringify({ session, opus }));
  age();
}

function project(sql: string, ...values: string[]): any[] {
  const db = new DatabaseSync(join(PROJECT_STATE_DIR, "churn.sqlite"), { timeout: 5_000 });
  try {
    return db.prepare(sql).all(...values).map((row) => ({ ...row }));
  } finally {
    db.close();
  }
}
const orderRow = (slug: string) => project("SELECT state FROM orders WHERE slug = ?", slug)[0];
const queuedRow = (slug: string) => project("SELECT * FROM queued_starts WHERE order_id = ?", `t/${slug}`)[0];
const attemptsOf = (slug: string) => project("SELECT * FROM attempts WHERE order_id = ? ORDER BY rowid", `t/${slug}`);
const running = () => project("SELECT order_id FROM tasks WHERE state = 'running'").length;
const terminalsOf = async (slug: string) => (await terminals()).filter((t) => t.labels["churn.order"] === slug);
const launches = () => (existsSync(join(root, "launches")) ? readFileSync(join(root, "launches"), "utf8") : "");
/** `churn reconcile`, or another command that must succeed. */
const run = (args = ["reconcile"]) => {
  const result = churn(args);
  assert.equal(result.status, 0, result.stderr);
};

/** Hands in an order whose foreman starts one task of `role`, and waits until the foreman is done with that. */
async function handIn(slug: string, role = "implementer") {
  model.scripts[slug] = (prompt) =>
    prompt.includes("a new work order")
      ? [["add_task", { role, brief: "Do it." }], ["start_attempt", { task: 1 }]]
      : [];
  const goal = join(root, `${slug}.goal`);
  writeFileSync(goal, `The goal of ${slug}.\n`);
  run(["order","--title", slug, "--goal-file", goal, "--direct"]);
  await until(() => !pending(`t/${slug}`) && !waking(`t/${slug}`), `the foreman on ${slug}`);
}

async function assertQueued(slug: string) {
  assert.ok(queuedRow(slug), `${slug} is queued`);
  assert.equal(orderRow(slug).state, "open");
  assert.deepEqual(attemptsOf(slug), []);
  assert.deepEqual(await terminalsOf(slug), []);
}

const settled = (slug: string) =>
  until(
    () => !queuedRow(slug) && attemptsOf(slug).some((a) => a.result === "reported") && !project(
      "SELECT 1 FROM tasks WHERE order_id = ? AND state = 'running'", `t/${slug}`,
    ).length && !pending(`t/${slug}`) && !waking(`t/${slug}`),
    `${slug} to settle`,
  );

test("at 96% a direct start is refused and the foreman's is queued, and an ungated worker starts", options, async () => {
  usage(96);
  const refused = start("implementer", "direct", "unused");
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /on hold: the session window, which resets at \d{4}-\S+Z\. No attempt was started/);
  assert.equal(orderRow("direct"), undefined);
  assert.deepEqual(await terminalsOf("direct"), []);

  await handIn("held");
  await assertQueued("held");
  assert.equal(queuedRow("held").allowance_key, JSON.stringify(["claude", "personal", "sonnet"]));

  const free = started("stubbed", "free", "write fixed yes\nsay Did it.\\nCOMMIT: test: add fixed file\\nOUTCOME: done");
  await finished(free.terminal);
  assert.equal(attemptsOf("free")[0].result, "reported");
  assert.equal(launches(), "");

  // The key is only a record of the last claim: a queued start without one is judged by its task's role.
  project("UPDATE queued_starts SET allowance_key = NULL");
  usage(10);
  run();
  await settled("held");
  assert.equal(launches(), "held sonnet\n");
});

test("at 85% only one Claude worker of the factory runs, and the next starts when it ends", options, async () => {
  usage(85);
  const gate = join(root, "gate-one");
  writeFileSync(gate, "");
  let one: { terminal: string };
  try {
    one = started("implementer", "one", "unused");
    const refused = start("implementer", "two", "unused");
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /on slow: the session window, .*only one task of the factory/);
    assert.equal(orderRow("two"), undefined);
    await handIn("three");
    await assertQueued("three");
  } finally {
    rmSync(gate);
  }
  await finished(one.terminal);
  await settled("three");
});

test("a newer eligible start passes a held or slow one, but not its dependencies", options, async () => {
  usage(96);
  await handIn("old-opus", "planner");
  await handIn("dependent");
  await handIn("newer");
  project("INSERT INTO order_dependencies (order_id, depends_on) VALUES ('t/dependent', 't/old-opus')");

  // Held for Opus alone.
  usage(10, 96);
  run();
  await settled("newer");
  await assertQueued("old-opus");
  await assertQueued("dependent");

  // Slow for Opus alone, while a worker runs.
  usage(96);
  await handIn("newest");
  const release = join(root, "busy.release");
  const busy = started("stubbed", "busy", `wait ${release}\nwrite fixed yes\nsay Did it.\\nCOMMIT: test: add fixed file\\nOUTCOME: done`);
  try {
    usage(10, 85);
    run();
    await settled("newest");
    await assertQueued("old-opus");
    await assertQueued("dependent");
  } finally {
    writeFileSync(release, "");
  }
  await finished(busy.terminal);
  await settled("old-opus");
  await assertQueued("dependent");

  project("DELETE FROM order_dependencies");
  run();
  await settled("dependent");
});

test("after the reset, reconcile and the roster start what is queued while nothing runs", options, async () => {
  for (const [slug, args] of [["by-reconcile", ["reconcile"]], ["by-roster", ["roster", "--json"]]] as const) {
    usage(96);
    await handIn(slug);
    // While the reading is fresh, the provider is not asked again.
    writeFileSync(join(root, "usage.json"), JSON.stringify({ session: 50, opus: 10 }));
    run();
    await assertQueued(slug);
    assert.equal(running(), 0);
    project("UPDATE queued_starts SET allowance_key = 'stale'");
    age();
    run([...args]);
    await settled(slug);
  }
});

test("a claim whose starter is lost goes back into the same event at no charge", options, async () => {
  usage(96);
  await handIn("lost");
  const before = queuedRow("lost");

  // As a wake that claims at 10% and dies before it makes the terminal.
  usage(10);
  const db = openDb(join(PROJECT_STATE_DIR, "churn.sqlite"));
  const claim = claimTask(db, {
    orderId: "t/lost", n: 1, eventId: before.event_id, starterPid: spawnSync("true").pid!, attempts: 2, workers: 3,
    minutes: { implementer: 5 }, lastRunDir: () => 0, runDir: (id) => join(root, id), fromQueue: true,
    allowance: { implementer: { ...open, key: before.allowance_key } },
  });
  db.close();
  assert.ok("attemptId" in claim, JSON.stringify(claim));

  usage(96);
  run();
  const { queued_at, event_id } = queuedRow("lost");
  assert.deepEqual([queued_at, event_id], [before.queued_at, before.event_id]);
  assert.deepEqual(attemptsOf("lost").map((a) => [a.result, a.event_id]), [["not_started", null]]);
  assert.deepEqual(await terminalsOf("lost"), []);
  assert.equal(model.prompts.lost!.length, 1);

  usage(50);
  run();
  await settled("lost");
  assert.deepEqual(attemptsOf("lost").map((a) => a.result), ["not_started", "reported"]);
  assert.equal((await terminalsOf("lost")).length, 1);
  assert.equal(launches().split("\n").filter((line) => line.startsWith("lost ")).length, 1);
  assert.match(model.prompts.lost!.at(-1)!, /attempts left: 1/);
});

test("a wake puts back a claim that the allowance no longer admits, without a terminal", options, async () => {
  usage(96);
  await handIn("recheck");
  const before = queuedRow("recheck");

  // Claimed while open by a starter that lives, so only the wake itself can put it back.
  usage(10);
  const db = openDb(join(PROJECT_STATE_DIR, "churn.sqlite"));
  const claim = claimTask(db, {
    orderId: "t/recheck", n: 1, eventId: before.event_id, starterPid: process.pid, attempts: 2, workers: 3,
    minutes: { implementer: 5 }, lastRunDir: () => 0, runDir: (id) => join(root, id), fromQueue: true,
    allowance: { implementer: { ...open, key: before.allowance_key } },
  });
  db.close();
  assert.ok("attemptId" in claim, JSON.stringify(claim));
  project("UPDATE events SET settled_at = NULL WHERE event_id = ?", before.event_id);

  usage(96);
  run(["wake-run", "t/recheck"]);
  const { queued_at, event_id } = queuedRow("recheck");
  assert.deepEqual([queued_at, event_id], [before.queued_at, before.event_id]);
  assert.deepEqual(attemptsOf("recheck").map((a) => [a.result, a.event_id]), [["not_started", null]]);
  assert.deepEqual(await terminalsOf("recheck"), []);
  assert.equal(orderRow("recheck").state, "open");

  usage(50);
  run();
  await settled("recheck");
  assert.match(model.prompts.recheck!.at(-1)!, /attempts left: 1/);
});

test("a place that a reconcile frees starts a queued order whose wake lock is held", options, async () => {
  usage(85);
  const db = openDb(join(PROJECT_STATE_DIR, "churn.sqlite"));
  const holder = claimAttempt(db, {
    factory: "t", repo, slug: "holder", title: "Holder", goal: "Hold.", definitionHash: "h", role: "implementer",
    checks: [], minutes: 5, lastRunDir: 0, runDir: (id) => join(root, id),
  });
  assert.ok("attemptId" in holder);
  await handIn("locked");
  await assertQueued("locked");

  // Its terminal is gone, so the reconcile settles it as lost.
  setTerminal(db, holder.attemptId, "gone");
  db.close();
  const unlock = lock(join(statePaths(process.env, "t").order("locked"), "wake.lock"));
  try {
    run();
  } finally {
    unlock();
  }
  await settled("locked");
});

const METER = join(CHURN_STATE_DIR!, "codex-meter.json");
/** A recorded window, with its reset and its observation so many seconds from now. */
const recorded = (
  window: "primary" | "secondary", usedPercent: number, reset = 3600, observed = 0, now = Date.now(),
): CodexWindow => ({
  window,
  usedPercent,
  windowMinutes: window === "primary" ? 300 : 10080,
  resetsAt: new Date(now + reset * 1000).toISOString(),
  observedAt: new Date(now + observed * 1000).toISOString(),
});
const meter = (...rows: CodexWindow[]) =>
  writeFileSync(METER, JSON.stringify({ version: 1, codex: { personal: rows } }));
/** Keeps every Codex worker that starts from ending, until the returned call. */
function holdCodex() {
  writeFileSync(fake("hold"), "");
  return () => rmSync(fake("hold"), { force: true });
}

test("only a fresh and complete reading below 95% is open for Codex", () => {
  const at = new Date();
  const seen = (window: "primary" | "secondary", usedPercent: number, reset?: number, observed?: number) =>
    recorded(window, usedPercent, reset, observed, at.getTime());
  const level = (...rows: CodexWindow[]) => evaluateCodexMeter(rows, at).level;
  assert.equal(evaluateCodexMeter(undefined, at).level, "slow");
  assert.equal(level(), "slow");
  assert.equal(level(seen("primary", 94)), "open");
  assert.equal(level(seen("primary", 94), seen("secondary", 10)), "open");
  assert.equal(level(seen("secondary", 10)), "slow");
  assert.equal(level(seen("primary", 94, 3600, -301)), "open");
  assert.equal(level(seen("primary", 94, 3600, -3600)), "open");
  assert.equal(level(seen("primary", 94, 3600, -3601)), "slow");
  assert.equal(level(seen("primary", 94), seen("secondary", 10, 3600, -3601)), "slow");
  assert.equal(level(seen("primary", 94, 3600, 60)), "slow");
  assert.equal(level(seen("primary", 94), seen("secondary", 99, -1)), "slow");
  assert.equal(level(seen("primary", 10), seen("secondary", 95, 3600, -86_400)), "hold");

  const long = seen("secondary", 95, 7200);
  assert.deepEqual(evaluateCodexMeter([seen("primary", 99), long], at), {
    level: "hold", windowMinutes: 10080, until: long.resetsAt,
  });
});

test("at 95% a direct Codex start is refused and the foreman's is queued, until a newer reading", options, async (t) => {
  const full = recorded("primary", 95);
  meter(full);
  const refused = start("sol", "codex-direct", "unused");
  assert.notEqual(refused.status, 0);
  assert.ok(
    refused.stderr.includes(`the Codex allowance is on hold: the 300-minute window, which resets at ${full.resetsAt}`),
    refused.stderr,
  );
  assert.equal(orderRow("codex-direct"), undefined);

  await handIn("codex-held", "sol");
  await assertQueued("codex-held");
  assert.equal(queuedRow("codex-held").allowance_key, JSON.stringify(["codex", "personal"]));

  meter(recorded("primary", 96, 3600, -7200));
  run();
  await assertQueued("codex-held");

  meter(recorded("primary", 94));
  run();
  await settled("codex-held");

  const release = holdCodex();
  t.after(release);
  const one = started("sol", "codex-one", "unused");
  const two = started("sol", "codex-two", "unused");
  release();
  await finished(one.terminal);
  await finished(two.terminal);
});

test("with no reading, one Codex worker starts and the second waits", options, async (t) => {
  rmSync(METER, { force: true });
  const release = holdCodex();
  t.after(release);
  const one = started("sol", "codex-alone", "unused");
  const refused = start("sol", "codex-second", "unused");
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /the Codex allowance is on slow: there is no fresh, complete reading of it, so only one/);
  await handIn("codex-waits", "sol");
  await assertQueued("codex-waits");
  release();
  await finished(one.terminal);
  await settled("codex-waits");
});

test("after the reset, reconcile starts one queued Codex order, and the next when it ends", options, async (t) => {
  meter(recorded("primary", 96));
  await handIn("codex-first", "sol");
  await handIn("codex-next", "sol");
  await assertQueued("codex-first");
  await assertQueued("codex-next");

  const release = holdCodex();
  t.after(release);
  meter(recorded("primary", 96, -1, -60));
  run();
  await until(() => attemptsOf("codex-first").length === 1 && !waking("t/codex-first"), "codex-first to start");
  await assertQueued("codex-next");
  assert.equal(running(), 1);
  release();
  await settled("codex-first");
  await settled("codex-next");
  const [first] = attemptsOf("codex-first");
  const [next] = attemptsOf("codex-next");
  assert.ok(next.started_at >= first.ended_at, `${next.started_at} before ${first.ended_at}`);
});

// Last, and without the foreman, whose model a work side refuses.
test("on a work side a hold keeps no worker back, and nothing is probed", { timeout: TEST_LIMIT_MS }, async () => {
  const path = join(CHURN_CONFIG_DIR!, "config.yaml");
  const before = readFileSync(path, "utf8");
  const hold = {
    window: "session", model: null, since: new Date().toISOString(), until: new Date(Date.now() + 3_600_000).toISOString(),
  };
  const cache = join(CHURN_STATE_DIR!, "allowance.json");
  const seeded = JSON.stringify({ version: 1, claude: { personal: { holds: [hold] } } });
  writeFileSync(cache, seeded);
  const probes = () => (existsSync(join(root, "probes")) ? readFileSync(join(root, "probes"), "utf8") : "");
  const probed = probes();
  writeFileSync(
    path,
    `side: work\nfactories: [{ path: ${repo} }]\ntrees: [{ path: ${root}, accounts: [personal] }]\n` +
      `accounts:\n  personal: { env: { PATH: ${JSON.stringify(`${bin}:${process.env.PATH}`)}, ` +
      `ANTHROPIC_BASE_URL: "https://gateway.example.invalid" }, secretEnv: { ANTHROPIC_AUTH_TOKEN: G } }\n` +
      `secrets: { G: { command: [/bin/sh, -c, "echo sesame"] } }\n`,
  );
  try {
    const allowance = await startAllowances(await loadFactory(repo), repo, CHURN_STATE_DIR!, ["implementer"]);
    assert.deepEqual(allowance, { implementer: { key: "none", level: "open", reason: "" } });

    const worker = started("implementer", "atwork", "unused");
    assert.equal(json(worker.runDir, "attempt.json").gateway, true);
    await finished(worker.terminal);
    assert.equal(attemptsOf("atwork")[0].result, "reported");

    const db = openDb(join(PROJECT_STATE_DIR, "churn.sqlite"));
    try {
      const { orderId, eventId } = createOrder(db, {
        factory: "t", repo, slug: "work-queued", title: "Queued", goal: "g", direct: true, definitionHash: "h",
      });
      addTask(db, orderId, { role: "implementer", brief: "Do it.", checks: [] });
      db.prepare("INSERT INTO queued_starts (order_id, n, event_id, queued_at) VALUES (?, 1, ?, ?)")
        .run(orderId, eventId, new Date().toISOString());
      const paths = statePaths(process.env, "t");
      assert.deepEqual((await eligibleStarts(db, paths)).map((start) => start.orderId), [orderId]);
      const roster = await rosterOf(rosterRows(db), paths.top);
      const row = (roster.repos[0]!.orders as any[]).find((order) => order.slug === "work-queued");
      assert.equal(row.allowanceHold, null);
      db.prepare("DELETE FROM queued_starts WHERE order_id = ?").run(orderId);
    } finally {
      db.close();
    }
    assert.equal(probes(), probed);
    assert.equal(readFileSync(cache, "utf8"), seeded);
  } finally {
    writeFileSync(path, before);
  }
});
