// A start that a locked database stopped: how its wrapper retries, and how its attempt is settled.
import { exitCode, live, newPid, project } from "./project.ts";
import { station } from "./retries-01-12-fixtures.ts";
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { attempt } from "../../src/attempt.ts";
import { wakeRun } from "../../src/wake.ts";
import {
  claimTask, holdOrder, isLaunched, linkWork, markStopped, nextEvent, openDb, orderHistory,
} from "../../src/db.ts";
import { currentAuthority } from "../../src/delegated-spend.ts";
import { issueGrant } from "../../src/delegation.ts";

/** What the next spawns of an agent do. An agent that starts reports that it is done. `terminals` counts those hc made. */
const agents = { spawned: 0, terminals: 0, error: undefined as Error | undefined };
const others = childProcess.spawn as (...args: any[]) => unknown;
Object.assign(childProcess, {
  spawn(file: string, args: string[], options: { stdio?: unknown }) {
    if (file === "hc") {
      const hc = others(file, args, options) as { stdin: EventEmitter };
      hc.stdin.on("data", (data) => (agents.terminals += String(data).split('"terminal.run"').length - 1));
      return hc;
    }
    if (options.stdio !== "inherit") return others(file, args, options);
    if (agents.error) throw agents.error;
    agents.spawned++;
    const child = Object.assign(new EventEmitter(), { pid: newPid() });
    setImmediate(() => {
      child.emit("spawn");
      setImmediate(() => {
        const content = [{ type: "text", text: "Done.\nCOMMIT: fix: update work\nOUTCOME: done" }];
        const entry = { type: "assistant", timestamp: new Date().toISOString(), message: { id: "m", content } };
        writeFileSync(args[2]!, `${JSON.stringify(entry)}\n`);
        live.delete(child.pid);
        child.emit("exit", 0, null);
      });
    });
    return child;
  },
});
syncBuiltinESMExports();

/** An opener that fails on the chosen calls, counted from 1, each after 5 seconds, and a clock that only waits move. */
function faults(locked: number[], { errcode = 5, during = () => {} } = {}) {
  let time = 0;
  let calls = 0;
  const waits: number[] = [];
  /** A try that fails after 5 seconds. */
  const fail = (): never => {
    time += 5_000;
    throw Object.assign(new Error("database is locked"), { errcode });
  };
  return {
    waits,
    fail,
    open: (path: string) => (locked.includes(++calls) ? fail() : openDb(path)),
    clock: {
      now: () => time,
      sleep: async (ms: number) => {
        waits.push(ms);
        time += ms;
        during();
      },
    },
  };
}

/** An implementer's attempt that is claimed, and has no terminal yet. */
function claimedStart(t: TestContext) {
  agents.spawned = 0;
  agents.terminals = 0;
  agents.error = undefined;
  const made = station(t);
  const { db, orderId, ask, wake, paths, all } = made;
  const { eventId } = nextEvent(db, orderId)!;
  const task = ask("implementer", eventId);
  assert.ok("n" in task, JSON.stringify(task));
  const claimed = claimTask(db, {
    orderId, n: task.n, eventId, starterPid: newPid(), attempts: 2, workers: 1, minutes: { implementer: 1 },
    lastRunDir: () => 0, runDir: paths.attempt,
  });
  assert.ok("attemptId" in claimed, JSON.stringify(claimed));
  const id = claimed.attemptId;
  const runDir = paths.attempt(id);
  return {
    ...made, id, runDir,
    /** Runs the wrapper, and gives its exit code. */
    async run(options: Pick<ReturnType<typeof faults>, "open" | "clock">) {
      // The wrapper listens until its process ends, which here is the process of the tests.
      const sources = [[process, "SIGHUP"], [process, "SIGTERM"], [process.stdout, "error"], [process.stderr, "error"]] as
        [EventEmitter, string][];
      const before = sources.map(([source, name]) => source.listeners(name));
      const code = await exitCode(() => attempt(runDir, options));
      sources.forEach(([source, name], i) => source.listeners(name).filter((added) => !before[i]!.includes(added))
        .forEach((added) => source.removeListener(name, added as () => void)));
      return code;
    },
    written: () => JSON.parse(readFileSync(join(runDir, "attempt-result.json"), "utf8")),
    state: () => ({
      attempts: all("SELECT result, outcome, summary FROM attempts WHERE order_id = ?", orderId),
      order: all("SELECT state, reason, owner_action FROM orders WHERE order_id = ?", orderId)[0]!,
      task: orderHistory(db, orderId).tasks[0]!,
      blocked: all("SELECT data FROM outbox WHERE name = 'order.blocked'").length,
    }),
  };
}

