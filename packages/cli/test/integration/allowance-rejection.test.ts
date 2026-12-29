// How an attempt that the allowance ended is stored (ADR 0060), and what its retry finds: a stand-in `claude` is both
// the usage probe and a worker that ends on the limit, and the stand-in foreman talks to a fake model.
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, test } from "node:test";
import {
  addInput, addTask, allowanceEndedBefore, cancelOrder, claimAttempt, claimTask, createOrder, type Db, holdOrder,
  migrations, nextEvent, openDb, orderById, orderHistory, originEvent, outboxAfter, queuedCandidates, recordMergeFailure,
  recordProof, setNotStarted, settleEvent, settleRejected, unfinishedAttempts, unstartedAttempt,
} from "../../src/db.ts";
import {
  finished, git, HOME, makeRepo, PROJECT_STATE_DIR, repo, root as envRoot, CHURN_CONFIG_DIR, CHURN_STATE_DIR, churn, started,
  terminals, TEST_LIMIT_MS, until, worker,
} from "../env.ts";
import { fakeModel, type Reply } from "../fake.ts";
import { foremanFactory } from "../foreman-factory.ts";
import { drained, waking } from "../wait-state.ts";

const root = mkdtempSync(join(tmpdir(), "churn-rejection-"));
after(() => rmSync(root, { recursive: true, force: true }));
// Before the first test: the tests made before an `await` can all end during it, and then the root is removed.
const model = await fakeModel(CHURN_STATE_DIR!, HOME!);

const rejection = { window: "session", resetsAt: "2030-01-01T00:00:00.000Z" } as const;
const ending = { result: "no_report", summary: "s", changedLines: 3, endedAt: "2026-01-01T00:00:00.000Z", rejection } as const;

const rows = (db: Db, sql: string) => db.prepare(sql).all().map((row) => ({ ...row }));
const attempt = (db: Db, id: string) => ({ ...db.prepare("SELECT * FROM attempts WHERE attempt_id = ?").get(id)! });
const queue = (db: Db) => rows(db, "SELECT order_id, n, note, event_id, allowance_key FROM queued_starts");

/** An order that was handed to the foreman, with one task and no unhandled input. */
function setup(name: string) {
  const db = openDb(join(root, `${name}.sqlite`));
  const { orderId } = createOrder(db, {
    factory: "t", repo: "/repo", slug: name, title: "a title", goal: "a goal", direct: true, definitionHash: "h",
  });
  settleEvent(db, nextEvent(db, orderId)!.eventId);
  addTask(db, orderId, { role: "implementer", brief: "a brief", checks: ["unit"] });
  // A retry is claimed from the queue, as a wake does it.
  const started = (eventId: string, note?: string) => {
    const claimed = claimTask(db, {
      orderId, n: 1, note, eventId, starterPid: process.pid, attempts: 2, workers: 9, fromQueue: true,
      minutes: { implementer: 1 }, lastRunDir: () => 0, runDir: (id) => join(root, id),
    });
    assert.ok("attemptId" in claimed, JSON.stringify(claimed));
    return claimed.attemptId;
  };
  const taskState = () => db.prepare("SELECT state FROM tasks WHERE order_id = ?").get(orderId)!.state;
  return { db, orderId, started, taskState };
}

test("an older database takes the allowance column, empty", () => {
  const path = join(root, "old.sqlite");
  const before = migrations.findIndex((migration) => migration.includes("ADD COLUMN allowance TEXT"));
  const old = new DatabaseSync(path);
  for (const migration of migrations.slice(0, before)) old.exec(migration);
  old.exec(`CREATE TABLE schema_version (version INTEGER NOT NULL); INSERT INTO schema_version VALUES (${before});
    INSERT INTO orders (order_id, factory, repo, slug, title, goal, state, branch, definition_hash, created_at, updated_at)
      VALUES ('t/o', 't', '/repo', 'o', 'o', 'g', 'open', 'churn/o', 'h', 'at', 'at');
    INSERT INTO tasks (task_id, order_id, n, role, brief, state, checks, created_at, updated_at)
      VALUES ('t/o#1', 't/o', 1, 'implementer', 'b', 'failed', '[]', 'at', 'at');
    INSERT INTO attempts (attempt_id, order_id, task_id, starter_pid, run_dir, result, minutes, started_at)
      VALUES ('a', 't/o', 't/o#1', 1, '/a', 'no_report', 5, 'at');`);
  old.close();

  const db = openDb(path);
  assert.equal(attempt(db, "a").allowance, null);
  const added = ["resumed", "input_tokens", "cache_read_tokens", "cache_creation_tokens", "output_tokens", "refused_calls",
    "model", "model_calls", "cache_creation_5m_tokens", "cache_creation_1h_tokens", "tokens_lower_bound", "model_parts"];
  for (const column of added) assert.equal(attempt(db, "a")[column], null, column);
  assert.equal(orderHistory(db, "t/o").tasks[0]!.used, 1);
  db.close();
});

