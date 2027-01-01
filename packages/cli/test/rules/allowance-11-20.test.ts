// The rules allowance-11 to allowance-20 of docs/rules-catalogue.md: the second look at the allowance, the order of the
// queue, attempts that the allowance ended, and the reservations of a grant with a spending ceiling.
import { commands, forSeeds, piRuns, printed } from "./project.ts";
import { apiError, limitReached, rejection, resetsAt, said, station, world } from "./allowance-11-20-fixtures.ts";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { Direction, HcDriver, TokenCounts } from "@churn/contracts";
import { createHcStandIn } from "@churn/hc/test-support";
import {
  addInput, addTask, blockOrder, linkWork, nextEvent, orderById, originEvent, recordMergeFailure, reopenDelegated,
  reservationById, settleRejected,
} from "../../src/db.ts";
import {
  beginLaunch, currentAuthority, type Launch, type LaunchBound, settleLaunch, SpendError, spendOf,
} from "../../src/delegated-spend.ts";
import { issueGrant } from "../../src/delegation.ts";
import { wakeQueued } from "../../src/detach.ts";
import { confirmedRejection, settleRejection } from "../../src/rejection.ts";
import { type AttemptRecord, launchAttempt, loadFactory, start } from "../../src/start.ts";
import { eligibleStarts, startAllowances } from "../../src/worker-allowance.ts";

const HOUR = 3_600_000;
const sessionHold = { window: "session", model: null, until: resetsAt };
const ending = { result: "no_report", endedAt: "2026-01-01T00:00:00.000Z", rejection } as const;

test("allowance-11: a claim that the allowance refuses before its launch keeps its place, its event and its attempts", async (t) => {
  const { db, paths, all, allowance, enqueue, wake, launch, queueRows, attemptsOf, used } = station(t);
  const a = enqueue("a");
  const b = enqueue("b");
  const before = queueRows();
  // The wake claims while the allowance is open, which is on hold once the attempt is there.
  let claimed = 0;
  world.listed = () => {
    if (!all("SELECT 1 FROM attempts WHERE result = 'running'").length) return;
    claimed++;
    allowance({ session: 96 });
  };
  await wake(a.orderId);
  world.listed = () => {};

  assert.ok(claimed, "the start was claimed first");
  assert.deepEqual(world.launched, []);
  assert.deepEqual(queueRows(), before);
  assert.deepEqual(attemptsOf(a.orderId).map(({ result, event_id }) => [result, event_id]), [["not_started", null]]);
  assert.equal(used(a.orderId), 0);
  assert.equal(orderById(db, a.orderId).state, "open");
  assert.deepEqual([piRuns.length, commands], [0, []]);

  // It is still ahead of the newer one, and starts for the event that it had.
  allowance();
  assert.deepEqual((await eligibleStarts(db, paths)).map(({ orderId }) => orderId), [a.orderId, b.orderId]);
  const id = await launch(a.orderId);
  assert.deepEqual(attemptsOf(a.orderId).at(-1), { attempt_id: id, event_id: a.eventId, result: "running", allowance: null });
});

test("allowance-12: the oldest eligible start goes first, past an older one that is held", async (t) => {
  const { db, paths, allowance, enqueue, wake, launch, queued, wrapper } = station(t, { workers: 1 });
  const fill = async () => {
    commands.length = 0;
    await wakeQueued(db, paths);
    return commands.splice(0);
  };
  const old = enqueue("old", "planner");
  const newer = enqueue("newer");
  enqueue("newest");
  assert.deepEqual(await fill(), ["wake-run t/old"]);

  allowance({ opus: 96 });
  assert.deepEqual(await fill(), ["wake-run t/newer"]);
  // Even its own wake does not start the held one.
  await wake(old.orderId);
  assert.deepEqual(world.launched, []);
  const id = await launch(newer.orderId);
  assert.deepEqual(queued(), ["t/old#1", "t/newest#1"]);

  // The only worker is taken, so nothing starts, held or not.
  allowance();
  assert.deepEqual(await fill(), []);
  commands.length = 0;
  await wrapper(id, said("OUTCOME: failed"));
  assert.ok(commands.includes("wake-run t/old"), commands.join(", "));
  assert.ok(!commands.includes("wake-run t/newest"), commands.join(", "));
});

