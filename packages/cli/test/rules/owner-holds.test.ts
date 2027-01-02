// The rules holds-01 to holds-08 of docs/rules-catalogue.md: what an owner's hold stops, and how it ends.
import { doubles, exitCode, forSeeds, hcWith, live, newPid, piRuns, project, reaches } from "./project.ts";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { HcTerminal } from "@churn/contracts";
import {
  addInput, addMerge, blockOrder, cancelOrder, finishAttempt, HELD, holdOrder, mergeRefusal, nextEvent, orderById,
  ownerHold, pendingStops, queuedStart, releaseOrder, replyStep, retireTask, setAttemptGroup, setMerged, setTerminal,
  settleStopped, settleUnlessHeld,
} from "../../src/db.ts";
import { finishStop } from "../../src/reconcile.ts";
import { wakeRun } from "../../src/wake.ts";

test("holds-01: a held order refuses a direct start, which works again after the release", (t) => {
  const { db, order, direct, attempts } = project(t);
  const { orderId } = order("a");
  holdOrder(db, orderId, "owner");

  assert.throws(
    () => direct("a"),
    (error: Error) => error.message.startsWith(HELD) && error.message.includes(`churn release ${orderId}`),
  );
  assert.equal(attempts(orderId), 0);
  releaseOrder(db, orderId);
  direct("a");
  assert.equal(attempts(orderId), 1);
});

test("holds-01: a held order queues the foreman's start, and only the release lets it start", async (t) => {
  const { db, withTask, start, started, attempts, queued, reconciled } = project(t);
  const { orderId, eventId } = withTask("a");
  holdOrder(db, orderId, "owner");

  assert.deepEqual(start(orderId, eventId), { queued: true });
  assert.deepEqual(start(orderId, eventId, { fromQueue: true }), { queued: true });
  assert.deepEqual(await reconciled(), []);
  assert.deepEqual([attempts(orderId), queued()], [0, [`${orderId}#1`]]);

  releaseOrder(db, orderId);
  assert.deepEqual(await reconciled(), [`wake-run ${orderId}`]);
  started(orderId, eventId, { fromQueue: true });
  assert.deepEqual([attempts(orderId), queued()], [1, []]);
});

test("holds-01: a held order that could merge is refused to the owner and the foreman until the hold ends", (t) => {
  const { db, withTask, started, pass, all } = project(t);
  const { orderId, eventId } = withTask("a");
  pass(started(orderId, eventId));
  assert.equal(mergeRefusal(db, orderId, "owner"), undefined);
  holdOrder(db, orderId, "owner");

  for (const by of ["owner", "foreman"] as const) {
    const refusal = addMerge(db, orderId, by, () => assert.fail("the merge started"));
    assert.ok(refusal?.startsWith(HELD), refusal);
  }
  assert.deepEqual(all("SELECT * FROM merges"), []);
  releaseOrder(db, orderId);
  assert.equal(addMerge(db, orderId, "owner", newPid), undefined);
  assert.equal(all("SELECT * FROM merges").length, 1);
});

