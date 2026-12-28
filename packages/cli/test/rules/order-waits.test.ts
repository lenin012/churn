// The rules holds-09 to holds-15 of docs/rules-catalogue.md: what a work order waits for, and how a wait ends.
import { commands, doubles, exitCode, forSeeds, live, newPid, piRuns, project, reaches } from "./project.ts";
import assert from "node:assert/strict";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  blockOrder, cancelOrder, createRequest, handIn, heldForLead, holdOrder, leadRuns, locked, orderById, releaseOrder,
  setMerged,
} from "../../src/db.ts";
import { wakeReleased } from "../../src/detach.ts";
import { leadRun } from "../../src/lead-run.ts";
import { cancel, order as orderCommand } from "../../src/order.ts";
import { wakeRun } from "../../src/wake.ts";

// These prove the scheduled start: the foreman's claim, the queue and the wakes. A direct `churn start` does not wait for
// an unmerged dependency, which is the defect D-03 of the catalogue. No test here covers it.
for (const state of ["open", "blocked", "cancelled"] as const) {
  test(`holds-09: the scheduled start of an order waits for a dependency that is ${state}`, async (t) => {
    const { db, order, withTask, start, attempts, queued, unsettled, reconciled, waits } = project(t);
    const merged = order("merged").orderId;
    const dependency = order("dependency").orderId;
    const { orderId, eventId } = withTask("a", { dependsOn: [merged, dependency] });
    if (state === "blocked") blockOrder(db, dependency, "stuck");
    if (state === "cancelled") assert.deepEqual(cancelOrder(db, dependency).woken, []);
    setMerged(db, merged, "c");
    assert.deepEqual(waits(orderId), [[dependency, null]]);

    assert.equal(await exitCode(() => wakeRun(orderId)), 0);
    assert.deepEqual([unsettled(orderId), piRuns.length], [[eventId], 0]);
    assert.deepEqual(start(orderId, eventId), { queued: true });
    assert.equal(await exitCode(() => wakeRun(orderId)), 0);
    assert.deepEqual(start(orderId, eventId, { fromQueue: true }), { queued: true });
    assert.ok(!(await reconciled()).includes(`wake-run ${orderId}`));
    assert.deepEqual([attempts(orderId), queued()], [0, [`${orderId}#1`]]);
  });
}

test("holds-09: the scheduled start of an order happens exactly when all of its dependencies have merged", (t) => {
  const { db, order, withTask, start } = project(t);
  const seen = { started: 0, queued: 0 };
  forSeeds(40, (random, seed) => {
    const states = Array.from({ length: 1 + random(3) }, () => ["merged", "merged", "open", "blocked", "cancelled"][random(5)]!);
    const dependsOn = states.map((_, i) => order(`s${seed}-${i}`).orderId);
    const { orderId, eventId } = withTask(`s${seed}`, { dependsOn });
    states.forEach((state, i) => {
      if (state === "merged") setMerged(db, dependsOn[i]!, "c");
      if (state === "blocked") blockOrder(db, dependsOn[i]!, "stuck");
      if (state === "cancelled") cancelOrder(db, dependsOn[i]!);
    });
    const ready = states.every((state) => state === "merged");
    assert.equal("attemptId" in start(orderId, eventId), ready, states.join(", "));
    seen[ready ? "started" : "queued"]++;
  });
  assert.ok(seen.started > 3 && seen.queued > 3, JSON.stringify(seen));
});