test("allowance-12: a queued start is chosen exactly when its allowance and the workers that older ones leave admit it", async (t) => {
  const percent = { open: 10, slow: 85, hold: 96 };
  const levels = ["open", "slow", "hold"] as const;
  const scenarios: {
    seed: number; workers: number; running: number; opus: (typeof levels)[number]; sonnet: (typeof levels)[number]; roles: string[];
  }[] = [];
  forSeeds(60, (random, seed) => {
    scenarios.push({
      seed, workers: 1 + random(4), running: random(3), opus: levels[random(3)]!, sonnet: levels[random(3)]!,
      roles: Array.from({ length: 2 + random(4) }, () => ["planner", "implementer", "stubbed"][random(3)]!),
    });
  });
  let passed = 0;
  for (const { seed, workers, running, opus, sonnet, roles } of scenarios) {
    const { db, paths, allowance, enqueue, direct } = station(t, { workers });
    allowance({ opus: percent[opus], sonnet: percent[sonnet] });
    for (let i = 0; i < running; i++) direct(`running${i}`, "stubbed");
    const level = { planner: opus, implementer: sonnet, stubbed: "open" } as Record<string, string>;
    const expected: string[] = [];
    let skipped = false;
    roles.forEach((role, i) => {
      const { orderId } = enqueue(`q${i}`, role);
      const taken = running + expected.length;
      if (level[role] === "hold" || (level[role] === "slow" && taken > 0) || taken >= workers) {
        skipped ||= taken < workers;
        return;
      }
      if (skipped) passed++;
      expected.push(orderId);
    });
    const chosen = (await eligibleStarts(db, paths)).map(({ orderId }) => orderId);
    assert.deepEqual(chosen, expected, `failed with seed ${seed}`);
  }
  assert.ok(passed > 10, `${passed} passed an older one`);
});

test("allowance-13: a worker that is not on Claude Code starts at hold, and the provider is not asked for it", async (t) => {
  const { repo, paths, allowance, allowanceFile, enqueue, launch } = station(t);
  const { orderId } = enqueue("a", "stubbed");
  const factory = await loadFactory(repo);
  const ask = (...roles: string[]) => startAllowances(factory, repo, paths.top, roles);
  const ungated = { key: "none", level: "open", reason: "" };
  // Fresh, and then so old that a gated worker makes the runtime ask the provider.
  for (const age of [0, HOUR]) {
    allowance({ session: 96 }, age);
    const cached = readFileSync(allowanceFile, "utf8");
    assert.deepEqual(await ask("stubbed"), { stubbed: ungated });
    assert.equal(readFileSync(allowanceFile, "utf8"), cached);
  }
  await launch(orderId);
  assert.deepEqual(world.probes, []);

  // The same reading gates a worker on Claude Code, beside which the other one is still free.
  const both = await ask("stubbed", "implementer");
  assert.deepEqual(both.stubbed, ungated);
  assert.equal(both.implementer!.level, "slow");
  assert.deepEqual(world.probes, [repo]);
  allowance({ session: 96 });
  assert.equal((await ask("implementer")).implementer!.level, "hold");
});

test("allowance-13: no worker of a work installation is gated, and the provider is not asked for one", async (t) => {
  const { repo, paths, allowance, allowanceFile, enqueue, launch, record } = station(t, { side: "work" });
  const orders = [enqueue("a"), enqueue("b", "planner"), enqueue("c", "stubbed")];
  const factory = await loadFactory(repo);
  const ungated = { key: "none", level: "open", reason: "" };
  for (const age of [0, HOUR]) {
    allowance({ session: 96 }, age);
    const cached = readFileSync(allowanceFile, "utf8");
    assert.deepEqual(
      await startAllowances(factory, repo, paths.top, ["implementer", "planner", "stubbed"]),
      { implementer: ungated, planner: ungated, stubbed: ungated },
    );
    for (const { orderId } of age ? orders.slice(1) : orders.slice(0, 1)) await launch(orderId);
    assert.equal(readFileSync(allowanceFile, "utf8"), cached);
  }
  assert.equal(record(world.launched[0]!).gateway, true);
  assert.deepEqual(world.probes, []);
});

