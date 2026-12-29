// The rules allowance-01 to allowance-10 of docs/rules-catalogue.md: what a reading of the Claude allowance means, how it
// is asked for and stored, and which starts it lets through. The rule allowance-02 is proved by the two threshold tests of
// packages/definition/test/unit/user-config.test.ts.
import {
  at, entry, evaluate, held, MS, onSubscription, provider, row, SECRET, session, store, weekly,
} from "./allowance-01-10-fixtures.ts";
import { forSeeds } from "./project.ts";
import assert from "node:assert/strict";
import { once } from "node:events";
import { chmodSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { Worker } from "node:worker_threads";
import { readClaudeUsage } from "@churn/agents";
import type { AccountAllowance, AllowanceHold, AllowanceWindow } from "@churn/contracts";
import { refreshAllowance } from "../../src/allowance.ts";
import { lock, orderById } from "../../src/db.ts";

const level = (...args: Parameters<typeof evaluate>) => evaluate(...args).level;

test("allowance-01: a window is slow from slowPercent and on hold from holdPercent, both inclusive", () => {
  for (const thresholds of [{ slowPercent: 80, holdPercent: 95 }, { slowPercent: 10, holdPercent: 20.5 }]) {
    const { slowPercent, holdPercent } = thresholds;
    const cases = [
      [0, "open"], [slowPercent - 0.1, "open"], [slowPercent, "slow"], [holdPercent - 0.1, "slow"], [holdPercent, "hold"], [100, "hold"],
    ] as const;
    for (const [percent, expected] of cases) {
      assert.equal(level(entry([session(percent), weekly(0)]), { thresholds }), expected, `session ${percent}`);
      assert.equal(level(entry([session(0), weekly(percent)]), { thresholds }), expected, `weekly ${percent}`);
      assert.equal(level(entry([weekly(0), row("weekly_scoped", percent, "Sonnet")]), { thresholds }), expected, `scoped ${percent}`);
    }
  }
});

test("allowance-01: hold wins over slow, whichever window ends last", () => {
  for (const [slowEnds, holdEnds] of [[60, 600], [600, 60]] as const) {
    const windows = [session(94, at(slowEnds)), weekly(95, at(holdEnds))];
    const hold = { level: "hold", window: "weekly_all", model: null, until: at(holdEnds) };
    assert.deepEqual(evaluate(entry(windows)), hold);
    assert.deepEqual(evaluate(entry(windows.toReversed())), hold);
    // Also a hold that was recorded before, whose window reads slow now.
    const recorded = entry([session(94, at(slowEnds)), weekly(85)], { holds: [held("weekly_all", -5, holdEnds)] });
    assert.deepEqual(evaluate(recorded), hold);
  }
});

test("allowance-01: the most used window decides", () => {
  const seen = { open: 0, slow: 0, hold: 0 };
  forSeeds(60, (random) => {
    const percents = [random(101), random(101), random(101)] as const;
    const [a, b, c] = percents;
    const most = Math.max(...percents);
    const expected = most >= 95 ? "hold" : most >= 80 ? "slow" : "open";
    assert.equal(level(entry([session(a), weekly(b), row("weekly_scoped", c, "Sonnet")])), expected, percents.join(", "));
    seen[expected]++;
  });
  assert.ok(Object.values(seen).every((count) => count > 3), JSON.stringify(seen));
});

const low = [session(10), weekly(10)];
const failed = { startedAt: at(-1), endedAt: at(-1) };
const unusable: Record<string, AccountAllowance | undefined> = {
  "missing, with no entry": undefined,
  "missing, with an empty entry": { holds: [] },
  "missing, while the first probe runs": { probe: { startedAt: at(-1), endedAt: null }, holds: [] },
  "failed, with no earlier reading": { probe: failed, holds: [] },
  "failed, after a good reading": { ...entry(low, { readAt: -2 }), probe: failed },
  "incomplete, with no window": entry([]),
  "incomplete, with no weekly window": entry([session(10)]),
  "incomplete, with a weekly window that has reset": entry([session(10), weekly(10, at(0))]),
  "incomplete, with a session window that has reset": entry([session(10, at(0)), weekly(10)]),
  "stale by a millisecond": entry(low, { readAt: -5 - MS }),
  "stale, and at the hold threshold": entry([session(99), weekly(99)], { readAt: -6 }),
};
for (const [name, value] of Object.entries(unusable)) {
  test(`allowance-03: a reading that is ${name} is slow, and hold while a hold applies`, () => {
    assert.deepEqual(evaluate(value), { level: "slow" });
    const withHold = (hold: AllowanceHold) => level({ ...value, holds: [hold] });
    assert.equal(withHold(held("session", -30, 60)), "hold");
    assert.equal(withHold(held("weekly_all", -30, null)), "hold");
    assert.equal(withHold(held("weekly_scoped", -30, 60, "Sonnet")), "hold");
    // One of another model does not apply.
    assert.equal(withHold(held("weekly_scoped", -30, 60, "Opus")), "slow");
  });
}

test("allowance-03: a complete reading is open until it is more than 5 minutes old", () => {
  assert.equal(level(entry(low), { minutes: 0 }), "open");
  assert.equal(level(entry(low), { minutes: 5 }), "open");
  assert.equal(level(entry(low), { minutes: 5 + MS }), "slow");
});

const badAnswers: Record<string, () => Promise<AllowanceWindow[] | undefined>> = {
  "is no reading": async () => undefined,
  "is an error": async () => { throw new Error(SECRET); },
  "has a window that is malformed": async () => [...low, row("weekly_scoped", NaN, "Opus")],
};
for (const [name, answer] of Object.entries(badAnswers)) {
  test(`allowance-03: an answer of the provider that ${name} is slow, and hold while a recorded hold applies`, async () => {
    const { refresh, hold, reads } = store();
    assert.equal(level(await refresh(0, low)), "open");
    assert.equal(level(await refresh(6, answer), { minutes: 6 }), "slow");
    hold(held("session", 6, 60));
    assert.equal(level(await refresh(8, answer), { minutes: 8 }), "hold");
    assert.equal(reads(), 3);
  });
}

test("allowance-04: a window of one model counts only for the models of its family", () => {
  const cases: [label: string, model: string, applies: boolean][] = [
    ["Opus", "opus", true],
    ["Opus", "claude-opus-5-6", true],
    ["Opus 5", "claude-opus-5-6", true],
    ["Fable", "Fable", true],
    ["Fable", "claude-fable-5-2", true],
    ["Opus", "sonnet", false],
    ["Opus 5", "claude-sonnet-5-6", false],
    ["Fable", "opus", false],
    ["Fable", "default", false],
  ];
  for (const [label, model, applies] of cases) {
    const why = `${label} for ${model}`;
    const read = (percent: number, resetsAt?: string) =>
      level(entry([...low, row("weekly_scoped", percent, label, resetsAt)]), { model });
    assert.equal(read(96), applies ? "hold" : "open", why);
    assert.equal(read(85), applies ? "slow" : "open", why);
    // One that has reset makes the reading incomplete.
    assert.equal(read(10, at(-1)), applies ? "slow" : "open", why);
    const recorded = entry(low, { holds: [held("weekly_scoped", -30, 60, label)] });
    assert.equal(level(recorded, { model }), applies ? "hold" : "open", why);
    // A window of the whole account counts for every model.
    assert.equal(level(entry([session(96), weekly(10)]), { model }), "hold", why);
  }
});

/** The holds after a reading of the provider at a time, over one recorded hold. */
async function after(hold: AllowanceHold, minutes: number, windows: AllowanceWindow[]) {
  const made = store();
  made.hold(hold);
  const { holds } = await made.refresh(minutes, windows);
  assert.deepEqual(made.entry()!.holds, holds);
  assert.equal(made.reads(), 1);
  return holds;
}

test("allowance-05: a hold ends only by a reading after its reset and its start, below the threshold", async () => {
  const hold = held("session", 0, 10);
  const below = [session(94.9), weekly(10)];
  for (const minutes of [-1, 0, 5, 10 - MS, 10]) assert.deepEqual(await after(hold, minutes, below), [hold], `${minutes}`);
  assert.deepEqual(await after(hold, 10 + MS, below), []);

  // A hold may begin after its reset, or have no known one.
  for (const late of [held("session", 20, 10), held("session", 20, null)]) {
    assert.deepEqual(await after(late, 20, below), [late]);
    assert.deepEqual(await after(late, 20 + MS, below), []);
  }

  // A reading that does not say that its window is below the threshold ends nothing.
  const scoped = held("weekly_scoped", 0, 10, "Opus");
  assert.deepEqual(await after(hold, 11, [weekly(10)]), [hold]);
  assert.deepEqual(await after(hold, 11, [session(10, at(11)), weekly(10)]), [hold]);
  assert.deepEqual(await after(scoped, 11, [...low, row("weekly_scoped", 10, "Fable")]), [scoped]);
  assert.deepEqual(await after(hold, 11, [session(95, at(300)), weekly(10)]), [held("session", 0, 300)]);
});

test("allowance-05: the time of the reset alone does not end a hold", async () => {
  const { hold, entry, refresh } = store();
  hold(held("session", 0, 10));
  assert.equal(level(entry(), { minutes: 1000 }), "hold");
  assert.equal(level(await refresh(1000, undefined), { minutes: 1000 }), "hold");
  assert.equal(level(await refresh(1001, [session(10, at(2000)), weekly(10, at(2000))]), { minutes: 1001 }), "open");
});

test("allowance-05: a reading at the threshold extends a hold and never shortens it", async () => {
  const cases: [until: number | null, resetsAt: number | null, expected: number | null][] = [
    [60, 90, 90], [60, 60 + MS, 60 + MS], [60, 60, 60], [60, 30, 60], [60, null, 60], [null, 90, null],
  ];
  for (const [until, resetsAt, expected] of cases) {
    const windows = [session(95, resetsAt === null ? null : at(resetsAt)), weekly(10)];
    assert.deepEqual(await after(held("session", 0, until), 5, windows), [held("session", 0, expected)], `${until}, ${resetsAt}`);
  }
});

test("allowance-05: recording a hold again extends it and never shortens it", () => {
  const cases: [first: AllowanceHold, second: AllowanceHold, expected: AllowanceHold][] = [
    [held("session", 0, 60), held("session", 5, 90), held("session", 5, 90)],
    [held("session", 5, 60), held("session", 0, 30), held("session", 5, 60)],
    [held("session", 0, 60), held("session", 5, null), held("session", 5, null)],
    [held("session", 0, null), held("session", 5, 90), held("session", 5, null)],
  ];
  for (const [first, second, expected] of cases) {
    const { hold, entry } = store();
    hold(first);
    hold(second);
    assert.deepEqual(entry()!.holds, [expected]);
  }
});

test("allowance-06: the provider is asked at most once a minute for each account", async () => {
  const { refresh, reads } = store();
  await refresh(0, undefined);
  await refresh(1 - MS, low);
  assert.equal(reads(), 1);
  // Another account has a minute of its own.
  await refresh(1 - MS, undefined, "b");
  assert.equal(reads(), 2);

  await refresh(1, undefined);
  assert.equal(reads(), 3);
  await refresh(2 - 2 * MS, low, "b");
  assert.equal(reads(), 3);
  await refresh(2 - MS, low);
  assert.equal(reads(), 3);
  await refresh(2, low);
  assert.equal(reads(), 4);
});

for (const [name, answer] of [["a reading", low], ["a failure", undefined]] as const) {
  test(`allowance-06: callers at the same time share one answer, which is ${name}`, async () => {
    const { refresh, reads, entry } = store();
    const asked = Promise.withResolvers<AllowanceWindow[] | undefined>();
    let answered = 0;
    const callers = [1, 2, 3].map(async () => {
      const value = await refresh(0, () => asked.promise);
      answered++;
      return value;
    });
    // The probe of one account keeps no caller of another waiting.
    assert.equal(level(await refresh(0, low, "b")), "open");
    await turn();
    assert.deepEqual([reads(), answered, entry()!.probe], [2, 0, { startedAt: at(0), endedAt: null }]);

    asked.resolve(answer && [...answer]);
    const values = await Promise.all(callers);
    assert.equal(reads(), 2);
    for (const value of values) {
      assert.deepEqual(value, entry());
      assert.deepEqual(value.reading, answer && { readAt: at(0), windows: answer });
    }
  });
}

test("allowance-07: for an account that may not run in the repository, nothing is asked, read or written", async () => {
  const { top, config, repo, files, text, hold } = store();
  provider.windows = low;
  for (const account of ["c", "nobody"]) {
    await assert.rejects(refreshAllowance(top, config, account, repo));
    await assert.rejects(readClaudeUsage(config, account, repo));
  }
  assert.deepEqual([provider.ran, files()], [[], undefined]);

  // Also beside what is stored, which would have to be asked for again.
  hold(held("session", -20, -10), "c");
  const before = text();
  await assert.rejects(refreshAllowance(top, config, "c", repo));
  assert.deepEqual([provider.ran, text()], [[], before]);

  // The same reader does all of it for an account that may.
  assert.deepEqual((await refreshAllowance(top, config, "a", repo)).reading!.windows, low);
  assert.deepEqual(provider.ran, ["print-secret", "claude"]);
  assert.ok(!text().includes(SECRET));
});

test("allowance-08: the file and its directory are private to the user", async () => {
  const { top, file, refresh, hold, files } = store();
  const mode = (path: string) => statSync(path).mode & 0o777;
  await refresh(0, low);
  assert.deepEqual([mode(top), mode(file)], [0o700, 0o600]);
  // A write makes it private again.
  chmodSync(file, 0o644);
  hold(held("session", 0, 60));
  assert.equal(mode(file), 0o600);
  assert.deepEqual(files(), ["allowance.json", "allowance.lock"]);
});

test("allowance-08: only the known fields are stored and given", async () => {
  const { file, refresh, hold, entry, text } = store();
  const extra = { token: SECRET };
  await refresh(0, [{ ...session(96), ...extra }, weekly(10)]);
  hold({ ...held("weekly_all", 0, 60), ...extra } as AllowanceHold);
  const known = {
    probe: { startedAt: at(0), endedAt: at(0) },
    reading: { readAt: at(0), windows: [session(96), weekly(10)] },
    holds: [held("session", 0, 600), held("weekly_all", 0, 60)],
  };
  assert.deepEqual(JSON.parse(text()), { version: 1, claude: { a: known } });

  // What another program put there is not given, and the next write drops it.
  const { probe, reading, holds } = known;
  const dirty = {
    probe: { ...probe, ...extra },
    reading: { ...reading, ...extra, windows: reading.windows.map((window) => ({ ...window, ...extra })) },
    holds: holds.map((hold) => ({ ...hold, ...extra })),
    ...extra,
  };
  writeFileSync(file, JSON.stringify({ version: 1, claude: { a: dirty }, ...extra }));
  assert.deepEqual(entry(), known);
  hold(held("session", 0, null), "b");
  assert.deepEqual(JSON.parse(text()), { version: 1, claude: { a: known, b: { holds: [held("session", 0, null)] } } });
});

test("allowance-08: writes at the same time are all kept", { timeout: 60_000 }, async (t) => {
  const { top, entry } = store();
  // Threads of this process, because one thread cannot begin a write while another of its own waits for the lock.
  const code = `
    const { parentPort, workerData } = require("node:worker_threads");
    import(workerData.src).then(({ recordHold }) => {
      parentPort.postMessage("writing");
      for (const hold of workerData.holds) recordHold(workerData.top, "a", hold);
    });`;
  const src = new URL("../../src/allowance.ts", import.meta.url).href;
  const batches = [0, 1, 2, 3].map((thread) =>
    Array.from({ length: 20 }, (_, n) => held("weekly_scoped", 0, 60, `Model ${thread}-${n}`)));

  // While the lock is held, every thread begins its first write and none can end it.
  const release = lock(join(top, "allowance.lock"));
  let exits: Promise<unknown[]>[];
  try {
    const threads = batches.map((holds) => new Worker(code, { eval: true, workerData: { src, top, holds } }));
    t.after(() => Promise.all(threads.map((thread) => thread.terminate())));
    exits = threads.map((thread) => once(thread, "exit"));
    await Promise.all(threads.map((thread) => once(thread, "message")));
    assert.equal(entry(), undefined);
  } finally {
    release();
  }
  assert.deepEqual(await Promise.all(exits), batches.map(() => [0]));
  const models = (holds: AllowanceHold[]) => holds.map(({ model }) => model).sort();
  assert.deepEqual(models(entry()!.holds), models(batches.flat()));
});

test("allowance-08: a hold recorded while the provider is asked is kept", async () => {
  const { refresh, hold, entry } = store();
  const during = held("weekly_all", 0, 60);
  await refresh(0, async () => {
    hold(during);
    hold(during, "b");
    return [session(96), weekly(10)];
  });
  assert.deepEqual(entry()!.holds, [during, held("session", 0, 600)]);
  assert.deepEqual(entry("b")!.holds, [during]);
});

const opus = (percent: number) => [...low, row("weekly_scoped", percent, "Opus", at(60))];
const opusKey = JSON.stringify(["claude", "personal", "opus"]);

test("allowance-09: on hold the foreman's start is queued, and its order is not blocked", async (t) => {
  const { db, waiting, foremanStarts, claim, queue, attempts, taskStates, eligible, clock } = onSubscription(t, opus(95));
  const a = waiting("a", "planner");
  assert.match(await foremanStarts("a", a), /on hold: the weekly_scoped Opus window, .* Do not block the order\. Stop now\./);
  const queued = [{ order_id: a.orderId, n: 1, event_id: a.eventId, allowance_key: opusKey }];
  const waits = () => {
    assert.deepEqual(queue(), queued);
    assert.equal(orderById(db, a.orderId).state, "open");
    assert.deepEqual([attempts(a.orderId), taskStates(a.orderId)], [0, ["waiting"]]);
  };
  waits();
  assert.deepEqual(await eligible(), []);
  assert.ok("queued" in (await claim(a.orderId, a.eventId, true)));
  waits();

  // The window does not apply to a worker on another model.
  const b = waiting("b", "implementer");
  assert.match(await foremanStarts("b", b), /^attempt b\/implementer\/1 starts/);
  assert.deepEqual(queue(), queued);

  // After the reset, the queued start goes on by itself.
  provider.windows = [...low, row("weekly_scoped", 10, "Opus")];
  clock(61);
  assert.deepEqual(await eligible(), [a.orderId]);
  assert.ok("attemptId" in (await claim(a.orderId, a.eventId, true)));
  assert.deepEqual([queue(), attempts(a.orderId)], [[], 1]);
});

test("allowance-09: on hold a direct start is refused, and leaves no order, task or attempt", async (t) => {
  const { waiting, churnStart, claimDirect, records } = onSubscription(t, opus(95));
  waiting("existing", "implementer");
  const before = records();
  for (const slug of ["new", "existing"]) {
    await assert.rejects(churnStart(slug, "planner"), /on hold: the weekly_scoped Opus window, .*No attempt was started/);
    assert.deepEqual(records(), before, slug);
  }
  assert.equal(await claimDirect("new", "implementer"), "new/implementer/1");
});

test("allowance-10: a slow start is queued while another task of its factory runs", async (t) => {
  const { db, withTask, started, pass, waiting, foremanStarts, claim, queue, attempts, taskStates, eligible } = onSubscription(t, opus(80));
  const busy = withTask("busy");
  const running = started(busy.orderId, busy.eventId);
  const a = waiting("a", "planner");
  assert.match(await foremanStarts("a", a), /on slow: the weekly_scoped Opus window, .*only one task of the factory runs at a time/);
  assert.deepEqual(queue(), [{ order_id: a.orderId, n: 1, event_id: a.eventId, allowance_key: opusKey }]);
  assert.equal(orderById(db, a.orderId).state, "open");
  assert.deepEqual([attempts(a.orderId), taskStates(a.orderId)], [0, ["waiting"]]);
  assert.deepEqual(await eligible(), []);

  // Only its own verdict counts: one that is open starts beside them.
  const open = waiting("open", "implementer");
  assert.ok("attemptId" in (await claim(open.orderId, open.eventId)));
  assert.deepEqual(await eligible(), []);

  pass(running);
  assert.deepEqual(await eligible(), []);
  pass("open/implementer/1");
  assert.deepEqual(await eligible(), [a.orderId]);
  assert.ok("attemptId" in (await claim(a.orderId, a.eventId, true)));
  assert.deepEqual(queue(), []);
});

test("allowance-10: of two slow starts in the queue, one is woken at a time", async (t) => {
  const { withTask, started, pass, waiting, claim, eligible } = onSubscription(t, opus(80));
  const busy = withTask("busy");
  const running = started(busy.orderId, busy.eventId);
  const [first, second] = [waiting("first", "planner"), waiting("second", "planner")];
  for (const { orderId, eventId } of [first, second]) assert.ok("queued" in (await claim(orderId, eventId)));
  pass(running);
  assert.deepEqual(await eligible(), [first.orderId]);
  assert.ok("attemptId" in (await claim(first.orderId, first.eventId, true)));
  assert.deepEqual(await eligible(), []);
});

test("allowance-10: a slow direct start is refused while another task of its factory runs, and leaves nothing", async (t) => {
  const { withTask, started, pass, churnStart, claimDirect, records } = onSubscription(t, opus(80));
  const busy = withTask("busy");
  const running = started(busy.orderId, busy.eventId);
  const before = records();
  for (const slug of ["new", "busy"]) {
    await assert.rejects(churnStart(slug, "planner"), /on slow: the weekly_scoped Opus window, .*No attempt was started/);
    assert.deepEqual(records(), before, slug);
  }
  pass(running);
  assert.equal(await claimDirect("new", "planner"), "new/planner/1");
});

for (const other of ["nothing", "a task of another factory"]) {
  test(`allowance-10: a slow start goes on while ${other} runs`, async (t) => {
    const { repository, withTask, started, waiting, claim, claimDirect, queue, pass, taskStates } = onSubscription(t, opus(80));
    let elsewhere: string | undefined;
    if (other !== "nothing") {
      const busy = withTask("busy", { factory: "u", repo: repository("other") });
      started(busy.orderId, busy.eventId);
      elsewhere = busy.orderId;
    }
    const a = waiting("a", "planner");
    const claimed = await claim(a.orderId, a.eventId);
    assert.ok("attemptId" in claimed, JSON.stringify(claimed));
    assert.deepEqual(queue(), []);
    pass(claimed.attemptId);
    assert.equal(await claimDirect("direct", "planner"), "direct/planner/1");
    if (elsewhere) assert.deepEqual(taskStates(elsewhere), ["running"]);
  });
}