/** An implementer's attempt whose terminal is made, and whose wrapper has not run. */
async function launched(t: TestContext) {
  const made = claimedStart(t);
  await made.wake();
  return made;
}

/** Fails statements with these words. "BEGIN IMMEDIATE" only after the session write: a delegated launch's reservation. */
function lockWrites(t: TestContext, writes: Record<string, number>, fault: ReturnType<typeof faults>) {
  const left = { ...writes };
  let sessionWritten = false;
  const check = (sql: string) => {
    const words = Object.keys(left).find((words) => left[words]! > 0 && sql.includes(words));
    if (!words || (words === "BEGIN IMMEDIATE" && !sessionWritten)) return;
    left[words]!--;
    fault.fail();
  };
  for (const method of ["prepare", "exec"] as const) {
    const real = DatabaseSync.prototype[method] as (this: DatabaseSync, sql: string) => any;
    t.mock.method(DatabaseSync.prototype, method, function (this: DatabaseSync, sql: string) {
      check(sql);
      sessionWritten ||= sql.includes(writeSql.session);
      return real.call(this, sql);
    });
  }
}

const writeSql = {
  starter: "SET starter_pid", recheck: "SELECT order_id, task_id FROM attempts WHERE attempt_id = ?",
  base: "SET base_commit = ?", session: "SET session_id = ?, resumed", terminal: "SET terminal = ?",
  notStarted: "SET result = 'not_started'",
};

const woken = (orderId: string, { clock }: ReturnType<typeof faults>) => exitCode(() => wakeRun(orderId, { clock }));

/** Delegates the order, so that its launch reserves its spending and is claimed. */
async function delegate({ db, dir, repo, orderId }: ReturnType<typeof claimedStart>, t: TestContext) {
  // The foreman of an installation with a side needs a sign-in, which is only looked for.
  const piSignInDir = join(dir, "pi");
  mkdirSync(piSignInDir);
  writeFileSync(join(piSignInDir, "auth.json"), "{}");
  writeFileSync(join(dir, "config", "config.yaml"), JSON.stringify({
    accounts: { personal: { piSignInDir } }, side: "personal", factories: [{ path: repo }],
    trees: [{ path: dir, accounts: ["personal"] }],
  }));
  const authority = await currentAuthority(repo, { account: "personal" });
  const { grantId } = issueGrant(db, authority, "issue", {
    level: "outcome", outcome: "it works", criteria: [{ id: "o1", text: "it works", check: "test", evidence: "automated" }],
    scope: { paths: ["src/**"], leave: [] }, actions: ["retry"], choices: [],
    limits: { retries: 0, concurrent: 9, ceilingMicros: null }, expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
  });
  linkWork(db, { subjectId: orderId, repo: authority.repo, kind: "order", grantId, scope: { paths: ["src/**"], leave: [] } });
  const from = process.cwd();
  t.after(() => process.chdir(from));
  process.chdir(join(dir, "repo.a"));
}

test("one lock at each write of the wake that starts a worker is retried", async (t) => {
  const writes = { ...writeSql, reservation: "BEGIN IMMEDIATE" };
  for (const name of ["starter", "recheck", "base", "session", "reservation", "terminal"] as const) {
    await t.test(name, async (t) => {
      const made = claimedStart(t);
      if (name === "reservation") await delegate(made, t);
      const fault = faults([]);
      lockWrites(t, { [writes[name]]: 1 }, fault);
      assert.equal(await woken(made.orderId, fault), 0);
      assert.deepEqual(fault.waits, [2_000]);
      assert.equal(agents.terminals, 1);
      assert.deepEqual(made.all("SELECT result, terminal FROM attempts WHERE attempt_id = ?", made.id),
        [{ result: "running", terminal: "t1" }]);
      assert.equal(made.state().blocked, 0);
    });
  }
});

