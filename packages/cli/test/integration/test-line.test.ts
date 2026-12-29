import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { statePaths } from "@churn/journal";
import { type Check, runCheck } from "../../src/checks.ts";
import {
  alive, claimAttempt, createOrder, type Db, finishAttempt, joinLine, lineTickets, lock, openDb, removeTicket,
  rosterRows, setTicketGroup, transaction,
} from "../../src/db.ts";
import { KILL_GRACE_MS, repoLockPath, sweepLines, takeTurn } from "../../src/test-line.ts";
import { git, makeRepo, PROJECT_STATE_DIR, repo, root, churn, TEST_LIMIT_MS, until, worker } from "../env.ts";
import { foremanFactory } from "../foreman-factory.ts";
import { integrationLane, integrationWorker } from "../integration-lane.ts";

// The check of a landing notes its order and commit, then stays while the order has a `hold` file. It also notes an
// overlap if the group named in `prior` still runs.
const ledger = join(root, "ledger");
const hold = (slug: string) => join(root, `hold-${slug}`);
const landingCheck = `s=$(git branch --show-current); s=\${s#churn/}; \
if test -e ${root}/prior && kill -0 -$(cat ${root}/prior) 2>/dev/null; then echo overlap >> ${ledger}; fi; \
echo start $s $(git rev-parse HEAD) >> ${ledger}; while test -e ${root}/hold-$s; do sleep 0.1; done; \
echo end $s $(git rev-parse HEAD) >> ${ledger}`;
const files = foremanFactory();
files[".factory/factory.yaml"] = files[".factory/factory.yaml"]!.replace(
  /fixed: \{ run: .*\}/, () => `fixed: { run: ${JSON.stringify(landingCheck)} }`);
makeRepo(files);

const check = (run: string): Check => ({ name: "line", run, required: true, timeoutMinutes: 1 });

function place(name: string) {
  const dir = join(root, name);
  mkdirSync(dir);
  return { dir, log: join(dir, "line.log"), marker: join(dir, "ran") };
}

/** Holds this thread, so that a command that did not wait would have the time to run. */
const block = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);

test("the command begins only after onStart, in the group that onStart was given", { timeout: TEST_LIMIT_MS }, async () => {
  const { dir, log, marker } = place("gate");
  let pid = 0;
  const result = await runCheck(check("echo $$ > ran"), dir, log, process.env, {
    quiet: true,
    onStart: (started) => {
      block();
      assert.equal(existsSync(marker), false);
      // Throws if there is no such process group.
      process.kill(-started, 0);
      pid = started;
    },
  });
  assert.equal(result.passed, true);
  assert.equal(result.command, "echo $$ > ran");
  assert.equal(Number(readFileSync(marker, "utf8")), pid);
});

test("a gated command keeps its arguments, output, and exit status", { timeout: TEST_LIMIT_MS }, async () => {
  const { dir, log } = place("args");
  const run = "f() { printf '<%s>\\n' \"$@\"; echo oops >&2; return 3; }; f\n";
  const result = await runCheck({ ...check("false"), runFiles: { files: "*", run } }, dir, log, process.env, {
    files: ["a b", "c  $d"],
    header: "head\n",
    quiet: true,
    onStart: () => {},
  });
  assert.equal(result.exitCode, 3);
  assert.equal(result.passed, false);
  assert.equal(result.command, run);
  // The two streams are two pipes, so their order in the log is not fixed.
  const hint = "churn: a check gets only a short environment. If this command needs another variable, " +
    "name it in the check's `inheritEnv` in factory.yaml. The failure may have another cause.";
  assert.deepEqual(readFileSync(log, "utf8").split("\n").sort(), ["", "<a b>", "<c  $d>", hint, "head", "oops"]);
});

test("a command whose onStart throws never runs", { timeout: TEST_LIMIT_MS }, async () => {
  const { dir, log, marker } = place("throws");
  const onStart = () => {
    throw new Error("no record");
  };
  await assert.rejects(runCheck(check("touch ran"), dir, log, process.env, { onStart }), /no record/);
  assert.equal(existsSync(marker), false);
});