test("allowance-14: a rejection is the allowance's only for an unreported Claude Code attempt without a gateway", () => {
  const direction = { apiError: { rejection }, todos: [], recentTools: [], denied: [], refusedCalls: 0 } as Direction;
  const of = (record: Partial<AttemptRecord>, result: string, read: Direction | undefined = direction) =>
    confirmedRejection(record as AttemptRecord, read, result);
  const claude = { harness: "claude-code" };
  for (const result of ["no_report", "over_minutes", "lost"]) {
    assert.deepEqual(of(claude, result), rejection, result);
    assert.equal(of({ harness: "stub" }, result), undefined, result);
    assert.equal(of({}, result), undefined, result);
    assert.equal(of({ ...claude, gateway: true }, result), undefined, result);
    assert.equal(of(claude, result, { ...direction, apiError: {} }), undefined, result);
    assert.equal(of(claude, result, { ...direction, apiError: undefined }), undefined, result);
  }
  assert.equal(confirmedRejection(claude as AttemptRecord, undefined, "lost"), undefined);
  for (const result of ["reported", "over_diff", "not_started", "stopped"]) assert.equal(of(claude, result), undefined, result);
});

const endings: [what: string, transcript: string, options: { role?: string; side?: "work" }, byAllowance: boolean][] = [
  ["on Claude Code that ends in the rejection", said("Working.") + limitReached, {}, true],
  ["on Claude Code that ends in an ordinary API error", said("Working.") + apiError(), {}, false],
  ["on Claude Code that goes on after the rejection", limitReached + said("Going on."), {}, false],
  ["on Claude Code that reports after the rejection", limitReached + said("OUTCOME: failed"), {}, false],
  ["on Claude Code that ends without a report or an error", said("Working."), {}, false],
  ["on another harness that ends in the rejection", said("Working.") + limitReached, { role: "stubbed" }, false],
  ["behind a gateway that ends in the rejection", said("Working.") + limitReached, { side: "work" }, false],
];
for (const [what, transcript, { role, side }, byAllowance] of endings) {
  for (const how of ["its wrapper", "a reconcile after its wrapper was killed"]) {
    test(`allowance-14: an attempt ${what} is ${byAllowance ? "not charged" : "charged"} by ${how}`, async (t) => {
      const { db, enqueue, launch, wrapper, killed, reconciled, used, holds, attemptsOf } = station(t, { side });
      const { orderId } = enqueue("a", role);
      const id = await launch(orderId);
      if (how === "its wrapper") {
        await wrapper(id, transcript);
      } else {
        killed(id, transcript);
        await reconciled();
      }
      const [attempt] = attemptsOf(orderId);
      assert.notEqual(attempt!.result, "running", printed.join("\n"));
      assert.equal(used(orderId), byAllowance ? 0 : 1);
      assert.deepEqual(JSON.parse(attempt!.allowance as string), byAllowance ? rejection : null);
      assert.deepEqual(holds(), byAllowance ? [sessionHold] : []);
      // A charged ending is the foreman's to judge.
      assert.equal(nextEvent(db, orderId)?.eventId, byAllowance ? undefined : `ended:${id}`);
    });
  }
}

test("allowance-15: the hold of the window is on file when the attempt is settled", async (t) => {
  const { db, paths, enqueue, launch, record, runDirOf, holds, attemptsOf } = station(t);
  const { orderId } = enqueue("a");
  const id = await launch(orderId);
  const seen: unknown[] = [];
  db.function("holds_now", () => {
    seen.push(holds());
    return 0;
  });
  db.exec("CREATE TEMP TRIGGER settling BEFORE UPDATE OF allowance ON attempts BEGIN SELECT holds_now(); END");
  assert.deepEqual(holds(), []);

  assert.ok(await settleRejection(db, paths.top, record(id), runDirOf(id), rejection, ending));
  assert.deepEqual(seen, [[sessionHold]]);
  assert.deepEqual(JSON.parse(attemptsOf(orderId)[0]!.allowance as string), rejection);
});