test("four locks in the wake settle the start once, uncharged, with the database's instructions", async (t) => {
  const { orderId, state, written, reconciled } = claimedStart(t);
  const fault = faults([]);
  lockWrites(t, { [writeSql.base]: 4 }, fault);
  assert.equal(await woken(orderId, fault), 0);
  assert.deepEqual(fault.waits, [2_000, 4_000, 8_000]);
  assert.equal(agents.terminals, 0);
  const settled = state();
  assert.deepEqual(settled.attempts.map(({ result }) => result), ["not_started"]);
  assert.deepEqual([settled.order.state, settled.task.used, settled.blocked], ["blocked", 0, 1]);
  assert.match(String(settled.order.reason), /^the factory database was locked:.* 34 seconds /);
  assert.equal(nextStep(settled.order), databaseStep(orderId));
  assert.equal(written().startCause, "database_locked");
  await reconciled();
  assert.deepEqual(state(), settled);
});

test("a wake whose settlement is locked leaves the diagnosis, and the start is not queued again", async (t) => {
  const { db, id, orderId, state, reconciled } = claimedStart(t);
  const fault = faults([]);
  lockWrites(t, { [writeSql.base]: 4, [writeSql.notStarted]: 1 }, fault);
  assert.equal(await woken(orderId, fault), 1);
  assert.deepEqual([state().attempts[0]!.result, state().blocked], ["running", 0]);
  // The wake has ended.
  const ended = newPid();
  live.delete(ended);
  db.prepare("UPDATE attempts SET starter_pid = ? WHERE attempt_id = ?").run(ended, id);
  await reconciled();
  const settled = state();
  assert.deepEqual([settled.attempts[0]!.result, settled.task.used, settled.blocked], ["not_started", 0, 1]);
  assert.equal(nextStep(settled.order), databaseStep(orderId));
});

test("an owner stop while the wake waits makes no terminal", async (t) => {
  const { db, orderId, state } = claimedStart(t);
  const fault = faults([], { during: () => void holdOrder(db, orderId, "owner") });
  lockWrites(t, { [writeSql.base]: 1 }, fault);
  assert.equal(await woken(orderId, fault), 0);
  assert.deepEqual([fault.waits, agents.terminals], [[2_000], 0]);
  assert.deepEqual([state().attempts[0]!.result, state().blocked], ["stopped", 0]);
});

test("a terminal that stays unrecorded is not made again, and its start is not settled", async (t) => {
  const { orderId, id, all, state } = claimedStart(t);
  const fault = faults([]);
  lockWrites(t, { [writeSql.terminal]: 4 }, fault);
  assert.equal(await woken(orderId, fault), 0);
  assert.deepEqual([fault.waits, agents.terminals], [[2_000, 4_000, 8_000], 1]);
  assert.deepEqual(all("SELECT result, terminal FROM attempts WHERE attempt_id = ?", id),
    [{ result: "running", terminal: null }]);
  assert.equal(state().blocked, 0);
});

test("the wrapper goes on from the wake's budget", async (t) => {
  const { orderId, run, runDir } = claimedStart(t);
  const wake = faults([]);
  lockWrites(t, { [writeSql.base]: 2 }, wake);
  assert.equal(await woken(orderId, wake), 0);
  assert.equal(JSON.parse(readFileSync(join(runDir, "attempt.json"), "utf8")).lockedBefore.locks, 2);
  const wrapper = faults([1, 2]);
  assert.equal(await run(wrapper), 1);
  assert.deepEqual([wrapper.waits, agents.spawned], [[8_000], 0]);
});