test("a timed-out command's group has time to clean up after its shell", { timeout: TEST_LIMIT_MS }, async () => {
  const { dir, log } = place("timeout");
  writeFileSync(join(dir, "member.mjs"), `
    import { writeFileSync } from "node:fs";
    process.on("SIGTERM", () => setTimeout(() => {
      writeFileSync("cleaned", "");
      process.exit(0);
    }, 1_000));
    setInterval(() => {}, 1_000);
  `);
  let group = 0;
  try {
    const run = `${JSON.stringify(process.execPath)} member.mjs >/dev/null 2>&1 & sleep 100`;
    const result = await runCheck({ ...check(run), timeoutMinutes: 0.05 }, dir, log, process.env, {
      quiet: true,
      onStart: (pid) => void (group = pid),
    });
    assert.equal(result.timedOut, true);
    assert.equal(result.passed, false);
    assert.equal(existsSync(join(dir, "cleaned")), true);
  } finally {
    if (group && alive(-group)) process.kill(-group, "SIGKILL");
  }
});

test("a member that ignores TERM is killed only after the grace", { timeout: TEST_LIMIT_MS }, async () => {
  const { dir, log } = place("leftover");
  let group = 0;
  try {
    const run = `sh -c 'trap "" TERM; touch ready; sleep 100' >/dev/null 2>&1 &
      n=0; while test ! -e ready && test $n -lt 100; do sleep 0.1; n=$((n + 1)); done; test -e ready`;
    const start = Date.now();
    const result = await runCheck(check(run), dir, log, process.env, {
      quiet: true,
      onStart: (pid) => void (group = pid),
    });
    assert.ok(Date.now() - start >= 5_000);
    assert.equal(result.passed, true);
    assert.equal(result.timedOut, false);
    await until(() => !alive(-group), "the group to end");
  } finally {
    if (group && alive(-group)) process.kill(-group, "SIGKILL");
  }
});

test("a command never runs if its runner is killed before it is released", { timeout: TEST_LIMIT_MS }, async () => {
  const { dir, log, marker } = place("killed");
  const script = `
    import { writeFileSync } from "node:fs";
    import { runCheck } from ${JSON.stringify(new URL("../../src/checks.ts", import.meta.url).href)};
    await runCheck(${JSON.stringify(check("touch ran"))}, ${JSON.stringify(dir)}, ${JSON.stringify(log)}, process.env, {
      onStart: (pid) => {
        writeFileSync(${JSON.stringify(join(dir, "pid"))}, String(pid));
        process.kill(process.pid, "SIGKILL");
      },
    });
  `;
  const runner = spawnSync(process.execPath, ["--input-type=module", "-e", script], { cwd: root, encoding: "utf8" });
  assert.equal(runner.signal, "SIGKILL", runner.stderr);
  const pid = Number(readFileSync(join(dir, "pid"), "utf8"));
  await until(() => {
    try {
      process.kill(pid, 0);
      return false;
    } catch {
      return true;
    }
  }, "the gated shell to end");
  assert.equal(existsSync(marker), false);
});

/** A state directory of its own, with a work order of each of these repositories. */
function state(name: string, repos = ["/a"]) {
  const { dir } = place(name);
  const paths = statePaths({ CHURN_STATE_DIR: dir });
  const db = openDb(paths.db);
  const orders = repos.map((repo, i) => ({
    repo,
    orderId: createOrder(db, {
      factory: "t", repo, slug: `o${i}`, title: "o", goal: "g", direct: false, definitionHash: "h",
    }).orderId,
  }));
  return { dir, paths, db, orders };
}

const src = (file: string) => JSON.stringify(new URL(`../../src/${file}`, import.meta.url).href);
/** Another process that takes a turn and then does `body`, with `db`, `turn`, and `runCheck`. */
function runner(dir: string, order: { repo: string; orderId: string }, body: string) {
  const script = `
    import { appendFileSync } from "node:fs";
    import { runCheck } from ${src("checks.ts")};
    import { openDb } from ${src("db.ts")};
    import { takeTurn } from ${src("test-line.ts")};
    import { statePaths } from "@churn/journal";
    const paths = statePaths({ CHURN_STATE_DIR: ${JSON.stringify(dir)} });
    const db = openDb(paths.db);
    const turn = await takeTurn(db, paths, ${JSON.stringify(order)});
    ${body}
  `;
  return spawn(process.execPath, ["--input-type=module", "-e", script], {
    cwd: import.meta.dirname,
    stdio: ["ignore", "inherit", "inherit"],
  });
}

/** A process group whose leader waits to be told to exit, with a member that stays on. */
async function processGroup(dir: string) {
  const leader = spawn("sh", ["-c", "sleep 100 >/dev/null 2>&1 & echo $!; read -r _"], {
    cwd: dir,
    detached: true,
    stdio: ["pipe", "pipe", "inherit"],
  });
  const [out] = await once(leader.stdout, "data");
  const member = Number(out);
  return {
    pid: leader.pid!,
    member,
    /** Returns the signal that ended the leader, which is null if it was left to exit. */
    async exitLeader() {
      const exited = once(leader, "exit");
      leader.stdin.end();
      return (await exited)[1];
    },
    kill: () => process.kill(member, "SIGKILL"),
  };
}