test("holds-02: a refused hold changes nothing and stops nothing", (t) => {
  const { db, order, withTask, started, leadWaits, all } = project(t);
  const { orderId, eventId } = withTask("a");
  const waiter = order("waiter", { dependsOn: [orderId] }).orderId;
  const led = order("led").orderId;
  const held = order("held").orderId;
  const other = order("other", { repo: "/other" }).orderId;
  const cancelled = order("cancelled").orderId;
  const merged = order("merged").orderId;
  const merging = order("merging").orderId;
  const deadMerge = order("dead-merge").orderId;
  cancelOrder(db, cancelled);
  setMerged(db, merged, "c");
  leadWaits({ [led]: [orderId] });
  holdOrder(db, held, "owner", led);
  started(orderId, eventId);
  // `leftover` records a merge of an order that has no task.
  addMerge(db, merging, "owner", newPid, { leftover: true });
  const dead = newPid();
  addMerge(db, deadMerge, "owner", () => dead, { leftover: true });
  live.delete(dead);

  const records = () =>
    ["orders", "holds", "tasks", "attempts", "events", "queued_starts"].map((table) => all(`SELECT * FROM ${table}`));
  const before = records();
  const refusals: [order: string, until: string | undefined, RegExp][] = [
    [merged, undefined, /is merged/],
    [cancelled, undefined, /is cancelled/],
    [merging, undefined, /a merge that has not ended/],
    [deadMerge, undefined, /a merge that has not ended/],
    [orderId, orderId, /until itself/],
    [orderId, cancelled, /is cancelled/],
    [orderId, other, /another project/],
    [orderId, "t/unknown", /no work order/],
    // Over a required wait, a lead's wait, and a hold.
    [orderId, waiter, /make a cycle/],
    [orderId, led, /make a cycle/],
    [orderId, held, /make a cycle/],
  ];
  for (const [target, until, message] of refusals) {
    assert.throws(() => holdOrder(db, target, "owner", until), message);
    assert.deepEqual(records(), before);
  }
  assert.equal(holdOrder(db, orderId, "owner", merging).held, true);
});

test("holds-02: a hold until another order is refused exactly when it closes a cycle", (t) => {
  const { db, order } = project(t);
  let refused = 0;
  let taken = 0;
  forSeeds(25, (random, seed) => {
    const ids: string[] = [];
    const required: [string, string][] = [];
    for (let i = 0; i < 5; i++) {
      const dependsOn = ids.filter(() => random(4) === 0);
      const { orderId } = order(`s${seed}-${i}`, { dependsOn });
      ids.push(orderId);
      required.push(...dependsOn.map((on): [string, string] => [orderId, on]));
    }
    const holds = new Map<string, string>();
    for (let i = 0; i < 12; i++) {
      const held = ids[random(5)]!;
      const until = ids[random(5)]!;
      if (held === until) continue;
      // The new hold takes the place of the old one.
      const others = [...holds].filter(([from]) => from !== held);
      if (reaches([...required, ...others], until, held)) {
        assert.throws(() => holdOrder(db, held, "owner", until), /make a cycle/);
        refused++;
      } else {
        holdOrder(db, held, "owner", until);
        holds.set(held, until);
        taken++;
      }
      for (const id of ids) assert.equal(ownerHold(db, id)?.until, holds.get(id));
    }
  });
  assert.ok(refused > 20 && taken > 20, `${refused} refused, ${taken} taken`);
});

test("holds-03: a hold stops the running attempt, which is not charged and gives the foreman no event", async (t) => {
  const { db, withTask, start, started, all, settleAll, unsettled, reconciled } = project(t);
  const { orderId, eventId } = withTask("a");
  const id = started(orderId, eventId, { attempts: 1 });
  settleAll(orderId);

  assert.deepEqual(holdOrder(db, orderId, "owner"), { held: true, stopped: [id] });
  assert.deepEqual(
    all("SELECT result, stopped_by FROM attempts WHERE attempt_id = ?", id),
    [{ result: "stopped", stopped_by: "hold" }],
  );
  assert.equal(settleStopped(db, id), true);
  // A late end of its wrapper gives none either.
  finishAttempt(db, id, false);
  assert.deepEqual(unsettled(orderId), []);
  assert.deepEqual(all("SELECT * FROM events WHERE kind = 'attempt_ended'"), []);
  assert.deepEqual(await reconciled(), []);

  // The one attempt that the task may have is still there, and an attempt that fails by itself uses it up.
  releaseOrder(db, orderId);
  const again = started(orderId, eventId, { attempts: 1, fromQueue: true });
  finishAttempt(db, again, false);
  assert.deepEqual(unsettled(orderId), [`ended:${again}`]);
  assert.deepEqual(start(orderId, `ended:${again}`, { attempts: 1 }), { refused: "task 1 has no attempts left" });
});