test("a rejected attempt is not charged, and its task is queued under a settled end event", () => {
  const { db, orderId, started, taskState } = setup("queued");
  const first = started("first", "mind the note");

  const usage = {
    tokens: { input: 1, cacheRead: 2, cacheCreation: 3, output: 4 }, refusedCalls: 0,
    model: "m", modelCalls: 5, cacheLifetimes: { fiveMinutes: 1, oneHour: 2 },
    modelParts: [{ model: "m", tokens: { input: 1, cacheRead: 2, cacheCreation: 3, output: 4 } }], lowerBound: false,
  };
  assert.deepEqual(settleRejected(db, first, { ...ending, usage }), { newlyBlocked: undefined });
  assert.equal(attempt(db, first).tokens_lower_bound, 0);
  assert.deepEqual(JSON.parse(attempt(db, first).model_parts as string), usage.modelParts);

  const row = attempt(db, first);
  assert.deepEqual(
    [row.input_tokens, row.model, row.model_calls, row.cache_creation_5m_tokens, row.cache_creation_1h_tokens],
    [1, "m", 5, 1, 2],
  );
  assert.equal(row.result, "no_report");
  assert.equal(row.outcome, null);
  assert.equal(row.changed_lines, 3);
  assert.deepEqual(JSON.parse(row.allowance as string), rejection);
  assert.equal(taskState(), "waiting");
  assert.equal(orderHistory(db, orderId).tasks[0]!.used, 0);
  assert.equal(nextEvent(db, orderId), undefined);
  assert.deepEqual(unfinishedAttempts(db), []);
  const [event] = rows(db, `SELECT payload, settled_at FROM events WHERE event_id = 'ended:${first}'`);
  assert.ok(event!.settled_at);
  assert.deepEqual(JSON.parse(event!.payload as string), { result: "no_report", outcome: null, headCommit: null, proofs: [] });
  assert.deepEqual(queue(db), [
    { order_id: orderId, n: 1, note: "mind the note", event_id: `ended:${first}`, allowance_key: null },
  ]);

  const snapshot = () => [attempt(db, first), queue(db), outboxAfter(db, 0).events];
  const once = snapshot();
  assert.equal(settleRejected(db, first, { ...ending, summary: "again" }), undefined);
  assert.deepEqual(snapshot(), once);
  assert.equal(outboxAfter(db, 0).events.filter((e) => e.name === "attempt.ended").length, 1);
  db.close();
});

test("the next attempt still gets the failed checks of the last charged one", () => {
  const { db, started } = setup("checks");
  const charged = started("first");
  recordProof(db, charged, {
    name: "unit", commit: "c", command: "true", exitCode: 1, passed: false, timedOut: false, logPath: "/log",
    outputSha256: "s",
  });
  db.prepare("UPDATE attempts SET result = 'reported' WHERE attempt_id = ?").run(charged);
  db.prepare("UPDATE tasks SET state = 'failed'").run();
  const rejected = started("second");
  settleRejected(db, rejected, ending);
  started(`ended:${rejected}`);

  assert.deepEqual(unstartedAttempt(db, `ended:${rejected}`)!.failedChecks, [{ name: "unit", logPath: "/log" }]);
  db.close();
});

test("an attempt that the owner stopped or cancelled stays stopped", () => {
  for (const stop of ["hold", "cancel"] as const) {
    const { db, orderId, started } = setup(`stopped-${stop}`);
    const id = started("first");
    if (stop === "hold") holdOrder(db, orderId, "owner");
    else cancelOrder(db, orderId);

    assert.equal(settleRejected(db, id, ending), undefined);
    assert.equal(attempt(db, id).result, "stopped");
    assert.equal(attempt(db, id).allowance, null);
    assert.deepEqual(queue(db), []);
    db.close();
  }
});