for (const wake of ["the merge's own wake", "a reconcile, when that wake was lost"]) {
  test(`holds-10: a queued start happens once after the last merge, by ${wake}`, async (t) => {
    const { db, paths, order, withTask, start, started, attempts, settleAll, pass, reconciled } = project(t);
    const dependsOn = [order("first").orderId, order("last").orderId];
    const { orderId, eventId } = withTask("a", { dependsOn });
    assert.deepEqual(start(orderId, eventId), { queued: true });
    settleAll(orderId);
    const woken = async () => {
      if (wake.startsWith("a reconcile")) return reconciled();
      commands.length = 0;
      await wakeReleased(db, paths);
      return commands.splice(0);
    };

    setMerged(db, dependsOn[0]!, "c");
    assert.deepEqual(await woken(), []);
    setMerged(db, dependsOn[1]!, "c");
    assert.deepEqual(await woken(), [`wake-run ${orderId}`]);

    const id = started(orderId, eventId, { fromQueue: true });
    // A second wake finds the event used.
    assert.deepEqual(start(orderId, eventId, { fromQueue: true }), { refused: "this event has already started an attempt" });
    assert.deepEqual(await woken(), []);
    pass(id);
    settleAll(orderId);
    assert.deepEqual(await woken(), []);
    assert.equal(attempts(orderId), 1);
  });
}

test("holds-10: a lost wake of an order that the foreman has not seen is made up for until its event is handled", async (t) => {
  const { db, order, settleAll, reconciled } = project(t);
  const dependency = order("dependency").orderId;
  settleAll(dependency);
  const { orderId } = order("a", { dependsOn: [dependency] });
  assert.deepEqual(await reconciled(), []);

  setMerged(db, dependency, "c");
  assert.deepEqual(await reconciled(), [`wake-run ${orderId}`]);
  // That one was lost too.
  assert.deepEqual(await reconciled(), [`wake-run ${orderId}`]);
  settleAll(orderId);
  assert.deepEqual(await reconciled(), []);
});

test("holds-11: the lead's new waits replace its earlier ones, and leave the waits between slices", (t) => {
  const { order, waits, leadWaits } = project(t);
  const a = order("a").orderId;
  const b = order("b").orderId;
  const c = order("c").orderId;
  const slice = order("slice", { dependsOn: [a] }).orderId;

  leadWaits({ [slice]: [a, b], [c]: [a] }, "one");
  assert.deepEqual([waits(slice), waits(c)], [[[a, null], [b, "one"]], [[a, "one"]]]);
  leadWaits({ [slice]: [c] }, "two");
  assert.deepEqual([waits(slice), waits(c)], [[[a, null], [c, "two"]], []]);
  leadWaits({});
  assert.deepEqual([waits(slice), waits(c)], [[[a, null]], []]);
});

test("holds-11: the lead makes neither a released nor a started order wait", (t) => {
  const { db, order, direct, waits, leadWaits } = project(t);
  const a = order("a").orderId;
  const b = order("b").orderId;
  const released = order("released").orderId;
  const running = order("running").orderId;
  releaseOrder(db, released);
  direct("running");

  leadWaits({ [released]: [a], [b]: [a] });
  assert.deepEqual([waits(released), waits(b)], [[], [[a, "why"]]]);
  assert.throws(() => leadWaits({ [b]: [], [running]: [a] }), /has started and cannot be made to wait/);
  // The whole answer is refused, so the earlier waits stay.
  assert.deepEqual([waits(running), waits(b)], [[], [[a, "why"]]]);
});

test("holds-11: the lead's waits are refused exactly when they make a cycle, and then change nothing", (t) => {
  const { order, waits, leadWaits } = project(t);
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
    let lead: [string, string][] = [];
    for (let round = 0; round < 5; round++) {
      const asked = Object.fromEntries(ids.map((id) => [id, ids.filter(() => random(7) === 0)]));
      const edges = Object.entries(asked).flatMap(([from, to]) => to.map((on): [string, string] => [from, on]));
      if (ids.some((id) => reaches([...required, ...edges], id, id))) {
        assert.throws(() => leadWaits(asked), /make a cycle/);
        refused++;
      } else {
        leadWaits(asked);
        lead = edges;
        taken++;
      }
      for (const id of ids) {
        const expected = [...required, ...lead].flatMap(([from, on]) => (from === id ? [on] : []));
        assert.deepEqual(waits(id).map(([on]) => on).sort(), [...new Set(expected)].sort());
      }
    }
  });
  assert.ok(refused > 15 && taken > 15, `${refused} refused, ${taken} taken`);
});