/** A stopped attempt of an order whose hold is lifted, so that only the stop keeps it from starting. */
function stopping(t: Parameters<typeof project>[0]) {
  const made = project(t);
  const { db, withTask, started, start, direct, all, queued } = made;
  const { orderId, eventId } = withTask("a");
  const id = started(orderId, eventId);
  const { starter_pid } = all("SELECT starter_pid FROM attempts")[0]!;
  holdOrder(db, orderId, "owner");
  releaseOrder(db, orderId);
  const taskState = () => all("SELECT state FROM tasks")[0]!.state;
  /** The order starts nothing, and the task still runs. */
  const waits = () => {
    assert.equal(taskState(), "running");
    assert.deepEqual(pendingStops(db).map((stop) => stop.attemptId), [id]);
    assert.throws(() => direct("a"), /still being stopped/);
    assert.throws(() => direct("a", "planner"), /still being stopped/);
    assert.ok("refused" in start(orderId, "another"));
    assert.deepEqual(queued(), []);
  };
  const free = () => {
    assert.equal(taskState(), "waiting");
    assert.deepEqual([pendingStops(db), queued()], [[], [`${orderId}#1`]]);
    started(orderId, eventId, { fromQueue: true });
  };
  return { ...made, id, starter: starter_pid as number, waits, free };
}

test("holds-04: a stopped attempt's task runs until its terminal and its process group are gone", async (t) => {
  const { db, paths, id, waits, free } = stopping(t);
  setTerminal(db, id, "t1");
  const group = newPid();
  setAttemptGroup(db, id, group);
  waits();

  // Without an answer of hc nothing is known to be gone.
  const silent = hcWith({ list: () => Promise.reject(new Error("no hc")) });
  assert.equal(await finishStop(db, silent, paths, id, { fill: false }), false);
  waits();

  const seen: string[] = [];
  const hc = hcWith({
    list: async (labels) => {
      assert.deepEqual(labels, { "churn.state": paths.root, "churn.attempt": id });
      return [{ address: "t1", state: "live" } as HcTerminal];
    },
    kill: async (address) => {
      waits();
      seen.push(address);
    },
  });
  doubles.signalled = (pid) => {
    waits();
    seen.push(`group ${pid === group}`);
    live.delete(pid);
  };
  t.after(() => (doubles.signalled = () => {}));
  assert.equal(await finishStop(db, hc, paths, id, { fill: false }), true);
  assert.deepEqual(seen, ["t1", "group true"]);
  free();
});

test("holds-04: a stopped attempt without a terminal waits for its starter, which may still make one", async (t) => {
  const { db, paths, id, starter, waits, free } = stopping(t);
  assert.equal(await finishStop(db, hcWith(), paths, id, { fill: false }), false);
  waits();
  live.delete(starter);
  assert.equal(await finishStop(db, hcWith(), paths, id, { fill: false }), true);
  free();
});

test("holds-05: a hold until another order ends when that order merges", async (t) => {
  const { db, order, unsettled, reconciled } = project(t);
  const target = order("target").orderId;
  const { orderId, eventId } = order("a");
  holdOrder(db, orderId, "owner", target);
  assert.equal(ownerHold(db, orderId)!.until, target);
  assert.ok(!(await reconciled()).includes(`wake-run ${orderId}`));

  setMerged(db, target, "c");
  assert.equal(ownerHold(db, orderId), undefined);
  assert.deepEqual(unsettled(orderId), [eventId]);
  assert.deepEqual(await reconciled(), [`wake-run ${orderId}`]);
});

test("holds-05: a hold until another order stays when that order is cancelled", async (t) => {
  const { db, order, direct, reconciled } = project(t);
  const target = order("target").orderId;
  const { orderId } = order("a");
  holdOrder(db, orderId, "owner", target);

  const { woken, waiting } = cancelOrder(db, target);
  assert.deepEqual(woken, []);
  assert.deepEqual(waiting.map(({ order, next }) => [order, next]), [[orderId, `churn release ${orderId}`]]);
  assert.equal(ownerHold(db, orderId)!.until, target);
  assert.throws(() => direct("a"), new RegExp(HELD));
  assert.deepEqual(await reconciled(), []);

  releaseOrder(db, orderId);
  assert.deepEqual(await reconciled(), [`wake-run ${orderId}`]);
});