const deadPid = () => spawnSync("true").pid!;

/** A ticket of a runner that is gone, with the group that it recorded. */
async function deadTicket(db: Db, order: { repo: string; orderId: string }, dir: string) {
  const group = await processGroup(dir);
  setTicketGroup(db, joinLine(db, { ...order, pid: deadPid() }), group.pid);
  return group;
}

/** Fails if the promise settles while there was time for it to. */
async function assertPending(promise: Promise<unknown>) {
  let settled = false;
  const done = () => (settled = true);
  promise.then(done, done);
  await sleep(700);
  assert.equal(settled, false);
}

test("runners take turns in the order of their tickets, and never overlap", { timeout: TEST_LIMIT_MS }, async () => {
  const { dir, db, orders } = state("fifo", ["/a", "/a", "/a"]);
  const events = join(dir, "events");
  // The write lock keeps each runner from the line until every ticket is reserved.
  const exits = transaction(db, () => {
    const runners = orders.map((order, i) => ({
      order,
      child: runner(dir, order, `
        appendFileSync(${JSON.stringify(events)}, "start ${i}\\n");
        await runCheck(${JSON.stringify(check("sleep 0.3"))}, ${JSON.stringify(dir)},
          ${JSON.stringify(join(dir, `${i}.log`))}, process.env, { onStart: turn.onStart });
        appendFileSync(${JSON.stringify(events)}, "end ${i}\\n");
        await turn.release();
      `),
    }));
    return runners.toReversed().map(({ order, child }) => {
      joinLine(db, { ...order, pid: child.pid! });
      return once(child, "exit");
    });
  });
  for (const exit of exits) assert.deepEqual(await exit, [0, null]);
  assert.equal(readFileSync(events, "utf8"), "start 2\nend 2\nstart 1\nend 1\nstart 0\nend 0\n");
  assert.deepEqual(lineTickets(db, "/a"), []);
});

test("other repositories and other databases do not wait", { timeout: TEST_LIMIT_MS }, async () => {
  const one = state("one", ["/a", "/b"]);
  const two = state("two");
  const turns = [
    await takeTurn(one.db, one.paths, one.orders[0]!),
    await takeTurn(one.db, one.paths, one.orders[1]!),
    await takeTurn(two.db, two.paths, two.orders[0]!),
  ];
  for (const turn of turns) await turn.release();
});

test("a turn waits for an outside holder of the repository lock", { timeout: TEST_LIMIT_MS }, async () => {
  const { paths, db, orders } = state("outside");
  const unlock = lock(repoLockPath(paths, "/a"));
  const taken = takeTurn(db, paths, orders[0]!);
  await assertPending(taken);
  unlock();
  const turn = await taken;
  assert.throws(() => lock(repoLockPath(paths, "/a"), 0), /locked/);
  await turn.release();
  lock(repoLockPath(paths, "/a"), 0)();
});

test("a dead runner without a check gives up its turn", { timeout: TEST_LIMIT_MS }, async () => {
  const { paths, db, orders } = state("childless", ["/a", "/a"]);
  joinLine(db, { ...orders[0]!, pid: deadPid() });
  const turn = await takeTurn(db, paths, orders[1]!);
  assert.deepEqual(lineTickets(db, "/a").map((ticket) => ticket.orderId), [orders[1]!.orderId]);
  await turn.release();
});

test("the check of a killed runner is stopped before the next turn", { timeout: TEST_LIMIT_MS }, async () => {
  const { dir, paths, db, orders } = state("sigkill", ["/a", "/a"]);
  const marker = join(dir, "running");
  const child = runner(dir, orders[0]!, `
    await runCheck(${JSON.stringify(check("touch running; sleep 100"))}, ${JSON.stringify(dir)},
      ${JSON.stringify(join(dir, "check.log"))}, process.env, { quiet: true, onStart: turn.onStart });
  `);
  await until(() => existsSync(marker), "the check to run");
  const group = lineTickets(db, "/a")[0]!.group!;
  const exited = once(child, "exit");
  child.kill("SIGKILL");
  await exited;
  assert.equal(alive(-group), true);

  const turn = await takeTurn(db, paths, { ...orders[1]!, log: () => {} });
  assert.equal(alive(-group), false);
  await turn.release();
});

/** Kills the process, or with a negative id the group, if it is still there. */
function killLeft(pid: number | undefined) {
  if (pid && alive(pid)) process.kill(pid, "SIGKILL");
}