test("allowance-15: an attempt whose hold cannot be recorded stays running, and is settled once it can", async (t) => {
  const { db, allowance, allowanceFile, enqueue, launch, wrapper, reconciled, runDirOf, holds, attemptsOf, queued, used } =
    station(t);
  const { orderId } = enqueue("a");
  const id = await launch(orderId);
  const result = join(runDirOf(id), "attempt-result.json");
  commands.length = 0;
  const code = await wrapper(id, limitReached, () => {
    // Nothing can be read from or renamed onto a directory.
    rmSync(allowanceFile);
    mkdirSync(allowanceFile);
  });
  assert.equal(code, 1);
  const unsettled = () => {
    assert.deepEqual(attemptsOf(orderId).map(({ result, allowance }) => [result, allowance]), [["running", null]]);
    assert.deepEqual([queued(), commands, existsSync(result)], [[], [], false]);
    assert.equal(db.prepare("SELECT 1 FROM events WHERE event_id = ?").get(`ended:${id}`), undefined);
  };
  unsettled();
  assert.deepEqual(await reconciled(), []);
  unsettled();

  rmdirSync(allowanceFile);
  allowance();
  await reconciled();
  assert.deepEqual(holds(), [sessionHold]);
  assert.deepEqual(JSON.parse(attemptsOf(orderId)[0]!.allowance as string), rejection);
  assert.deepEqual([queued(), used(orderId), existsSync(result)], [["t/a#1"], 0, true]);
});

test("allowance-16: a task that the allowance ended is not charged, asks no foreman and is queued again", async (t) => {
  const { db, all, paths, allowance, enqueue, launch, wrapper, wake, used, queueRows, unsettled, attemptsOf } = station(t);
  const { orderId } = enqueue("a");
  const first = await launch(orderId);
  commands.length = 0;
  await wrapper(first, limitReached);

  assert.equal(used(orderId), 0);
  assert.equal(all("SELECT state FROM tasks")[0]!.state, "waiting");
  assert.deepEqual(unsettled(orderId), []);
  assert.deepEqual(
    queueRows().map(({ order_id, n, note, event_id }) => [order_id, n, note, event_id]),
    [[orderId, 1, "mind the note", `ended:${first}`]],
  );
  // Nothing wakes the order while its window is held, and a wake of it asks nobody and starts nothing.
  assert.deepEqual(commands, []);
  await wake(orderId);
  assert.deepEqual(world.launched, [first]);

  allowance();
  await wakeQueued(db, paths);
  assert.deepEqual(commands, ["wake-run t/a"]);
  const second = await launch(orderId);
  assert.equal(attemptsOf(orderId).at(-1)!.event_id, `ended:${first}`);
  // Only the second one counts, which runs.
  assert.deepEqual([second, used(orderId), piRuns.length], ["a/implementer/2", 1, 0]);
});

for (const handed of [true, false]) {
  test(`allowance-16: a direct start of an order that ${handed ? "the foreman has" : "it made itself"} is not queued again`, async (t) => {
    const made = station(t);
    const { db, dir, repo, all, settleAll, wrapper, used, unsettled, queued, holds } = made;
    if (handed) settleAll(made.handed("a").orderId);
    const brief = join(dir, "brief.md");
    writeFileSync(brief, "Do it.\n");
    await start({ role: "implementer", brief, order: "a", repo });
    const [id] = world.launched;
    assert.ok(id, printed.join("\n"));
    commands.length = 0;
    await wrapper(id, limitReached);

    assert.deepEqual(holds(), [sessionHold]);
    assert.deepEqual([used("t/a"), queued(), unsettled("t/a"), commands, piRuns.length], [0, [], [], [], 0]);
    assert.equal(all("SELECT state FROM tasks")[0]!.state, "waiting");
    assert.equal(orderById(db, "t/a").state, "open");
  });
}

test("allowance-17: the third ending by the allowance blocks the order, uncharged and with nothing queued", async (t) => {
  const { db, allowance, enqueue, launch, wrapper, wake, used, queued, unsettled } = station(t);
  const { orderId } = enqueue("a");
  for (const n of [1, 2, 3]) {
    assert.equal(orderById(db, orderId).state, "open");
    await wrapper(await launch(orderId), limitReached);
    assert.equal(used(orderId), 0, `after ${n}`);
    // As if the window had been reset.
    allowance();
  }
  const { state, reason } = orderById(db, orderId);
  assert.deepEqual([state, reason], ["blocked", "the allowance ended task 1 3 times"]);
  assert.deepEqual([queued(), unsettled(orderId)], [[], []]);
  await wake(orderId);
  assert.deepEqual([world.launched.length, piRuns.length], [3, 0]);
});