for (const end of ["release", "merge"] as const) {
  test(`holds-06: a ${end} queues each task that the hold stopped once, one at a time`, (t) => {
    const { db, order, direct, started, pass, queued } = project(t);
    const target = order("target").orderId;
    const { orderId } = order("a");
    const stopped = [direct("a", "planner"), direct("a", "implementer")];
    assert.deepEqual(holdOrder(db, orderId, "owner", target), { held: true, stopped });
    for (const id of stopped) settleStopped(db, id);
    assert.deepEqual(queued(), []);

    if (end === "release") releaseOrder(db, orderId);
    else setMerged(db, target, "c");
    for (const n of [1, 2]) {
      assert.deepEqual(queued(), [`${orderId}#${n}`]);
      releaseOrder(db, orderId);
      assert.deepEqual(queued(), [`${orderId}#${n}`]);
      const id = started(orderId, queuedStart(db, orderId)!.event.eventId, { n, fromQueue: true });
      // While it runs, the other one waits.
      releaseOrder(db, orderId);
      assert.deepEqual(queued(), []);
      pass(id);
    }
    releaseOrder(db, orderId);
    assert.deepEqual(queued(), []);
  });
}

test("holds-06: a stopped task that was started some other way is not queued again", (t) => {
  const { db, withTask, started, queued } = project(t);
  const { orderId, eventId } = withTask("a");
  const id = started(orderId, eventId);
  holdOrder(db, orderId, "owner");
  settleStopped(db, id);
  // A blocked order resumes nothing at its release.
  blockOrder(db, orderId, "stuck");
  releaseOrder(db, orderId);
  assert.deepEqual(queued(), []);

  const other = started(orderId, addInput(db, orderId, "Go on."));
  finishAttempt(db, other, false);
  releaseOrder(db, orderId);
  assert.deepEqual(queued(), []);
});

for (const retired of [false, true]) {
  test(`holds-06: a stopped task that has failed is ${retired ? "not queued once it is retired" : "queued again"}`, (t) => {
    const { db, order, direct, pass, queued } = project(t);
    const { orderId } = order("a");
    const id = direct("a", "planner");
    pass(direct("a", "implementer"));
    holdOrder(db, orderId, "owner");
    settleStopped(db, id);
    // Only a failed task is retired. No command fails one that a hold stopped, so the test does.
    db.prepare("UPDATE tasks SET state = 'failed' WHERE n = 1").run();
    if (retired) retireTask(db, orderId, 1, { by: "owner", reason: "superseded", reviewRoles: [] });

    releaseOrder(db, orderId);
    assert.deepEqual(queued(), retired ? [] : [`${orderId}#1`]);
  });
}

test("holds-07: a release ends the hold and the lead's waits, for good, and leaves the required waits", (t) => {
  const { db, order, waits, leadWaits } = project(t);
  const required = order("required").orderId;
  const led = order("led").orderId;
  const { orderId } = order("a", { dependsOn: [required] });
  leadWaits({ [orderId]: [led] });
  holdOrder(db, orderId, "owner");
  assert.deepEqual(waits(orderId), [[required, null], [led, "why"]]);

  assert.deepEqual(releaseOrder(db, orderId), {
    slug: "a",
    wake: false,
    releasedHold: { until: null },
    removedLeadWaits: [{ order: led, reason: "why" }],
    remaining: [{ order: required, why: `it waits for ${required}, which is open`, next: null }],
  });
  assert.equal(ownerHold(db, orderId), undefined);
  assert.deepEqual(waits(orderId), [[required, null]]);
  leadWaits({ [orderId]: [led] });
  assert.deepEqual(waits(orderId), [[required, null]]);

  setMerged(db, required, "c");
  assert.deepEqual(releaseOrder(db, orderId), {
    slug: "a", wake: true, releasedHold: null, removedLeadWaits: [], remaining: [],
  });
});