/** Starts a runner whose check is `run`, kills it once the check has made `ready`, and returns the check's ticket. */
async function orphanCheck(dir: string, db: Db, order: { repo: string; orderId: string }, run: string) {
  const child = runner(dir, order, `
    await runCheck(${JSON.stringify(check(run))}, ${JSON.stringify(dir)},
      ${JSON.stringify(join(dir, "check.log"))}, process.env, { quiet: true, onStart: turn.onStart });
  `);
  const exited = once(child, "exit");
  try {
    await until(() => existsSync(join(dir, "ready")), "the check to run");
  } finally {
    child.kill("SIGKILL");
    await exited;
  }
  return lineTickets(db, order.repo)[0]!;
}

test("the check of a killed runner has time to end what it started", { timeout: TEST_LIMIT_MS }, async () => {
  const { dir, paths, db, orders } = state("graceful", ["/a", "/a"]);
  writeFileSync(join(dir, "fixture.mjs"), `
    import { spawn } from "node:child_process";
    import { once } from "node:events";
    import { renameSync, writeFileSync } from "node:fs";
    import { setTimeout as sleep } from "node:timers/promises";
    const child = spawn("sleep", ["300"], { detached: true, stdio: "ignore" });
    process.on("SIGTERM", async () => {
      await sleep(500);
      const exited = once(child, "exit");
      child.kill("SIGKILL");
      await exited;
      writeFileSync("cleaned", "");
      process.exit(0);
    });
    writeFileSync("ready.tmp", String(child.pid));
    renameSync("ready.tmp", "ready");
    setInterval(() => {}, 1000);
  `);
  let group: number | undefined;
  let started: number | undefined;
  try {
    const run = `exec ${JSON.stringify(process.execPath)} fixture.mjs >/dev/null 2>&1`;
    group = (await orphanCheck(dir, db, orders[0]!, run)).group!;
    started = Number(readFileSync(join(dir, "ready"), "utf8"));

    const turn = await takeTurn(db, paths, { ...orders[1]!, log: () => {} });
    assert.equal(existsSync(join(dir, "cleaned")), true);
    assert.equal(alive(started), false);
    assert.equal(alive(-group), false);
    await turn.release();
  } finally {
    killLeft(started);
    killLeft(group && -group);
  }
});

test("a check that ignores TERM is killed after one grace that all share", { timeout: TEST_LIMIT_MS }, async () => {
  const { dir, paths, db, orders } = state("resistant", ["/a", "/a"]);
  let group: number | undefined;
  try {
    const run = "exec >/dev/null 2>&1; trap 'echo term >> terms' TERM; touch ready; while :; do sleep 0.1; done";
    const ticket = await orphanCheck(dir, db, orders[0]!, run);
    group = ticket.group!;

    const start = Date.now();
    const swept = sweepLines(db, paths);
    await sleep(3_000);
    const turn = await takeTurn(db, paths, { ...orders[1]!, log: () => {} });
    const elapsed = Date.now() - start;
    await swept;
    assert.ok(elapsed >= KILL_GRACE_MS && elapsed < 8_000, `${elapsed}ms`);
    assert.equal(readFileSync(join(dir, "terms"), "utf8"), "term\n");
    assert.equal(alive(-group), false);
    assert.equal(existsSync(join(dir, "merge", `stop-${ticket.seq}`)), false);
    await turn.release();
  } finally {
    killLeft(group && -group);
  }
});

test("a group whose leader has exited keeps its turn, unsignalled", { timeout: TEST_LIMIT_MS }, async () => {
  const { dir, paths, db, orders } = state("survivor", ["/a", "/a"]);
  const group = await deadTicket(db, orders[0]!, dir);
  await group.exitLeader();
  const lines: string[] = [];
  const taken = takeTurn(db, paths, { ...orders[1]!, log: (line) => lines.push(line) });
  await sleep(KILL_GRACE_MS);
  await assertPending(taken);
  // Throws if it was killed.
  process.kill(group.member, 0);
  assert.deepEqual(lines, [`waiting for the process group ${group.pid} of ${orders[0]!.orderId} to end`]);
  group.kill();
  await (await taken).release();
});