test("the queued retry waits for what the order waits for", () => {
  const { db, orderId, started } = setup("waits");
  const id = started("first");
  const other = createOrder(db, {
    factory: "t", repo: "/repo", slug: "other", title: "t", goal: "g", direct: true, definitionHash: "h",
  }).orderId;
  db.prepare("INSERT INTO order_dependencies (order_id, depends_on) VALUES (?, ?)").run(orderId, other);
  settleRejected(db, id, ending);

  assert.equal(queue(db).length, 1);
  assert.deepEqual(queuedCandidates(db), []);
  db.prepare("UPDATE orders SET state = 'merged' WHERE order_id = ?").run(other);
  assert.deepEqual(queuedCandidates(db).map((c) => c.orderId), [orderId]);
  db.close();
});

test("an attempt of an order that the foreman does not have is only recorded", () => {
  const db = openDb(join(root, "direct.sqlite"));
  const claimed = claimAttempt(db, {
    factory: "t", repo: "/repo", slug: "direct", title: "t", goal: "g", definitionHash: "h", role: "implementer",
    checks: [], minutes: 1, lastRunDir: 0, runDir: (id) => join(root, id),
  });
  assert.ok("attemptId" in claimed);

  assert.deepEqual(settleRejected(db, claimed.attemptId, ending), { newlyBlocked: undefined });
  assert.equal(orderById(db, "t/direct").state, "open");
  assert.equal(orderHistory(db, "t/direct").tasks[0]!.used, 0);
  assert.deepEqual(queue(db), []);
  assert.equal(nextEvent(db, "t/direct"), undefined);
  db.close();
});

test("a hand-launched attempt of a handed order is only recorded", () => {
  const { db, orderId, taskState } = setup("mixed");
  const claimed = claimAttempt(db, {
    factory: "t", repo: "/repo", slug: "mixed", title: "t", goal: "g", definitionHash: "h", role: "implementer",
    checks: [], eventId: "by-hand", minutes: 1, lastRunDir: 0, runDir: (id) => join(root, id),
  });
  assert.ok("attemptId" in claimed);

  assert.deepEqual(settleRejected(db, claimed.attemptId, ending), { newlyBlocked: undefined });
  assert.equal(taskState(), "waiting");
  assert.equal(orderById(db, orderId).state, "open");
  assert.equal(orderHistory(db, orderId).tasks[0]!.used, 0);
  assert.deepEqual(queue(db), []);
  assert.equal(nextEvent(db, orderId), undefined);
  db.close();
});

test("the third rejection since the owner's last input blocks the order", () => {
  const { db, orderId, started } = setup("third");
  let eventId = "first";
  const reject = () => {
    const id = started(eventId);
    eventId = `ended:${id}`;
    return settleRejected(db, id, ending);
  };
  reject();
  reject();
  addInput(db, orderId, "go on");
  assert.deepEqual(reject(), { newlyBlocked: undefined });
  assert.deepEqual(reject(), { newlyBlocked: undefined });
  assert.equal(queue(db).length, 1);

  assert.deepEqual(reject(), { newlyBlocked: "/repo" });
  assert.equal(orderById(db, orderId).state, "blocked");
  assert.match(orderById(db, orderId).reason!, /allowance ended task 1 3 times/);
  assert.match(db.prepare("SELECT owner_action FROM orders WHERE order_id = ?").get(orderId)!.owner_action as string, /churn say/);
  assert.deepEqual(queue(db), []);
  assert.equal(orderHistory(db, orderId).tasks[0]!.used, 0);
  db.close();
});

test("a retry goes back to the event and the unfinished work of the attempts that the allowance ended", () => {
  const { db, orderId, started } = setup("origin");
  assert.ok(recordMergeFailure(db, orderId, { cause: "check", commit: "c", checks: [] }, 2));
  const merge = nextEvent(db, orderId)!;
  const first = started(merge.eventId);
  assert.equal(allowanceEndedBefore(db, first), undefined);
  settleRejected(db, first, ending);
  settleEvent(db, merge.eventId);
  const second = started(`ended:${first}`);
  settleRejected(db, second, ending);
  const unstarted = started(`ended:${second}`);
  setNotStarted(db, unstarted, "no terminal");
  const third = started("third");

  const ended = { eventId: `ended:${second}`, kind: "attempt_ended", payload: {} } as const;
  assert.deepEqual(originEvent(db, ended), merge);
  assert.equal(allowanceEndedBefore(db, third), second);

  // One that is charged is the newest work, so nothing is left to the allowance.
  db.prepare("UPDATE attempts SET result = 'no_report' WHERE attempt_id = ?").run(third);
  db.prepare("UPDATE tasks SET state = 'failed'").run();
  assert.equal(allowanceEndedBefore(db, started("fourth")), undefined);
  db.close();
});