test("an unrelated error of the wake keeps its advice", async (t) => {
  const { orderId, state } = claimedStart(t);
  const fault = faults([], { errcode: 8 });
  lockWrites(t, { [writeSql.base]: 1 }, fault);
  assert.equal(await woken(orderId, fault), 0);
  assert.deepEqual([fault.waits, agents.terminals], [[], 0]);
  assert.match(nextStep(state().order), /the factory, the worktree or the launcher/);
});

const nextStep = (order: Record<string, unknown>) => JSON.parse(order.owner_action as string).next as string;

test("one lock at any database access before the spawn is retried", async (t) => {
  for (const call of [1, 2, 3, 4, 5]) {
    await t.test(`open ${call}`, async (t) => {
      const { run, state } = await launched(t);
      // The first with an extended code of busy.
      const fault = faults([call], { errcode: call === 1 ? 261 : 5 });
      assert.equal(await run(fault), 0);
      assert.deepEqual(fault.waits, [2_000]);
      assert.equal(agents.spawned, 1);
      const { attempts, task, blocked } = state();
      assert.deepEqual(attempts.map(({ result, outcome }) => [result, outcome]), [["reported", "done"]]);
      assert.deepEqual([task.state, blocked], ["passed", 0]);
    });
  }
});

test("one start shares three retries among its operations", async (t) => {
  for (const [name, calls, code] of [["three locks", [1, 3, 5], 0], ["a fourth lock", [1, 3, 5, 7], 1]] as const) {
    await t.test(name, async (t) => {
      const { run } = await launched(t);
      const fault = faults([...calls]);
      assert.equal(await run(fault), code);
      assert.deepEqual(fault.waits, [2_000, 4_000, 8_000]);
      assert.equal(agents.spawned, 1 - code);
    });
  }
});

test("four locks settle the start once, uncharged, with the database's instructions", async (t) => {
  const { run, state, written, orderId } = await launched(t);
  const fault = faults([1, 2, 3, 4]);
  assert.equal(await run(fault), 1);
  assert.deepEqual(fault.waits, [2_000, 4_000, 8_000]);
  assert.equal(agents.spawned, 0);
  const { attempts, order, task, blocked } = state();
  const reason = "the factory database was locked: this start gave up after 4 tries, having spent 34 seconds " +
    "waiting for SQLite and between tries, and no agent was started";
  assert.deepEqual(attempts.map(({ result, summary }) => [result, summary]), [["not_started", reason]]);
  assert.deepEqual([order.state, order.reason, task.used, blocked], ["blocked", reason, 0, 1]);
  assert.equal(nextStep(order), databaseStep(orderId));
  const { result, summary, startCause, startedAt, endedAt } = written();
  assert.deepEqual([result, summary, startCause], ["not_started", reason, "database_locked"]);
  assert.ok(startedAt && endedAt);
});

test("a locked settlement keeps the diagnosis for reconcile", async (t) => {
  const { run, state, written, reconciled, orderId } = await launched(t);
  assert.equal(await run(faults([1, 2, 3, 4, 5])), 1);
  assert.equal(agents.spawned, 0);
  assert.deepEqual([state().attempts[0]!.result, state().blocked], ["running", 0]);
  const { result, startCause, summary } = written();
  assert.deepEqual([result, startCause], ["not_started", "database_locked"]);

  await reconciled();
  const settled = state();
  assert.deepEqual([settled.attempts[0]!.result, settled.order.reason, settled.task.used, settled.blocked],
    ["not_started", summary, 0, 1]);
  assert.equal(nextStep(settled.order), databaseStep(orderId));
  await reconciled();
  assert.deepEqual(state(), settled);
});

test("an owner stop during a wait prevents the launch", async (t) => {
  for (const [name, call] of [["at the first access", 1], ["at a later one", 3]] as const) {
    await t.test(name, async (t) => {
      const { db, id, run, state } = await launched(t);
      const fault = faults([call], { during: () => void markStopped(db, id, "hold") });
      assert.equal(await run(fault), 1);
      assert.deepEqual(fault.waits, [2_000]);
      assert.equal(agents.spawned, 0);
      assert.deepEqual([state().attempts[0]!.result, state().blocked], ["stopped", 0]);
    });
  }
});