test("a group id that another process has now holds no turn, and that process is left alone", { timeout: TEST_LIMIT_MS }, async () => {
  const { dir, paths, db, orders } = state("reused", ["/a", "/a"]);
  const group = await deadTicket(db, orders[0]!, dir);
  db.prepare("UPDATE test_line SET group_started = 'another time'").run();

  const places = new Map(rosterRows(db).map((row: any) => [row.order_id, row.linePlace]));
  assert.equal(places.get(orders[0]!.orderId), null);
  const turn = await takeTurn(db, paths, orders[1]!);
  assert.deepEqual(lineTickets(db, "/a").map((ticket) => ticket.orderId), [orders[1]!.orderId]);
  await turn.release();
  assert.equal(await group.exitLeader(), null);
  // Throws if it was killed.
  process.kill(group.member, 0);
  group.kill();
});

test("a turn keeps its group until it has ended, between checks and at release", { timeout: TEST_LIMIT_MS }, async () => {
  const { dir, paths, db, orders } = state("own", ["/a", "/a"]);
  const turn = await takeTurn(db, paths, { ...orders[0]!, log: () => {} });
  const [first, second] = [await processGroup(dir), await processGroup(dir)];
  await turn.onStart(first.pid);
  await first.exitLeader();

  const next = turn.onStart(second.pid);
  await assertPending(next);
  assert.equal(lineTickets(db, "/a")[0]!.group, first.pid);
  first.kill();
  await next;
  assert.equal(lineTickets(db, "/a")[0]!.group, second.pid);

  await second.exitLeader();
  const released = turn.release();
  const taken = takeTurn(db, paths, orders[1]!);
  await assertPending(Promise.race([released, taken]));
  second.kill();
  await released;
  await assert.rejects(turn.onStart(second.pid), /released/);
  await (await taken).release();
});

test("the roster counts only tickets that hold a place, and changes none", { timeout: TEST_LIMIT_MS }, async () => {
  const { dir, db, orders } = state("places", ["/a", "/a", "/a"]);
  joinLine(db, { ...orders[0]!, pid: deadPid() });
  const group = await deadTicket(db, orders[1]!, dir);
  joinLine(db, { ...orders[2]!, pid: process.pid });
  const before = lineTickets(db, "/a");

  const places = new Map(rosterRows(db).map((row: any) => [row.order_id, row.linePlace]));
  assert.deepEqual(orders.map((order) => places.get(order.orderId)), [null, 1, 2]);
  assert.deepEqual(lineTickets(db, "/a"), before);
  // Throws if it was killed.
  process.kill(group.member, 0);
  group.kill();
  await group.exitLeader();
});

/** Reserves a ticket of this process, so that its place is fixed before it waits for its turn. */
const reserve = (db: Db, order: { repo: string; orderId: string }, merge?: "fifo" | "priority") =>
  joinLine(db, { ...order, pid: process.pid, merge });

/** Takes turns and gives each up at once, noting their names in the order of the grants. */
function grants(db: Db, paths: ReturnType<typeof statePaths>) {
  const got: string[] = [];
  const take = (name: string, order: { repo: string; orderId: string }, during = () => {}) =>
    takeTurn(db, paths, order).then(async (turn) => {
      got.push(name);
      during();
      await turn.release();
    });
  return { got, take };
}

const placesOf = (db: Db, orders: { orderId: string }[]) => {
  const places = new Map(rosterRows(db).map((row: any) => [row.order_id, row.linePlace]));
  return orders.map((order) => places.get(order.orderId));
};

test("a priority merge goes ahead of waiting diagnostics, and a FIFO merge does not", { timeout: TEST_LIMIT_MS }, async () => {
  for (const [merge, expected] of [["priority", ["m", "d1", "d2"]], ["fifo", ["d1", "d2", "m"]]] as const) {
    const { paths, db, orders } = state(`class-${merge}`, ["/a", "/a", "/a", "/a"]);
    const held = await takeTurn(db, paths, orders[0]!);
    reserve(db, orders[1]!);
    reserve(db, orders[2]!);
    reserve(db, orders[3]!, merge);
    const { got, take } = grants(db, paths);
    const waiting = [take("d1", orders[1]!), take("d2", orders[2]!), take("m", orders[3]!)];
    await held.release();
    await Promise.all(waiting);
    assert.deepEqual(got, expected);
  }
});