const resetSeconds = Math.floor(Date.now() / 1000) + 3600;
const resetsAt = new Date(resetSeconds * 1000).toISOString();
const rejected = JSON.stringify({
  type: "assistant",
  timestamp: new Date().toISOString(),
  isApiErrorMessage: true,
  message: { id: "e", content: [{ type: "text", text: "You have hit your limit." }] },
  quotaLimits: { status: "rejected", rateLimitType: "five_hour", resetsAt: resetSeconds },
});

const files = foremanFactory();
files[".factory/workers/implementer/worker.md"] = worker("custom", "harness:\n  type: claude-code\n  model: sonnet\n");
files["tracked.txt"] = "committed\n";
makeRepo(files);
writeFileSync(join(HOME!, ".claude.json"), JSON.stringify({ projects: { [repo]: { hasTrustDialogAccepted: true } } }));
const bin = join(envRoot, "bin");
mkdirSync(bin);
writeFileSync(
  join(CHURN_CONFIG_DIR!, "config.yaml"),
  `accounts:\n  personal: { env: { PATH: ${JSON.stringify(`${bin}:${process.env.PATH}`)} } }\n`,
);
const changed = Buffer.from("changed, not committed\n");
const added = Buffer.from([0, 1, 2, 255, 10]);
// `-p` is the usage probe, which reads a low usage. Else it is a worker: the first of a worktree leaves a tracked and an
// untracked change, and each ends on the limit.
writeFileSync(
  join(bin, "claude"),
  `#!${process.execPath}
const fs = require("fs"), path = require("path");
const argv = process.argv.slice(2);
if (argv[0] === "-p") {
  const limits = ["session", "weekly_all"].map((kind) => ({ kind, percent: 10, resets_at: ${JSON.stringify(resetsAt)} }));
  for (const event of [{ type: "assistant", usage_report: { rate_limits: { limits } } }, { type: "result", is_error: false }])
    console.log(JSON.stringify(event));
  process.exit(0);
}
if (!fs.existsSync("untracked.bin")) {
  fs.writeFileSync("tracked.txt", Buffer.from(${JSON.stringify([...changed])}));
  fs.writeFileSync("untracked.bin", Buffer.from(${JSON.stringify([...added])}));
}
const dir = path.join(process.env.HOME, ".claude/projects", process.cwd().replace(/[^a-zA-Z0-9]/g, "-"));
fs.mkdirSync(dir, { recursive: true });
const session = argv[argv.indexOf("--session-id") + 1];
fs.writeFileSync(path.join(dir, session + ".jsonl"), ${JSON.stringify(`${rejected}\n`)});
`,
);
chmodSync(join(bin, "claude"), 0o755);
const options = { timeout: TEST_LIMIT_MS * 2 };

const allowanceFile = join(CHURN_STATE_DIR!, "allowance.json");
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
/** A reading of a low usage, taken `age` ago, and these holds. */
function writeAllowance(age: number, holds: object[]) {
  const readAt = ago(age);
  const windows = ["session", "weekly_all"].map((window) => ({ window, model: null, usedPercent: 10, resetsAt }));
  const account = { probe: { startedAt: readAt, endedAt: readAt }, reading: { readAt, windows }, holds };
  mkdirSync(CHURN_STATE_DIR!, { recursive: true });
  writeFileSync(allowanceFile, JSON.stringify({ version: 1, claude: { personal: account } }));
}
const holds = (): object[] => JSON.parse(readFileSync(allowanceFile, "utf8")).claude.personal.holds;
/** As if the reset of every hold had passed, after the last reading: the next start asks the probe. */
const passReset = () => writeAllowance(200_000, holds().map((hold) => ({ ...hold, since: ago(180_000), until: ago(150_000) })));

function project<T>(run: (db: Db) => T): T {
  const db = openDb(join(PROJECT_STATE_DIR, "churn.sqlite"));
  try {
    return run(db);
  } finally {
    db.close();
  }
}
const attemptsOf = (slug: string) =>
  project((db) => rows(db, `SELECT * FROM attempts WHERE order_id = 't/${slug}' ORDER BY rowid`)) as any[];
const orderRow = (slug: string) => project((db) => rows(db, `SELECT * FROM orders WHERE order_id = 't/${slug}'`))[0] as any;
const runFile = (attempt: any, name: string) => readFileSync(join(attempt.run_dir, name), "utf8");
const worktreeOf = (attempt: any) => JSON.parse(runFile(attempt, "attempt.json")).worktree as string;