test("allowance-17: only endings of the same task since the owner's last input count", (t) => {
  const { db, order, started, settleAll, queued } = station(t);
  let blocks = 0;
  let resets = 0;
  let events = 0;
  forSeeds(60, (random, seed) => {
    const { orderId } = order(`s${seed}`);
    for (const role of ["implementer", "planner"]) addTask(db, orderId, { role, brief: "b", checks: [] });
    const counts = [0, 0];
    for (let i = 0; i < 16; i++) {
      const what = random(8);
      if (what === 0) {
        if (Math.max(...counts) > 0) resets++;
        addInput(db, orderId, "Go on.");
        counts.fill(0);
      } else if (what === 1) {
        // The word of a grant is not the owner's.
        settleAll(orderId);
        blockOrder(db, orderId, "stuck");
        assert.ok(reopenDelegated(db, orderId, "Go on.", "grant"));
      } else {
        const task = random(2);
        const id = started(orderId, `e${++events}`, { n: task + 1, attempts: 1, fromQueue: true });
        const blocked = ++counts[task]! >= 3;
        assert.deepEqual(settleRejected(db, id, ending), { newlyBlocked: blocked ? orderById(db, orderId).repo : undefined });
        assert.equal(orderById(db, orderId).state, blocked ? "blocked" : "open");
        assert.equal(queued().includes(`${orderId}#${task + 1}`), !blocked);
        if (!blocked) continue;
        blocks++;
        addInput(db, orderId, "Go on.");
        counts.fill(0);
      }
    }
  });
  assert.ok(blocks > 20 && resets > 20, `${blocks} blocks, ${resets} resets`);
});

test("allowance-18: a retry goes on in the unfinished worktree, unrebased, for the event that started the first attempt", async (t) => {
  const { db, dir, allowance, handed, queue, settleAll, launch, wrapper, brief, attemptsOf } = station(t);
  const { orderId } = handed("a");
  settleAll(orderId);
  const logPath = join(dir, "merge.log");
  writeFileSync(logPath, "MERGE-CHECK-FAILED-HERE\n");
  assert.ok(recordMergeFailure(db, orderId, { cause: "check", commit: "c", checks: [{ name: "unit", logPath }] }, 2));
  const merge = nextEvent(db, orderId)!;
  queue(orderId, merge.eventId);

  const first = await launch(orderId);
  assert.deepEqual(world.rebases, ["main"]);
  assert.match(brief(first), /MERGE-CHECK-FAILED-HERE/);
  assert.doesNotMatch(brief(first), /Continue the unfinished work/);

  let before = first;
  for (const n of [2, 3]) {
    await wrapper(before, limitReached, () => (world.dirty = true));
    allowance();
    const retry = await launch(orderId);
    assert.equal(attemptsOf(orderId).length, n);
    // The stand-in for Git refuses a stash, a reset and a commit.
    assert.deepEqual(world.rebases, ["main"]);
    assert.ok(brief(retry).includes(`The Claude allowance ended the attempt \`${before}\` before it finished.`), brief(retry));
    assert.match(brief(retry), /MERGE-CHECK-FAILED-HERE/);
    const event = { eventId: attemptsOf(orderId).at(-1)!.event_id as string, kind: "attempt_ended", payload: {} } as const;
    assert.equal(event.eventId, `ended:${before}`);
    assert.deepEqual(originEvent(db, event), merge);
    before = retry;
  }
});

test("allowance-18: a retry that finds a clean worktree is rebased, and is told of no unfinished work", async (t) => {
  const { allowance, enqueue, launch, wrapper, brief } = station(t);
  const { orderId } = enqueue("a");
  await wrapper(await launch(orderId), limitReached);
  allowance();
  const retry = await launch(orderId);
  assert.deepEqual(world.rebases, ["main", "main"]);
  assert.doesNotMatch(brief(retry), /Continue the unfinished work/);
});

const priced = (worst: number, cost: LaunchBound["cost"] = () => worst): LaunchBound => ({ worst, cost });
const tokens = (input: number): TokenCounts => ({ input, cacheRead: 0, cacheCreation: 0, output: 0 });