test("a retry after the launch is claimed does not claim again", async (t) => {
  const made = await launched(t);
  const { db, id, run } = made;
  await delegate(made, t);
  // The first open after that of the claim.
  const fault = faults([4]);
  await run(fault);
  assert.deepEqual(fault.waits, [2_000]);
  assert.equal(agents.spawned, 1);
  assert.equal(isLaunched(db, id), true);
});

test("an unrelated launch error is not retried", async (t) => {
  for (const [name, calls] of [["the agent's program is missing", []], ["another database error", [3]]] as const) {
    await t.test(name, async (t) => {
      const { run, state } = await launched(t);
      const missing = calls.length === 0;
      if (missing) agents.error = Object.assign(new Error("spawn stub"), { code: "ENOENT", syscall: "spawn stub" });
      const fault = faults([...calls], { errcode: 8 });
      assert.equal(await run(fault), 1);
      assert.deepEqual([fault.waits, agents.spawned], [[], 0]);
      const { order, blocked } = state();
      if (missing) assert.deepEqual([order.reason, blocked], ["the agent could not be started: ENOENT", 1]);
      assert.match(nextStep(order), /program, sign-in or folder trust/);
    });
  }
});

const reason = "the factory database was locked, and no agent was started";
const databaseStep = (orderId: string) =>
  "Once no other `churn` command is running, say in a file that the start may resume, then run " +
  `\`churn say ${orderId} --text-file <file>\``;

/** A running attempt whose terminal is gone, with this as the `attempt-result.json` of its wrapper, if any. */
function gone(t: TestContext, file: string | undefined) {
  const made = project(t);
  const id = made.direct("a");
  made.db.prepare("UPDATE attempts SET terminal = 't1' WHERE attempt_id = ?").run(id);
  const [{ run_dir: runDir, order_id: orderId }] = made.all(
    "SELECT run_dir, order_id FROM attempts WHERE attempt_id = ?", id) as [{ run_dir: string; order_id: string }];
  mkdirSync(runDir, { recursive: true });
  if (file !== undefined) writeFileSync(join(runDir, "attempt-result.json"), file);
  const state = () => ({
    attempt: made.all("SELECT result, summary FROM attempts WHERE attempt_id = ?", id)[0],
    order: made.all("SELECT state, reason, owner_action, block_cause FROM orders WHERE order_id = ?", orderId)[0]!,
    used: orderHistory(made.db, orderId).tasks[0]!.used,
    blocked: made.all("SELECT data FROM outbox WHERE name = 'order.blocked'").length,
  });
  return { ...made, orderId, state };
}

test("reconcile settles a start that a locked database stopped, once and uncharged", async (t) => {
  const { orderId, state, reconciled } = gone(t,
    JSON.stringify({ result: "not_started", startCause: "database_locked", summary: reason }));
  await reconciled();

  const settled = state();
  assert.deepEqual(settled.attempt, { result: "not_started", summary: reason });
  assert.equal(settled.used, 0);
  assert.deepEqual([settled.order.state, settled.order.reason, settled.order.block_cause], ["blocked", reason, "not_started"]);
  assert.deepEqual(JSON.parse(settled.order.owner_action as string), { action: { kind: "fix" }, next: databaseStep(orderId) });
  assert.equal(settled.blocked, 1);

  await reconciled();
  assert.deepEqual(state(), settled);
});

test("reconcile counts an attempt without that diagnosis as lost", async (t) => {
  const files = [
    ["no file", undefined],
    ["invalid JSON", "{"],
    ["no start cause", JSON.stringify({ result: "not_started", summary: reason })],
  ] as const;
  for (const [name, file] of files) {
    await t.test(name, async (t) => {
      const { state, reconciled } = gone(t, file);
      await reconciled();
      const { attempt, used, blocked } = state();
      assert.deepEqual([attempt!.result, used, blocked], ["lost", 1, 0]);
    });
  }
});