test("at most two new merge grants go ahead of a waiting diagnostic", { timeout: TEST_LIMIT_MS }, async () => {
  const { paths, db, orders } = state("bound", ["/a", "/a", "/a", "/a", "/a", "/a", "/a"]);
  reserve(db, orders[0]!, "priority");
  const held = await takeTurn(db, paths, orders[0]!);
  reserve(db, orders[1]!);
  // A reservation of a runner that is gone spends nothing.
  joinLine(db, { ...orders[6]!, pid: deadPid(), merge: "priority" });
  for (const order of orders.slice(2, 5)) reserve(db, order, "priority");
  const unspent = () => assert.ok(lineTickets(db, "/a").every((ticket) => ticket.mergesAhead === 0));
  placesOf(db, orders);
  placesOf(db, orders);
  unspent();

  const { got, take } = grants(db, paths);
  let fourth: Promise<void> | undefined;
  const waiting = [
    take("d", orders[1]!),
    take("m1", orders[2]!, () => {
      reserve(db, orders[5]!, "priority");
      fourth = take("m4", orders[5]!);
    }),
    take("m2", orders[3]!),
    take("m3", orders[4]!),
  ];
  // Long enough for each to poll.
  await sleep(700);
  unspent();
  await held.release();
  await Promise.all(waiting);
  await fourth;
  assert.deepEqual(got, ["m1", "m2", "d", "m3", "m4"]);
});

test("the roster projects the grants from the holder on, in each project", { timeout: TEST_LIMIT_MS }, async () => {
  const { paths, db, orders } = state("projected", ["/a", "/a", "/a", "/a", "/b", "/b"]);
  const [d, m1, m2, m3, other1, other2] = orders as [any, any, any, any, any, any];
  reserve(db, other1);
  reserve(db, other2, "priority");
  reserve(db, d);
  reserve(db, m1, "priority");
  const first = await takeTurn(db, paths, m1);
  reserve(db, m2, "priority");
  reserve(db, m3, "priority");
  // The holder joined after the diagnostic. `/b` has no holder, so its merge is first.
  assert.deepEqual(placesOf(db, orders), [3, 1, 2, 4, 2, 1]);

  await first.release();
  const second = await takeTurn(db, paths, m2);
  assert.deepEqual(placesOf(db, orders), [2, null, 1, 3, 2, 1]);

  const { got, take } = grants(db, paths);
  const waiting = [take("m3", m3), take("d", d)];
  await second.release();
  await Promise.all(waiting);
  assert.deepEqual(got, ["d", "m3"]);
});

test("a priority merge does not start inside a diagnostic's turn", { timeout: TEST_LIMIT_MS }, async () => {
  const { dir, paths, db, orders } = state("overlap", ["/a", "/a", "/a", "/a"]);
  const turn = await takeTurn(db, paths, { ...orders[0]!, log: () => {} });
  const [first, second] = [await processGroup(dir), await processGroup(dir)];
  await turn.onStart(first.pid);
  reserve(db, orders[1]!, "priority");
  const taken = takeTurn(db, paths, { ...orders[1]!, log: () => {} });
  await first.exitLeader();
  first.kill();
  // Between the checks.
  await assertPending(taken);

  await turn.onStart(second.pid);
  await second.exitLeader();
  const released = turn.release();
  await assertPending(Promise.race([released, taken]));
  second.kill();
  await released;
  await (await taken).release();

  const group = await deadTicket(db, orders[2]!, dir);
  await group.exitLeader();
  reserve(db, orders[3]!, "priority");
  const behind = takeTurn(db, paths, { ...orders[3]!, log: () => {} });
  await assertPending(behind);
  group.kill();
  await (await behind).release();
});

/** Orders of a repository with a passed task, each on a branch of its own that adds the file of its name. */
function passedOrders(slugs: string[], { dir = repo, factory = "t" } = {}) {
  const db = openDb(join(PROJECT_STATE_DIR, "..", factory, "churn.sqlite"));
  for (const slug of slugs) {
    const worktree = `${dir}.churn-${slug}`;
    git(dir, "worktree", "add", "-q", "-b", `churn/${slug}`, worktree);
    writeFileSync(join(worktree, slug), "yes\n");
    git(worktree, "add", slug);
    git(worktree, "commit", "-q", "-m", `add ${slug}`);
    const claimed = claimAttempt(db, {
      factory, repo: dir, slug, title: slug, goal: "g", definitionHash: "h", role: "implementer", checks: ["fixed"],
      minutes: 1, lastRunDir: 0, runDir: () => join(root, "runs", slug),
    });
    assert.ok("attemptId" in claimed);
    finishAttempt(db, claimed.attemptId, true);
  }
  return db;
}

const noted = () => (existsSync(ledger) ? readFileSync(ledger, "utf8").split("\n").filter(Boolean) : []);
const checking = (slug: string) => until(() => noted().some((l) => l.startsWith(`start ${slug} `)), `check of ${slug}`);
const inLine = (db: Db) => lineTickets(db, repo).map((ticket) => ticket.orderId.slice("t/".length));

function accept(slug: string) {
  const result = churn(["merge", `t/${slug}`]);
  assert.equal(result.status, 0, result.stderr);
}