/** A station whose repository has an authority for grants, and a way to put a work order under a new one. */
async function granting(t: TestContext) {
  const made = station(t, { side: "personal" });
  const { db, repo } = made;
  const authority = await currentAuthority(repo, { account: "personal" });
  let grants = 0;
  const delegate = (subjectId: string, ceilingMicros: number | null) => {
    const { grantId } = issueGrant(db, authority, `issue ${++grants}`, {
      level: "outcome",
      outcome: "it works",
      criteria: [{ id: "o1", text: "it works", check: "test", evidence: "automated" }],
      scope: { paths: ["src/**"], leave: [] },
      actions: [],
      choices: [],
      limits: { retries: 1, concurrent: 9, ceilingMicros },
      expiresAt: new Date(Date.now() + HOUR).toISOString(),
    });
    linkWork(db, { subjectId, repo: authority.repo, kind: "order", grantId, scope: { paths: [], leave: [] } });
    return grantId;
  };
  return { ...made, authority, delegate, reservations: () => made.all("SELECT launch_id, worst, state FROM reservations") };
}

const launches: [what: string, bound: LaunchBound | undefined, refused?: "unpriced" | "exhausted"][] = [
  ["that just fits", priced(1000)],
  ["over the ceiling", priced(1001), "exhausted"],
  ["without a price", undefined, "unpriced"],
];
for (const [what, bound, refused] of launches) {
  test(`allowance-19: a worker's launch ${what} ${refused ? "is refused and starts nothing" : "reserves its worst cost first"}`, async (t) => {
    const { db, repo, paths, handed, started, delegate, reservations, attemptsOf, runDirOf } = await granting(t);
    const { orderId, eventId } = handed("a");
    delegate(orderId, 1000);
    const id = started(orderId, eventId, { fromQueue: true });
    const held: unknown[] = [];
    const hc = createHcStandIn({ firstAddress: "t1" }).driver;
    const run = hc.run.bind(hc);
    hc.run = async (request: Parameters<HcDriver["run"]>[0]) => { held.push(reservations()); return run(request); };
    const launch = async () => launchAttempt({ db, hc, paths, factory: await loadFactory(repo), bound: () => bound }, {
      id, order: "a", role: "implementer", repo, title: "a", brief: "b", checks: [], runDir: runDirOf(id), startedAt: "now",
    });
    if (refused) {
      await assert.rejects(launch(), (error) => error instanceof SpendError && error.code === refused);
      assert.deepEqual([held, reservations()], [[], []]);
      assert.equal(attemptsOf(orderId)[0]!.result, "not_started");
    } else {
      assert.equal(await launch(), "t1");
      assert.deepEqual(held, [[{ launch_id: id, worst: 1000, state: "held" }]]);
    }
  });
}

test("allowance-19: a wake launches neither a worker nor the foreman under a ceiling, because neither has a price", async (t) => {
  const { db, enqueue, order, wake, delegate, reservations } = await granting(t);
  const worker = enqueue("a").orderId;
  // Its event is undecided, so its wake asks the foreman.
  const { orderId: asked } = order("b");
  for (const orderId of [worker, asked]) {
    delegate(orderId, 1_000_000);
    await wake(orderId);
    const { state, reason } = orderById(db, orderId);
    assert.equal(state, "blocked");
    assert.match(reason!, /has a spending ceiling, and this launch has no price/);
  }
  assert.deepEqual([world.launched, piRuns.length, reservations()], [[], 0, []]);

  // Without a ceiling both are launched.
  const free = enqueue("c").orderId;
  const { orderId: alsoFree } = order("d");
  for (const orderId of [free, alsoFree]) {
    delegate(orderId, null);
    await wake(orderId);
  }
  assert.deepEqual([world.launched.length, piRuns.length], [1, 1]);
});