test("holds-07: a release leaves a block as it is", (t) => {
  const { db, order, waits, leadWaits } = project(t);
  const led = order("led").orderId;
  const { orderId } = order("a");
  leadWaits({ [orderId]: [led] });
  holdOrder(db, orderId, "owner");
  blockOrder(db, orderId, "stuck");

  assert.deepEqual(releaseOrder(db, orderId), {
    slug: "a",
    wake: false,
    releasedHold: { until: null },
    removedLeadWaits: [{ order: led, reason: "why" }],
    remaining: [{ order: orderId, why: "stuck", next: null }],
  });
  assert.deepEqual([ownerHold(db, orderId), waits(orderId)], [undefined, []]);
  const { state, reason } = orderById(db, orderId);
  assert.deepEqual([state, reason], ["blocked", "stuck"]);
});

test("holds-07: a release reports a timed hold and the lead's wait that it ended", (t) => {
  const { db, order, leadWaits } = project(t);
  const target = order("target").orderId;
  const led = order("led").orderId;
  const { orderId } = order("a");
  leadWaits({ [orderId]: [led] }, "both change the parser");
  holdOrder(db, orderId, "owner", target);

  assert.deepEqual(releaseOrder(db, orderId), {
    slug: "a",
    wake: true,
    releasedHold: { until: target },
    removedLeadWaits: [{ order: led, reason: "both change the parser" }],
    remaining: [],
  });
});

test("holds-07: a release reports a lead's wait without a hold", (t) => {
  const { db, order, leadWaits } = project(t);
  const led = order("led").orderId;
  const { orderId } = order("a");
  leadWaits({ [orderId]: [led] }, "");

  assert.deepEqual(releaseOrder(db, orderId), {
    slug: "a", wake: true, releasedHold: null, removedLeadWaits: [{ order: led, reason: "" }], remaining: [],
  });
});

test("holds-07: a release reports an indefinite hold apart from no hold", (t) => {
  const { db, order } = project(t);
  const { orderId } = order("a");
  holdOrder(db, orderId, "owner");

  const nothing = { slug: "a", wake: true, removedLeadWaits: [], remaining: [] };
  assert.deepEqual(releaseOrder(db, orderId), { ...nothing, releasedHold: { until: null } });
  assert.deepEqual(releaseOrder(db, orderId), { ...nothing, releasedHold: null });
});

test("holds-07: a release reports no hold or lead wait that a merge had already ended", (t) => {
  const { db, order, leadWaits } = project(t);
  const target = order("target").orderId;
  const led = order("led").orderId;
  const { orderId } = order("a");
  leadWaits({ [orderId]: [led] });
  holdOrder(db, orderId, "owner", target);
  setMerged(db, target, "c");
  setMerged(db, led, "d");

  assert.deepEqual(releaseOrder(db, orderId), {
    slug: "a", wake: true, releasedHold: null, removedLeadWaits: [], remaining: [],
  });
});

test("holds-07: a release reports a block with its step, and a required wait beside it", (t) => {
  const { db, order } = project(t);
  const required = order("required").orderId;
  const { orderId } = order("a", { dependsOn: [required] });
  blockOrder(db, orderId, "stuck", replyStep(orderId));

  assert.deepEqual(releaseOrder(db, orderId), {
    slug: "a",
    wake: false,
    releasedHold: null,
    removedLeadWaits: [],
    remaining: [
      { order: required, why: `it waits for ${required}, which is open`, next: null },
      { order: orderId, why: "stuck", next: replyStep(orderId).next },
    ],
  });
});