/** Waits for the order's `n`th attempt to end on the limit, and for what follows it. */
async function rejectedAttempt(slug: string, n: number) {
  const attempt = await until(() => {
    const found = attemptsOf(slug)[n - 1];
    return found?.allowance && found.terminal && found;
  }, `attempt ${n} of ${slug} to be rejected`);
  await finished(attempt.terminal);
  await until(() => !waking(`t/${slug}`), `the wake of ${slug} to end`);
}

test("a direct start is told of the unfinished work that the allowance left", options, async () => {
  writeAllowance(0, []);
  await finished(started("implementer", "by-hand", "unused").terminal);
  const [first] = attemptsOf("by-hand");
  assert.doesNotMatch(runFile(first, "brief.md"), /Continue the unfinished work/);

  passReset();
  await finished(started("implementer", "by-hand", "unused").terminal);
  const second = attemptsOf("by-hand")[1];
  assert.match(runFile(second, "brief.md"), new RegExp(`ended the attempt \`${first.attempt_id}\``));
});

test("a rejected retry keeps the work and the failed merge check, and the third one blocks", options, async () => {
  writeAllowance(0, []);
  const replies: Reply[] = [
    [["add_task", { role: "implementer", brief: "Do it." }]],
    [["start_attempt", { task: 1 }]],
    [["start_attempt", { task: 1 }]],
  ];
  model.scripts.merged = () => replies.shift() ?? [];
  const goal = join(envRoot, "merged.goal");
  writeFileSync(goal, "The goal of merged.\n");
  const ordered = churn(["order", "--title", "merged", "--goal-file", goal, "--direct"]);
  assert.equal(ordered.status, 0, ordered.stderr);
  await until(() => orderRow("merged")?.state === "blocked" && !waking("t/merged"), "the order to have its task");

  const logPath = join(envRoot, "merge.log");
  writeFileSync(logPath, "MERGE-CHECK-FAILED-HERE\n");
  const failure = { cause: "check", commit: "abc", checks: [{ name: "fixed", logPath }] } as const;
  project((db) => recordMergeFailure(db, "t/merged", { ...failure, checks: [...failure.checks] }, 2));
  const woken = churn(["wake", "t/merged"]);
  assert.equal(woken.status, 0, woken.stderr);
  await rejectedAttempt("merged", 1);

  const worktree = worktreeOf(attemptsOf("merged")[0]);
  const head = git(worktree, "rev-parse", "HEAD");
  // The retry must not be rebased onto it.
  git(repo, "commit", "-q", "--allow-empty", "-m", "main moves");
  const workKept = () => {
    assert.deepEqual(readFileSync(join(worktree, "tracked.txt")), changed);
    assert.deepEqual(readFileSync(join(worktree, "untracked.bin")), added);
    assert.equal(git(worktree, "rev-parse", "HEAD"), head);
  };

  for (const n of [2, 3]) {
    // Before the reset, nothing starts.
    assert.equal(churn(["reconcile"]).status, 0);
    await drained("main.ts wake-run t/merged$");
    assert.equal(attemptsOf("merged").length, n - 1);

    passReset();
    const reconciled = churn(["reconcile"]);
    assert.equal(reconciled.status, 0, reconciled.stderr);
    await rejectedAttempt("merged", n);
    const attempts = attemptsOf("merged");
    const brief = runFile(attempts[n - 1], "brief.md");
    assert.match(brief, new RegExp(`ended the attempt \`${attempts[n - 2].attempt_id}\``));
    assert.match(brief, /MERGE-CHECK-FAILED-HERE/);
    workKept();
    assert.equal(project((db) => orderHistory(db, "t/merged").tasks[0]!.used), 0);
  }

  assert.equal(model.prompts.merged!.length, 2);
  assert.equal(orderRow("merged").state, "blocked");
  assert.equal(JSON.parse(orderRow("merged").owner_action).action.kind, "fix");
  passReset();
  assert.equal(churn(["reconcile"]).status, 0);
  await drained("main.ts wake-run t/merged$");
  assert.equal(attemptsOf("merged").length, 3);

  const text = join(envRoot, "said.txt");
  writeFileSync(text, "I waited for the allowance.\n");
  const said = churn(["say", "t/merged", "--text-file", text]);
  assert.equal(said.status, 0, said.stderr);
  // `churn say` only records the input where automatic wakes are off.
  assert.equal(churn(["wake", "t/merged"]).status, 0);
  await rejectedAttempt("merged", 4);
  assert.equal(orderRow("merged").state, "open");
  assert.equal(model.prompts.merged!.length, 3);
  workKept();
});