test("holds-11: the lead closes no cycle with an owner's hold", (t) => {
  const { db, order, waits, leadWaits } = project(t);
  const a = order("a").orderId;
  const b = order("b").orderId;
  holdOrder(db, a, "owner", b);
  assert.throws(() => leadWaits({ [b]: [a] }), /make a cycle/);
  assert.deepEqual(waits(b), []);
});

test("holds-12: a lead's wait of an outside order on a slice is a wait on the order that lands the feature", (t) => {
  const { db, repo, order, waits, leadWaits } = project(t);
  const requestId = createRequest(db, { repo, text: "x" });
  db.prepare("UPDATE requests SET state = 'drafted' WHERE request_id = ?").run(requestId);
  const slice = (id: string) => ({ id, title: id, slug: id, goal: "g", after: [], kind: "fix", need: "n", files: [] });
  const brief = { need: "n", decisions: { follows: [], needs_adr: null }, assumptions: [], slices: [], settled: [] };
  const landing = { title: "Land", slug: "land", goal: "g", brief: "b", role: "implementer", checks: [], files: [] };
  const [one, two, lands] = handIn(
    db, requestId, { id: "t", hash: "h" }, () => [slice("one"), slice("two")],
    () => ({ title: "f", target: "churn/f", brief, landing }),
  ).map(({ orderId }) => orderId) as [string, string, string];
  const outside = order("outside").orderId;

  leadWaits({ [outside]: [one, two], [two]: [one] });
  assert.deepEqual(waits(outside), [[lands, "why"]]);
  // Between the slices of one feature the wait stays as the lead gave it.
  assert.deepEqual(waits(two), [[one, "why"]]);

  setMerged(db, one, "c");
  setMerged(db, two, "c");
  assert.deepEqual(waits(outside), [[lands, "why"]]);
  setMerged(db, lands, "c");
  assert.deepEqual(waits(outside), []);
});

/** `churn order` in the project's repository. Returns the order's id. */
async function ordered({ dir, repo }: ReturnType<typeof project>, slug: string) {
  const goalFile = join(dir, "goal.md");
  writeFileSync(goalFile, "The goal.\n");
  await orderCommand({ title: slug, goalFile, repo, slug, direct: false });
  return `t/${slug}`;
}

test("holds-13: in a factory with a lead a new order waits for the lead's run", async (t) => {
  const made = project(t, { lead: true });
  const { db, repo, unsettled, reconciled } = made;
  const orderId = await ordered(made, "a");
  assert.deepEqual(commands, [`lead-run ${repo}`]);
  assert.equal(heldForLead(db, orderId), true);

  const [eventId] = unsettled(orderId);
  assert.equal(await exitCode(() => wakeRun(orderId)), 0);
  assert.deepEqual(await reconciled(), []);
  assert.deepEqual([unsettled(orderId), piRuns.length], [[eventId], 0]);
});

test("holds-13: without a lead a new order is woken at once", async (t) => {
  const made = project(t);
  const orderId = await ordered(made, "a");
  assert.deepEqual(commands, [`wake-run ${orderId}`]);
  assert.equal(heldForLead(made.db, orderId), false);
});

test("holds-13: the lead's run asks no model for one unfinished order, and one for two", async (t) => {
  const made = project(t, { lead: true });
  const { db, repo } = made;
  const merged = made.order("merged").orderId;
  setMerged(db, merged, "c");
  const first = await ordered(made, "first");
  commands.length = 0;
  assert.equal(await exitCode(() => leadRun(repo)), 0);
  assert.equal(piRuns.length, 0);
  assert.equal(heldForLead(db, first), false);
  assert.deepEqual(commands, [`wake-run ${first}`]);

  await ordered(made, "second");
  await exitCode(() => leadRun(repo));
  assert.equal(piRuns.length, 1);
});