/**
 * Waits for every merge to end. Then each order, in the order of landing, must have landed the very commit that its
 * check passed on, directly on the one before it, with its own file alone.
 */
async function assertLanded(db: Db, base: string, slugs: string[]) {
  await until(() => !db.prepare("SELECT 1 FROM merges").get(), "the merges to end");
  let main = base;
  for (const slug of slugs) {
    const order = db.prepare("SELECT state, merged_commit FROM orders WHERE slug = ?").get(slug)!;
    assert.equal(order.state, "merged", slug);
    const commit = order.merged_commit as string;
    assert.ok(noted().includes(`end ${slug} ${commit}`), slug);
    assert.equal(git(repo, "rev-parse", `${commit}^`), main);
    assert.equal(git(repo, "diff", "--name-only", main, commit), slug);
    main = commit;
  }
  assert.equal(git(repo, "rev-parse", "main"), main);
  assert.deepEqual(inLine(db), []);
}

const steps = () => noted().map((line) => line.split(" ").slice(0, 2).join(" "));

test("landings of one project check and merge in the order they asked", { timeout: TEST_LIMIT_MS }, async () => {
  const slugs = ["ant", "bee", "cat"];
  const db = passedOrders(slugs);
  const base = git(repo, "rev-parse", "main");
  writeFileSync(hold("ant"), "");
  accept("ant");
  await checking("ant");
  accept("bee");
  accept("cat");
  // Reserved by `churn merge` itself, whether or not the merge process has run yet.
  assert.deepEqual(inLine(db), slugs);
  rmSync(hold("ant"));

  await assertLanded(db, base, slugs);
  assert.deepEqual(steps(), slugs.flatMap((slug) => [`start ${slug}`, `end ${slug}`]));
  db.close();
});

test("a killed landing's check is stopped before the next, and its restart joins the back", { timeout: TEST_LIMIT_MS }, async () => {
  rmSync(ledger);
  const db = passedOrders(["dog", "eel", "fox"]);
  const base = git(repo, "rev-parse", "main");
  writeFileSync(hold("dog"), "");
  writeFileSync(hold("eel"), "");
  accept("dog");
  await checking("dog");
  accept("eel");
  const [dog] = lineTickets(db, repo);
  writeFileSync(join(root, "prior"), String(dog!.group));
  process.kill(dog!.pid, "SIGKILL");
  // Without a reconcile.
  await checking("eel");
  assert.equal(alive(-dog!.group!), false);

  accept("fox");
  rmSync(hold("dog"));
  assert.equal(churn(["reconcile"]).status, 0);
  assert.deepEqual(inLine(db), ["eel", "fox", "dog"]);
  rmSync(hold("eel"));
  await assertLanded(db, base, ["eel", "fox", "dog"]);
  assert.deepEqual(steps(), ["start dog", "start eel", "end eel", "start fox", "end fox", "start dog", "end dog"]);

  // With nothing waiting in line, a reconcile is what removes the ticket of a dead runner.
  joinLine(db, { orderId: "t/dog", repo, pid: deadPid() });
  assert.equal(churn(["reconcile"]).status, 0);
  assert.deepEqual(inLine(db), []);
  db.close();
});

/** A second project: a repository of its own, whose factory has the id `u`. */
function secondProject() {
  const dir = join(root, "repo2");
  const factory = { ...files, ".factory/factory.yaml": files[".factory/factory.yaml"]!.replace("id: t\n", "id: u\n") };
  for (const [name, text] of Object.entries(factory)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "test");
  git(dir, "config", "user.email", "test@example.invalid");
  git(dir, "config", "commit.gpgsign", "false");
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "factory");
  return dir;
}

/** The place in line of each order that `churn roster` shows, by slug. */
function places(): Record<string, number | null> {
  const result = churn(["roster", "--json"]);
  assert.equal(result.status, 0, result.stderr);
  const orders = JSON.parse(result.stdout).repos.flatMap((shown: any) => shown.orders);
  return Object.fromEntries(orders.map((order: any) => [order.slug, order.linePlace]));
}