test("holds-07: a release says that a cancelled prerequisite needs a replacement", (t) => {
  const { db, order } = project(t);
  const required = order("required").orderId;
  const { orderId } = order("a", { dependsOn: [required] });
  cancelOrder(db, required);

  assert.deepEqual(releaseOrder(db, orderId), {
    slug: "a",
    wake: false,
    releasedHold: null,
    removedLeadWaits: [],
    remaining: [{
      order: required,
      why: `it requires ${required}, which is cancelled: \`churn release\` does not lift this, and the work needs ` +
        "a replacement or replanning",
      next: `replan the dependent work: run \`churn cancel ${orderId}\` and hand in the replacement`,
    }],
  });
});

test("holds-07: a release reports a run of the lead apart from the waits it removed", (t) => {
  const { db, order, leadWaits } = project(t);
  const led = order("led").orderId;
  const { orderId } = order("a", { leadPid: newPid() });
  leadWaits({ [orderId]: [led] });

  assert.deepEqual(releaseOrder(db, orderId), {
    slug: "a",
    wake: false,
    releasedHold: null,
    removedLeadWaits: [{ order: led, reason: "why" }],
    remaining: [{ order: orderId, why: "it waits for a run of the lead", next: null }],
  });
});

test("holds-08: a wake of a held order keeps its events, and the one after the release handles them", async (t) => {
  const { db, order, unsettled } = project(t);
  const { orderId, eventId } = order("a");
  holdOrder(db, orderId, "owner");
  const reply = addInput(db, orderId, "Go on.");

  assert.equal(await exitCode(() => wakeRun(orderId)), 0);
  assert.deepEqual([unsettled(orderId), piRuns.length], [[eventId, reply], 0]);
  assert.equal(orderById(db, orderId).state, "open");

  releaseOrder(db, orderId);
  await exitCode(() => wakeRun(orderId));
  // The stand-in of pi fails, so the foreman is asked about the first event only.
  assert.equal(piRuns.length, 1);
  assert.ok(Object.values(piRuns[0]!).some((value) => value.includes(eventId)));
});

test("holds-08: a wake does not try the queued start of a held order, whose failure would block it", async (t) => {
  const { db, repo, withTask, start, queued } = project(t);
  const { orderId, eventId } = withTask("a");
  holdOrder(db, orderId, "owner");
  assert.deepEqual(start(orderId, eventId), { queued: true });
  rmSync(join(repo, ".factory"), { recursive: true });

  assert.equal(await exitCode(() => wakeRun(orderId)), 0);
  assert.deepEqual([orderById(db, orderId).state, queued()], ["open", [`${orderId}#1`]]);
  releaseOrder(db, orderId);
  await exitCode(() => wakeRun(orderId));
  assert.deepEqual([orderById(db, orderId).state, queued()], ["blocked", []]);
});

test("holds-08: an event that was handled when the hold came is kept too", (t) => {
  const { db, order, unsettled } = project(t);
  const { orderId, eventId } = order("a");
  const settle = () => settleUnlessHeld(db, orderId, eventId, "idle", { review: false, gate: false });
  holdOrder(db, orderId, "owner");

  assert.deepEqual(settle(), { held: true });
  assert.deepEqual(unsettled(orderId), [eventId]);
  assert.equal(orderById(db, orderId).state, "open");
  releaseOrder(db, orderId);
  assert.equal(nextEvent(db, orderId)!.eventId, eventId);
  assert.deepEqual(settle(), { held: false, blocked: true });
});

test("holds-08: a wake does not block a held order for being idle, and blocks it once released", async (t) => {
  const { db, order, settleAll } = project(t);
  const { orderId } = order("a");
  settleAll(orderId);
  holdOrder(db, orderId, "owner");

  assert.equal(await exitCode(() => wakeRun(orderId)), 0);
  assert.equal(orderById(db, orderId).state, "open");
  releaseOrder(db, orderId);
  assert.equal(await exitCode(() => wakeRun(orderId)), 0);
  assert.equal(orderById(db, orderId).state, "blocked");
  assert.match(orderById(db, orderId).reason!, /took no action/);
});