test("allowance-19: a launch is refused exactly when it has no price or its worst cost does not fit", async (t) => {
  const { db, delegate, authority } = await granting(t);
  const refusals = { unpriced: 0, exhausted: 0 };
  let taken = 0;
  forSeeds(60, (random, seed) => {
    const subjectId = `s${seed}`;
    const ceiling = 500 + random(1000);
    const grantId = delegate(subjectId, ceiling);
    const open: { launchId: string; worst: number }[] = [];
    let [spent, held] = [0, 0];
    for (let i = 0; i < 20; i++) {
      if (open.length && random(3) === 0) {
        const [{ launchId, worst }] = open.splice(random(open.length), 1) as [(typeof open)[number]];
        const cost = random(worst + 1);
        settleLaunch(db, launchId, tokens(cost), { bound: priced(worst, ({ input }) => input) });
        held -= worst;
        spent += cost;
      } else {
        const worst = [undefined, Number.NaN, -1][random(12)] ?? random(400);
        const isPriced = Number.isSafeInteger(worst) && worst >= 0;
        const bound = random(8) ? priced(worst) : undefined;
        const code = !bound || !isPriced ? "unpriced" : spent + held + worst > ceiling ? "exhausted" : undefined;
        const kind = (["curator", "lead", "foreman", "worker"] as const)[random(4)]!;
        const launch: Launch = { launchId: `${seed}.${i}`, subjectId, kind };
        const begin = () => beginLaunch(db, launch, authority, { bound });
        if (code) {
          assert.throws(begin, (error) => error instanceof SpendError && error.code === code, `${worst} of ${ceiling}`);
          assert.equal(reservationById(db, launch.launchId), undefined);
          refusals[code]++;
        } else {
          assert.equal(begin()?.repeated, false);
          open.push({ launchId: launch.launchId, worst });
          held += worst;
          taken++;
        }
      }
      assert.deepEqual(spendOf(db, grantId), { ceiling, spent, held, available: ceiling - spent - held });
    }
  });
  assert.ok(refusals.unpriced > 20 && refusals.exhausted > 20 && taken > 100, JSON.stringify({ ...refusals, taken }));
});

test("allowance-20: known usage settles a reservation once, for what it cost", async (t) => {
  const { db, delegate, authority } = await granting(t);
  const grantId = delegate("s", 1000);
  const bound = priced(600, ({ input }) => input);
  const launch = (launchId: string): Launch => ({ launchId, subjectId: "s", kind: "worker" });
  beginLaunch(db, launch("1"), authority, { bound });
  settleLaunch(db, "1", tokens(100), { bound });
  const settled = { ceiling: 1000, spent: 100, held: 0, available: 900 };
  assert.deepEqual(spendOf(db, grantId), settled);
  for (const usage of [tokens(100), tokens(500), tokens(0), undefined]) {
    settleLaunch(db, "1", usage, { bound });
    assert.deepEqual(spendOf(db, grantId), settled);
  }
  assert.equal(reservationById(db, "1")!.spent, 100);
  // What it did not cost is free for another launch, and a launch that reserved nothing settles nothing.
  beginLaunch(db, launch("2"), authority, { bound });
  settleLaunch(db, "3", tokens(100), { bound });
  assert.deepEqual(spendOf(db, grantId), { ceiling: 1000, spent: 100, held: 600, available: 300 });
});

const unknowns: [what: string, usage: TokenCounts | undefined, bound: LaunchBound | undefined][] = [
  ["no usage", undefined, priced(600)],
  ["no price for its usage", tokens(1), undefined],
  ["a cost that is no number", tokens(1), priced(600, () => Number.NaN)],
  ["a cost below zero", tokens(1), priced(600, () => -1)],
];
for (const [what, usage, bound] of unknowns) {
  test(`allowance-20: a launch that ends with ${what} keeps its whole reservation held`, async (t) => {
    const { db, delegate, authority } = await granting(t);
    const grantId = delegate("s", 1000);
    const launch = (launchId: string): Launch => ({ launchId, subjectId: "s", kind: "worker" });
    beginLaunch(db, launch("1"), authority, { bound: priced(600) });
    settleLaunch(db, "1", usage, { bound });
    assert.deepEqual(spendOf(db, grantId), { ceiling: 1000, spent: 0, held: 600, available: 400 });
    const { state, spent } = reservationById(db, "1")!;
    assert.deepEqual([state, spent], ["held", null]);
    // It goes on counting against the ceiling.
    assert.throws(
      () => beginLaunch(db, launch("2"), authority, { bound: priced(401) }),
      (error) => error instanceof SpendError && error.code === "exhausted",
    );
  });
}