test("the roster shows each project's own places, and one project lands while another is held", { timeout: TEST_LIMIT_MS }, async () => {
  rmSync(ledger);
  rmSync(join(root, "prior"));
  const other = secondProject();
  const db = passedOrders(["ant2", "bee2", "cat2"]);
  const db2 = passedOrders(["gnu"], { dir: other, factory: "u" });
  const base = git(repo, "rev-parse", "main");
  for (const slug of ["ant2", "bee2", "gnu"]) writeFileSync(hold(slug), "");
  accept("ant2");
  await checking("ant2");
  accept("bee2");
  accept("cat2");
  const merged = churn(["merge", "u/gnu"]);
  assert.equal(merged.status, 0, merged.stderr);
  await checking("gnu");

  const shown = places();
  assert.deepEqual([shown.ant2, shown.bee2, shown.cat2, shown.gnu], [1, 2, 3, 1]);

  rmSync(hold("gnu"));
  await until(() => !db2.prepare("SELECT 1 FROM merges").get(), "the other project's merge to end");
  assert.equal(db2.prepare("SELECT state FROM orders WHERE slug = 'gnu'").get()!.state, "merged");
  assert.equal(git(other, "show", "main:gnu"), "yes");
  assert.equal(git(repo, "rev-parse", "main"), base);
  assert.equal(places().gnu, null);

  rmSync(hold("ant2"));
  await checking("bee2");
  await until(() => inLine(db)[0] === "bee2", "bee2 to have the turn alone");
  const advanced = places();
  assert.deepEqual([advanced.ant2, advanced.bee2, advanced.cat2], [null, 1, 2]);

  rmSync(hold("bee2"));
  await assertLanded(db, base, ["ant2", "bee2", "cat2"]);
  const cleared = places();
  assert.deepEqual([cleared.ant2, cleared.bee2, cleared.cat2], [null, null, null]);
  db.close();
  db2.close();
});

/** Turns layered checks on for `main`, with the lane and workers that they need. */
function commitLayeredChecks() {
  const factory = files[".factory/factory.yaml"]!.replace(/  checks:\n    fixed: \{ run: (.*) \}\n/, (_, run) =>
    `  layeredChecks: { enabled: true, fullEveryMerges: 1000 }
  checks:
    fixed: { run: ${run}, level: merge }
    typecheck: { run: "true", level: station }
    integration: { run: "true", level: full }
  lanes:
${integrationLane()}`)
    // A required check must be run by a stage.
    .replace("checks: [fixed] }", "checks: [fixed, typecheck, integration] }");
  for (const [name, text] of Object.entries({
    ".factory/factory.yaml": factory,
    ".factory/workers/reviewer/worker.md": worker("review"),
    ...integrationWorker,
  })) {
    mkdirSync(dirname(join(repo, name)), { recursive: true });
    writeFileSync(join(repo, name), text);
  }
  git(repo, "add", ".factory");
  git(repo, "commit", "-q", "-m", "layered checks");
}

// Last, because it changes the factory on `main`.
test("with layered checks a merge keeps its priority through a restart", { timeout: TEST_LIMIT_MS }, async () => {
  rmSync(ledger);
  commitLayeredChecks();
  const db = passedOrders(["hen", "owl", "yak"]);
  const base = git(repo, "rev-parse", "main");
  const [a, b] = ["a", "b"].map((slug) => {
    const { orderId } = createOrder(db, {
      factory: "t", repo, slug, title: slug, goal: "Hold the line.", direct: true, definitionHash: "",
    });
    db.prepare("UPDATE orders SET state = 'cancelled' WHERE order_id = ?").run(orderId);
    return { repo, orderId };
  });
  const held = await takeTurn(db, statePaths(process.env, "t"), a!);
  const ticket = joinLine(db, { ...b!, pid: process.pid });
  for (const slug of ["hen", "owl", "yak"]) accept(slug);
  const shown = () => {
    const at = places();
    return [at.a, at.hen, at.owl, at.b, at.yak];
  };
  assert.deepEqual(shown(), [1, 2, 3, 4, 5]);
  assert.deepEqual(shown(), [1, 2, 3, 4, 5]);

  const { pid } = lineTickets(db, repo).find((waiting) => waiting.orderId === "t/hen")!;
  process.kill(pid, "SIGKILL");
  await until(() => !alive(pid), "hen's merge to end");
  assert.equal(churn(["reconcile"]).status, 0);
  assert.deepEqual(shown(), [1, 5, 2, 4, 3]);
  // The places above come out the same if hen's new ticket is FIFO, because owl and yak use up the bound.
  const again = lineTickets(db, repo).find((waiting) => waiting.orderId === "t/hen" && waiting.pid !== pid)!;
  assert.equal(again.merge, "priority");

  await held.release();
  await until(() => inLine(db).join() === "b,hen", "owl and yak to land");
  const at = places();
  assert.deepEqual([at.b, at.hen], [1, 2]);
  assert.equal(noted().some((line) => line.startsWith("start hen ")), false);

  removeTicket(db, ticket);
  await assertLanded(db, base, ["owl", "yak", "hen"]);
  db.close();
});