test("holds-14: a repository has one lead run at a time, and another repository is not held up", async (t) => {
  const { db, paths, repo, repository, order } = project(t, { lead: true });
  const elsewhere = repository("elsewhere");
  const orders = ["a", "b"].map((slug) => order(slug, { leadPid: newPid() }).orderId);
  const other = order("other", { repo: elsewhere, leadPid: newPid() }).orderId;
  const lead = join(paths.root, "lead");
  const held = () => (existsSync(lead) ? readdirSync(lead) : [])
    .filter((name) => name.endsWith(".lock") && locked(join(lead, name)));
  let late = "";
  doubles.pi = async () => {
    // The lead of `repo` is at work.
    const own = held();
    assert.equal(own.length, 1);
    assert.equal(await exitCode(() => leadRun(elsewhere)), 0);
    assert.equal(heldForLead(db, other), false);
    assert.deepEqual(held(), own);
    assert.deepEqual(orders.map((id) => heldForLead(db, id)), [true, true]);
    late = order("late", { leadPid: newPid() }).orderId;
    return 1;
  };
  t.after(() => (doubles.pi = () => 1));

  assert.equal(await exitCode(() => leadRun(repo)), 1);
  assert.equal(piRuns.length, 1);
  assert.deepEqual(held(), []);
  // What was handed in during the run is left to the next one.
  assert.deepEqual([...orders, late].map((id) => heldForLead(db, id)), [false, false, true]);
  doubles.pi = () => 1;
  await exitCode(() => leadRun(repo));
  assert.equal(heldForLead(db, late), false);
});

test("holds-14: a lead's run that fails drops the lead's waits and lets the orders start", async (t) => {
  const { db, repo, order, waits, leadWaits } = project(t, { lead: true });
  const a = order("a").orderId;
  const b = order("b", { leadPid: newPid() }).orderId;
  const slice = order("slice", { dependsOn: [a], leadPid: newPid() }).orderId;
  leadWaits({ [b]: [a], [slice]: [b] });

  assert.equal(await exitCode(() => leadRun(repo)), 1);
  assert.equal(piRuns.length, 1);
  assert.deepEqual([waits(b), waits(slice)], [[], [[a, null]]]);
  assert.deepEqual(leadRuns(db), []);
  // The required wait stays, so the slice is not woken.
  assert.deepEqual(commands.sort(), [`wake-run ${a}`, `wake-run ${b}`]);
});

test("holds-14: a lead's run that dies drops the lead's waits and lets the orders start", async (t) => {
  const { db, order, waits, leadWaits, settleAll, reconciled } = project(t, { lead: true });
  const a = order("a").orderId;
  settleAll(a);
  const pid = newPid();
  const b = order("b", { leadPid: pid }).orderId;
  leadWaits({ [b]: [a] });

  assert.deepEqual(await reconciled(), []);
  assert.deepEqual([heldForLead(db, b), waits(b)], [true, [[a, "why"]]]);
  live.delete(pid);
  assert.deepEqual(await reconciled(), [`wake-run ${b}`]);
  assert.deepEqual([heldForLead(db, b), waits(b)], [false, []]);
});

test("holds-15: a cancel removes the lead's waits on the order, and wakes only what nothing else holds", async (t) => {
  const { db, order, waits, leadWaits, all, settleAll, reconciled } = project(t);
  const target = order("target").orderId;
  const other = order("other").orderId;
  settleAll(other);
  const free = order("free").orderId;
  const led = order("led").orderId;
  const required = order("required", { dependsOn: [target] }).orderId;
  const held = order("held").orderId;
  const blocked = order("blocked").orderId;
  const leadRunning = order("lead-running", { leadPid: newPid() }).orderId;
  leadWaits({ [free]: [target], [led]: [target, other], [held]: [target], [blocked]: [target], [leadRunning]: [target] });
  holdOrder(db, held, "owner");
  blockOrder(db, blocked, "stuck");

  await cancel(target);
  assert.deepEqual(commands, [`wake-run ${free}`]);
  assert.equal(orderById(db, target).state, "cancelled");
  assert.deepEqual(all("SELECT * FROM order_dependencies WHERE depends_on = ? AND reason IS NOT NULL", target), []);
  assert.deepEqual([free, led, required].map(waits), [[], [[other, "why"]], [[target, null]]]);
  // A lost wake is made up for, and still only that one.
  assert.deepEqual(await reconciled(), [`wake-run ${free}`]);
});
