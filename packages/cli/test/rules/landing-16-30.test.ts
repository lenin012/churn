// The rules landing-16 to landing-30 of docs/rules-catalogue.md: how features, killed merges, the test line, the merge
// policy, project homes and grants decide a landing. landing-26 is proved by ../unit/owner-revision.test.ts.
import { type Changes, factoryFile, factoryYaml, foreman, landing, someFiles } from "./landing-16-30-fixtures.ts";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

const { doubles, exitCode, forSeeds, live, newPid, project } = await import("./project.ts");
const {
  addMerge, claimRun, completeHomePatch, grantTurn, joinLine, linkWork, mergeRefusal, orderById, projectedLine,
  recordDecision, removeMerge, removeTicket, setTicketGroup,
} = await import("../../src/db.ts");
const { authorityOf } = await import("../../src/admission.ts");
const { issueGrant, pauseGrant, revokeGrant } = await import("../../src/delegation.ts");
const { fullCheck } = await import("../../src/full-check.ts");
const { takeTurn } = await import("../../src/test-line.ts");

type Landing = ReturnType<typeof landing>;

/** Longer than a waiting merge takes to look at the line again. */
const A_LOOK = 500;

test("landing-16 without a project home, a named check that is no longer declared stops every merge", async (t) => {
  // A change of the declared checks does not get past it either.
  const otherChecks = { [factoryFile]: factoryYaml({ checks: { test: {}, extra: {} } }) };
  const cases: ["owner" | "foreman", Changes?][] = [["owner"], ["foreman"], ["owner", otherChecks]];
  for (const [by, change] of cases) {
    const l = landing(t, { checks: { test: {} } }, { change });
    l.work(change ? ["gone"] : ["test", "gone"]);
    await l.merge(by);
    l.stopped(/check "gone" is no longer declared/, l.first);
    if (change) assert.deepEqual(l.checks(), []);
  }
});

test("landing-16 with a project home, a named check that is no longer declared is dropped", async (t) => {
  for (const by of ["owner", "foreman"] as const) {
    const l = landing(t, {}, { home: { checks: { test: {} } } });
    l.work(["gone"]);
    await l.merge(by);
    l.landed(l.git.at("churn/a"));
    assert.deepEqual(l.checks(), ["test"]);
  }
});

test("landing-17 a slice lands on its feature's branch with an approved review, and no check runs", async (t) => {
  const l = landing(t, { checks: { test: {} }, review: true }, { kind: "slice" });
  // It would stop the merge if it ran.
  l.git.failing.add("test");
  l.work(["test"]);
  l.review();
  await l.merge("foreman");
  l.landed(l.git.at("churn/a"));
  assert.deepEqual(l.checks(), []);
  assert.equal(l.git.at("main"), l.first);
});

test("landing-17 a slice without an approved review of its exact change does not land", async (t) => {
  const l = landing(t, { review: true }, { kind: "slice" });
  l.work();
  assert.match(l.ask("owner")!, /the change has no review/);
  l.review("changes_requested");
  assert.match(l.ask("owner")!, /the latest review asked for changes/);
  l.review();
  l.git.commit("churn/a", { "b.txt": "b" });
  await l.merge();
  assert.deepEqual(l.failures(), [{ cause: "review" }]);
  assert.equal(l.git.at(l.target), l.first);
});

test("landing-17 a slice does not land in a factory without a review stage", async (t) => {
  const l = landing(t, {}, { kind: "slice" });
  l.work();
  await l.merge();
  l.stopped(/a slice lands only in a factory with a review stage/, l.first);
});

const feature = (t: TestContext, kind: "whole" | "landing") => {
  const l = landing(t, { checks: { typecheck: {}, test: {}, lint: {} }, review: true }, { kind });
  l.work(["typecheck"]);
  if (kind === "whole") l.review();
  l.work(["typecheck"], "tester-fixer");
  return l;
};

test("landing-18 the whole feature lands on the default branch only once every declared check passed on that commit", async (t) => {
  for (const kind of ["whole", "landing"] as const) {
    const l = feature(t, kind);
    // No task named it.
    l.git.failing.add("lint");
    await l.merge();
    assert.equal(l.git.at("main"), l.first);
    assert.deepEqual(l.failures().map(({ cause, checks }) => [cause, checks[0].name]), [["check", "lint"]]);

    l.git.failing.clear();
    l.git.commit("main", { "b.txt": "b" });
    await l.merge();
    const head = l.git.at("churn/a");
    l.landed(head);
    assert.deepEqual(l.git.ran, ["typecheck", "test", "lint"].map((check) => ({ check, commit: head })), kind);
  }
});

test("landing-18 a standalone order needs only the checks that its tasks name", async (t) => {
  const l = landing(t, { checks: { typecheck: {}, test: {}, lint: {} } });
  l.work(["typecheck"]);
  await l.merge();
  l.landed(l.git.at("churn/a"));
  assert.deepEqual(l.checks(), ["typecheck"]);
});

test("landing-19 a merge killed after its fast-forward records the commit that landed, however far the target went on", async (t) => {
  const l = landing(t, { checks: { test: {} } });
  l.work(["test"]);
  await l.killed("pushed");
  const commit = l.git.at("churn/a");
  assert.deepEqual([orderById(l.db, l.orderId).state, l.git.at("main"), l.record()], ["open", commit, [commit]]);
  // The project now wants a review, which this order never had.
  const needsReview = factoryYaml({ checks: { test: {} }, review: true });
  writeFileSync(join(l.repo, factoryFile), needsReview);
  l.git.commit("main", { [factoryFile]: needsReview });
  const tip = l.git.commit("main", { "c.txt": "c" });
  await l.restarted();
  l.landed(commit, tip);
  assert.deepEqual([l.git.rebases, l.checks()], [0, []]);
});

test("landing-19 a slice killed after its fast-forward is finished from its own record, unless its branch went on", async (t) => {
  for (const wentOn of [false, true]) {
    const l = landing(t, { review: true }, { kind: "slice" });
    l.work();
    l.review();
    await l.killed("pushed");
    const commit = l.git.at("churn/a");
    const tip = l.git.commit(wentOn ? "churn/a" : l.target, { "b.txt": "b" });
    await l.restarted();
    assert.equal(l.git.rebases, wentOn ? 1 : 0);
    if (wentOn) assert.deepEqual([orderById(l.db, l.orderId).state, l.failures()], ["open", [{ cause: "review" }]]);
    else l.landed(commit, tip);
  }
});

test("landing-19 a merge killed before its fast-forward is an ordinary merge again", async (t) => {
  for (const kind of ["standalone", "slice"] as const) {
    const l = landing(t, { review: true }, { kind });
    l.work();
    l.review();
    await l.killed("pushing");
    assert.equal(l.git.at(l.target), l.first);
    await l.restarted();
    l.landed(l.git.at("churn/a"));
    assert.equal(l.git.rebases, 1, kind);
  }
});

test("landing-19 the record finishes no order that was cancelled, worked on or moved since, or whose target is gone", async (t) => {
  const killed = async () => {
    const l = landing(t);
    l.work();
    await l.killed("pushed");
    return l;
  };

  const cancelled = await killed();
  cancelled.db.prepare("UPDATE orders SET state = 'cancelled' WHERE order_id = ?").run(cancelled.orderId);
  const { removed } = cancelled.git;
  await cancelled.restarted();
  assert.equal(orderById(cancelled.db, cancelled.orderId).state, "cancelled");
  assert.equal(cancelled.git.removed, removed, "its worktree was removed as that of a landed order");

  const worked = await killed();
  worked.work();
  await worked.restarted();
  assert.equal(worked.git.rebases, 1);

  const moved = await killed();
  const head = moved.git.commit("churn/a", { "b.txt": "b" });
  await moved.restarted();
  moved.landed(head);
  assert.equal(moved.git.rebases, 1);

  const gone = await killed();
  gone.git.refs.delete("main");
  await gone.restarted();
  assert.equal(orderById(gone.db, gone.orderId).state, "blocked");
});

/** Six orders that join and leave one line at random, as merges and as diagnostics. */
function randomLine(t: TestContext, layered: boolean) {
  const { db, repo, withTask, direct, pass } = project(t);
  const orders = Array.from({ length: 6 }, (_, i) => withTask(`o${i}`).orderId);
  orders.forEach((_, i) => pass(direct(`o${i}`)));
  forSeeds(60, (random) => {
    type Place = { orderId: string; pid: number; seq: number; merge: boolean };
    let waiting: Place[] = [];
    /** How many merges went ahead of each diagnostic while it was the oldest. */
    const ahead = new Map<number, number>();
    const enter = (orderId: string) => {
      const [pid, merge] = [newPid(), random(3) > 0];
      if (merge) assert.equal(addMerge(db, orderId, "owner", () => pid, { layered }), undefined);
      waiting.push({ orderId, pid, merge, seq: joinLine(db, { orderId, repo, pid }) });
    };
    const grantNext = () => {
      const [next, ...rest] = projectedLine(db, repo).map(({ seq }) => seq);
      for (const seq of rest) assert.equal(grantTurn(db, repo, seq), false, "a later ticket got the turn");
      assert.equal(grantTurn(db, repo, next!), true);
      for (const seq of rest) assert.equal(grantTurn(db, repo, seq), false, "two tickets have the turn");
      const place = waiting.find(({ seq }) => seq === next)!;
      const merges = waiting.filter(({ merge }) => merge);
      const diagnostics = waiting.filter(({ merge }) => !merge);
      assert.equal(place, (place.merge ? merges : diagnostics)[0], "not the order of asking");
      const oldest = diagnostics[0];
      if (!layered) assert.equal(place, waiting[0], "not the order of the whole line");
      else if (oldest && merges.length) {
        const passed = ahead.get(oldest.seq) ?? 0;
        assert.equal(place.merge, passed < 2, `${passed} merges went ahead of the oldest diagnostic`);
        if (place.merge) ahead.set(oldest.seq, passed + 1);
      }
      waiting = waiting.filter((other) => other !== place);
      removeTicket(db, place.seq);
      removeMerge(db, place.orderId, place.pid);
      live.delete(place.pid);
      return next;
    };
    for (let step = 0; step < 25; step++) {
      const free = orders.filter((orderId) => !waiting.some((place) => place.orderId === orderId));
      if (free.length && (random(2) || !waiting.length)) enter(free[random(free.length)]!);
      else grantNext();
    }
    // With nobody new, the turns come as the line said.
    const said = projectedLine(db, repo).map(({ seq }) => seq);
    assert.deepEqual(said.map(() => grantNext()), said);
    assert.deepEqual(waiting, []);
  });
}

test("landing-20 without layered checks the whole line keeps the order of asking", (t) => randomLine(t, false));

test("landing-20 with layered checks at most two merges go ahead of the oldest waiting diagnostic", (t) => randomLine(t, true));

test("landing-20 a merge into the default branch waits for its turn, and has it while its checks run", async (t) => {
  const l = landing(t, { checks: { test: {} } });
  l.work(["test"]);
  const other = l.inLine();
  let during: unknown[] = [];
  l.git.on.checking = () => (during = l.line());
  const merged = l.merge();
  await sleep(A_LOOK);
  assert.deepEqual([l.checks(), l.git.at("main"), l.line()], [[], l.first, [other.orderId, l.orderId]]);
  other.leave();
  await merged;
  l.landed(l.git.at("churn/a"));
  assert.deepEqual([during, l.line()], [[l.orderId], []]);
});

test("landing-20 a slice takes no turn", async (t) => {
  const l = landing(t, { review: true }, { kind: "slice" });
  l.work();
  l.review();
  const other = l.inLine();
  let during: unknown[] = [];
  l.git.on.pushing = () => (during = l.line());
  await l.merge();
  l.landed(l.git.at("churn/a"));
  assert.deepEqual(during, [other.orderId]);
});

test("landing-21 each project has a line of its own, with one turn at a time", async (t) => {
  const { db, paths, repo, repository, order } = project(t);
  const elsewhere = repository("elsewhere");
  const [a, b] = [order("a").orderId, order("b").orderId];
  const c = order("c", { repo: elsewhere }).orderId;
  const log = () => {};
  const first = await takeTurn(db, paths, { orderId: a, repo, log });
  let second: Awaited<ReturnType<typeof takeTurn>> | undefined;
  const waiting = takeTurn(db, paths, { orderId: b, repo, log }).then((turn) => (second = turn));
  const other = await takeTurn(db, paths, { orderId: c, repo: elsewhere, log });
  await sleep(A_LOOK);
  assert.equal(second, undefined, "two turns at once in one project");
  await first.release();
  await waiting;
  await second!.release();
  await other.release();
});

test("landing-21 a dead runner keeps its turn until nothing of its check runs", async (t) => {
  const { db, paths, repo, order } = project(t);
  const signalled: number[] = [];
  const before = doubles.signalled;
  doubles.signalled = (group) => void signalled.push(group);
  t.after(() => void (doubles.signalled = before));
  const [runner, group] = [newPid(), newPid()];
  const seq = joinLine(db, { orderId: order("dead").orderId, repo, pid: runner });
  assert.ok(grantTurn(db, repo, seq));
  setTicketGroup(db, seq, group);
  live.delete(runner);

  let turn: Awaited<ReturnType<typeof takeTurn>> | undefined;
  const waiting = takeTurn(db, paths, { orderId: order("next").orderId, repo, log: () => {} }).then((got) => (turn = got));
  await sleep(A_LOOK);
  assert.equal(turn, undefined, "the turn went on while the check still ran");
  assert.deepEqual(signalled, [group]);
  live.delete(group);
  await waiting;
  await turn!.release();
});

test("landing-22 without layered checks, every check of a tester-fixer but the typecheck takes a turn, and none of another role", async (t) => {
  for (const [role, turn] of [["tester-fixer", true], ["spiker", false]] as const) {
    const l = landing(t, { checks: { typecheck: {}, test: {}, lint: {} } });
    const names = ["typecheck", "test", "lint"];
    const station = await l.station(role, names);
    for (const name of names) await station.check(name);
    assert.deepEqual(station.turns, [["typecheck", false], ["test", turn], ["lint", turn]], role);
    assert.deepEqual(l.line(), []);
  }
});

test("landing-22 with layered checks, only a full check takes a turn, and an implementer's integration at any level", async (t) => {
  const checks = {
    typecheck: { level: "station" }, unit: { level: "station", ...someFiles("unit") }, slow: { level: "full" },
    integration: { level: "merge", ...someFiles("integration") },
  } as const;
  const file = "cases/a.txt";
  /** What each check runs, and whether it has the turn. */
  const turns = {
    typecheck: ["typecheck", false], unit: [`unit-files ${file}`, false], slow: ["slow", true],
    integration: [`integration-files ${file}`, true],
  };
  const cases: [role: string, lane: string | undefined, names: (keyof typeof turns)[]][] = [
    ["tester-fixer", undefined, ["typecheck", "unit", "slow"]],
    ["spiker", undefined, ["typecheck", "unit", "slow"]],
    ["integration", "integration", ["typecheck", "integration"]],
    ["builder", "docs", ["typecheck", "unit", "integration"]],
  ];
  for (const [role, lane, names] of cases) {
    const l = landing(t, { layered: true, checks }, { change: { [file]: "a" }, lane });
    const station = await l.station(role, names);
    for (const name of names) await station.check(name, name === "integration" ? [file] : undefined);
    assert.deepEqual(station.turns, names.map((name) => turns[name]), role);
    assert.deepEqual(l.line(), []);
  }
});

/** The foreman asks for the merge if it has the tool, and gives its tools. */
function eagerForeman(l: Landing) {
  const seen: string[][] = [];
  foreman.acts = (tools, eventId) => {
    seen.push(tools);
    if (!tools.includes("merge")) return;
    recordDecision(l.db, { eventId, model: null, tool: "merge", args: "{}", result: "the merge starts when you stop", isError: false });
  };
  return seen;
}
const merges = (commands: string[]) => commands.filter((command) => command.startsWith("merge-run"));

test("landing-23 a finished order waits for the owner's merge with policy manual, and the foreman starts it with auto", async (t) => {
  for (const policy of ["manual", "auto"] as const) {
    const l = landing(t, { policy });
    l.work();
    const seen = eagerForeman(l);
    assert.equal(merges(await l.wake()).length, policy === "auto" ? 1 : 0, policy);
    assert.ok(seen.length);
    assert.equal(seen.some((tools) => tools.includes("merge")), policy === "auto");
    assert.equal(l.git.at("main"), l.first);
    if (policy === "auto") continue;
    await l.merge("owner");
    l.landed(l.git.at("churn/a"));
  }
});

test("landing-23 a finished landing order, or an approval at the owner gate, starts the merge only with policy auto", async (t) => {
  for (const [policy, gate] of [["manual", false], ["auto", false], ["manual", true], ["auto", true]] as const) {
    const l = landing(t, { policy, review: !gate }, gate ? { lane: "ui" } : { kind: "landing" });
    if (!gate) l.settleAll(l.orderId);
    l.work([], gate ? "builder" : "tester-fixer");
    if (gate) l.ship(l.review());
    assert.equal(merges(await l.wake()).length, policy === "auto" ? 1 : 0, policy);
    assert.equal(l.git.at("main"), l.first);
    if (!gate || policy === "auto") continue;
    l.stopped(/the merge policy is manual; only you merge it/, l.first);
    await l.merge("owner");
    l.landed(l.git.at("churn/a"));
  }
});

/** Every row of the database. */
const rows = ({ all }: Landing) =>
  Object.fromEntries(all("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name")
    .map(({ name }) => [name, all(`SELECT * FROM "${name}"`)]));

/** `churn full-check`, run in the checkout. */
async function checkFully(t: TestContext, l: Landing, rev: string) {
  const cwd = t.mock.method(process, "cwd", () => l.repo);
  l.git.ran = [];
  await exitCode(() => fullCheck(rev)).finally(() => cwd.mock.restore());
}

test("landing-24 with layered checks off, a full check runs every check on a copy, and records nothing", async (t) => {
  const l = landing(t, { checks: { test: {}, lint: {} } });
  l.work(["test"]);
  const before = rows(l);
  const during: unknown[] = [];
  l.git.on.checking = () => void during.push(...l.line());
  const commit = l.git.at("churn/a");
  await checkFully(t, l, "churn/a");
  assert.deepEqual(l.git.ran, [{ check: "test", commit }, { check: "lint", commit }]);
  assert.equal(l.git.copies.size, 1);
  assert.deepEqual(during, []);
  assert.deepEqual(rows(l), before);
  // It was no proof, so the merge of the same commit runs its check.
  await l.merge();
  l.landed(commit);
  assert.deepEqual(l.checks(), ["test"]);
});

test("landing-24 with layered checks on, a full check is the project's one full run, stores its result, and drafts a repair if it fails", async (t) => {
  const l = landing(t, { layered: true, checks: { test: { level: "station" }, slow: { level: "full" } } });
  const during: unknown[] = [];
  l.git.on.checking = () => {
    during.push(...l.line());
    const start = () => newPid();
    assert.throws(() => claimRun(l.db, { repo: l.repo, source: "manual", commit: null, start }), /is under way/);
  };
  const drafts = () =>
    l.all("SELECT request_id FROM requests JOIN full_check_periods USING (request_id) WHERE closed_at IS NULL").length;
  await checkFully(t, l, "main");
  assert.deepEqual([l.checks(), during, drafts()], [["test", "slow"], [], 0]);
  const passed = { source: "manual", commit_sha: l.first, state: "passed" };
  const runs = () => l.all("SELECT source, commit_sha, state FROM full_check_runs ORDER BY rowid");
  assert.deepEqual(runs(), [passed]);
  assert.deepEqual(l.all("SELECT opted_in_commit, status_commit, last_pass_commit FROM full_check_projects"), [
    { opted_in_commit: l.first, status_commit: l.first, last_pass_commit: l.first },
  ]);
  assert.deepEqual(l.all("SELECT * FROM proofs"), []);

  l.git.failing.add("slow");
  await checkFully(t, l, "main");
  assert.deepEqual([runs(), drafts()], [[passed, { ...passed, state: "failed" }], 1]);
});

/** Its branch is where main is: the change has landed by another way, or was never there. */
const emptied = (l: Landing) => l.git.refs.set("churn/a", l.git.at("main"));
/** A check that is not the workers' gives every merge the full gate. */
const fullGate = { checks: { test: { workerDefault: false } }, review: true };

test("landing-25 an empty merge whose review was of an empty change runs no check at a full gate, and the named ones without it", async (t) => {
  for (const full of [true, false]) {
    const l = landing(t, full ? fullGate : { checks: { test: {} } }, { change: {} });
    emptied(l);
    l.work(["test"]);
    if (full) l.review();
    await l.merge();
    l.landed(l.first);
    assert.deepEqual([l.checks(), l.record()], [full ? [] : ["test"], []]);
  }
});

test("landing-25 an empty merge ends as merged at an owner gate if the owner approved an empty change", async (t) => {
  const l = landing(t, { checks: { test: {} } }, { lane: "ui", change: {} });
  emptied(l);
  l.work([], "builder");
  l.ship(l.review());
  await l.merge();
  l.landed(l.first);
  assert.deepEqual(l.checks(), []);
});

test("landing-25 an empty merge whose review or owner approval was of a change that is not empty does not end as merged", async (t) => {
  for (const gate of [false, true]) {
    const l = gate ? landing(t, { checks: { test: {} } }, { lane: "ui" }) : landing(t, fullGate);
    l.work([], gate ? "builder" : "implementer");
    const review = l.review();
    if (gate) l.ship(review);
    const tip = l.git.commit("main", { "a.txt": "a" });
    emptied(l);
    await l.merge();
    const why = "the change is not the one approved at the owner gate";
    assert.deepEqual([l.failures(), l.checks()], [[{ cause: "review", ...(gate && { why }) }], []]);
    assert.deepEqual([orderById(l.db, l.orderId).state, l.git.at("main")], ["open", tip]);
  }
});

test("landing-25 without a recorded landing, a branch that main already holds needs the approval of an empty change", async (t) => {
  for (const recorded of [true, false]) {
    const l = landing(t, fullGate);
    l.work();
    l.review();
    await l.killed("pushed");
    const commit = l.git.at("main");
    // As a merge left it that was killed before landings were recorded.
    if (!recorded) l.db.exec("DELETE FROM default_landings");
    await l.restarted();
    if (recorded) l.landed(commit);
    else assert.deepEqual([orderById(l.db, l.orderId).state, l.failures()], ["open", [{ cause: "review" }]]);
  }
});

test("landing-25 an empty landing order or one-order feature needs no review of the exact change", async (t) => {
  for (const kind of ["whole", "landing"] as const) {
    const l = feature(t, kind);
    const tip = l.git.commit("main", { "a.txt": "a" });
    emptied(l);
    await l.merge();
    l.landed(tip);
    assert.deepEqual([l.checks(), l.record()], [[], []], kind);
  }
});

test("landing-27 a merge runs under the commit approved when it lands, and proves again when that moves during the checks", async (t) => {
  for (const [during, fails] of [[false, false], [true, false], [true, true]]) {
    const l = landing(t, {}, { home: { checks: { test: {} } } });
    l.work(["test"]);
    if (fails) l.git.failing.add("extra");
    let approved: string | undefined;
    const move = () => void (approved ??= l.approve({ checks: { test: {}, extra: {} } }));
    if (during) l.git.on.checking = move;
    else move();
    await l.merge();
    assert.deepEqual(l.checks(), during ? ["test", "test", "extra"] : ["test", "extra"]);
    if (fails) {
      assert.equal(l.git.at("main"), l.first);
      assert.deepEqual(l.failures().map(({ checks }) => checks[0].name), ["extra"]);
    } else {
      l.landed(l.git.at("churn/a"));
      assert.deepEqual(l.all("SELECT home_commit FROM default_landings"), [{ home_commit: approved }]);
    }
  }
});

test("landing-28 a merge that the foreman asked for lands only if the policy that is approved by then is auto", async (t) => {
  const checks = { test: {} };
  for (const [during, policy] of [[false, "manual"], [true, "manual"], [false, "auto"], [true, "auto"]] as const) {
    const l = landing(t, {}, { home: { checks } });
    l.work(["test"]);
    assert.equal(l.ask("foreman"), undefined);
    let approved: string | undefined;
    const move = () => void (approved ??= l.approve({ checks, policy }));
    if (during) l.git.on.checking = move;
    else move();
    await l.run("foreman");
    assert.ok(approved);
    if (policy === "manual") {
      l.stopped(/the approved merge policy is manual; only the owner merges it/, l.first);
      await l.merge("owner");
    }
    l.landed(l.git.at("churn/a"));
  }
});

test("landing-29 a home-patch order ends with its patch, and lands nothing", async (t) => {
  const l = landing(t, {}, { home: { checks: { test: {} } }, homePatch: true });
  l.work();
  const id = l.direct("a");
  const refs = new Map(l.git.refs);
  completeHomePatch(l.db, id, "/patches/a.patch");
  assert.deepEqual(l.all("SELECT state, merged_commit FROM orders WHERE order_id = ?", l.orderId), [
    { state: "merged", merged_commit: null },
  ]);
  assert.deepEqual(l.all("SELECT attempt_id, patch_path FROM home_patches"), [{ attempt_id: id, patch_path: "/patches/a.patch" }]);
  assert.deepEqual([l.record(), l.git.refs], [[], refs]);
});

test("landing-29 nobody merges a home-patch order, and its foreman has no merge tool", async (t) => {
  const l = landing(t, {}, { home: { policy: "auto" }, homePatch: true });
  l.work();
  for (const by of ["owner", "foreman"] as const) {
    assert.match(l.ask(by)!, /returns a patch of the project home, which only you apply/);
    assert.match(mergeRefusal(l.db, l.orderId, by)!, /which only you apply/);
  }
  const seen = eagerForeman(l);
  assert.deepEqual(merges(await l.wake()), []);
  assert.ok(seen.length && seen.every((tools) => !tools.includes("merge")));
});

/** An order whose grant covers `src/**` but `src/keep/**`, and whose hand-in covers `scope`. */
async function delegated(t: TestContext, change: Changes, scope = ["src/**"]) {
  const l = landing(t, { checks: { test: {} } }, { change, main: { "src/old.txt": "old", "lib/old.txt": "old" } });
  l.configure({ side: "personal", factories: [{ path: l.repo }], trees: [{ path: l.dir, accounts: ["personal"] }] });
  const authority = await authorityOf(l.repo);
  const { grantId } = issueGrant(l.db, authority, "issue", {
    level: "outcome",
    outcome: "errors have names",
    criteria: [{ id: "o1", text: "An error has a name.", check: "test", evidence: "automated" }],
    scope: { paths: ["src/**"], leave: ["src/keep/**"] },
    actions: ["hand_in"],
    choices: [],
    limits: { retries: 1, concurrent: 2, ceilingMicros: null },
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
  });
  linkWork(l.db, { subjectId: l.orderId, repo: l.repo, kind: "order", grantId, scope: { paths: scope, leave: [] } });
  l.work(["test"]);
  return {
    ...l,
    pause: () => void pauseGrant(l.db, authority, "pause", grantId),
    revoke: () => void revokeGrant(l.db, authority, "revoke", grantId),
    expire: () => void l.db.prepare("UPDATE grants SET expires_at = ?").run(new Date(Date.now() - 1000).toISOString()),
  };
}

test("landing-30 the foreman lands a delegated order inside its live grant, and only the owner one that changes a path outside", async (t) => {
  const cases: [inside: boolean, change: Changes, scope?: string[]][] = [
    [true, { "src/a.txt": "a", "src/old.txt": null }],
    [false, { "src/a.txt": "a", "lib/a.txt": "a" }],
    [false, { "src/a.txt": "a", "lib/old.txt": null }],
    [false, { "src/keep/a.txt": "a" }],
    // Inside the grant, but not inside what was handed in.
    [false, { "src/a.txt": "a" }, ["src/b.txt"]],
  ];
  for (const [inside, change, scope] of cases) {
    const l = await delegated(t, change, scope);
    await l.merge("foreman");
    if (!inside) {
      l.stopped(/outside the grant's paths; only the owner merges it/, l.first);
      assert.deepEqual(l.checks(), []);
      await l.merge("owner");
    }
    l.landed(l.git.at("churn/a"));
  }
});

test("landing-30 only the owner merges a delegated order whose grant is not live, or ends while the checks run", async (t) => {
  for (const [end, state] of [["pause", "paused"], ["revoke", "revoked"], ["expire", "expired"]] as const) {
    for (const during of [false, true]) {
      const l = await delegated(t, { "src/a.txt": "a" });
      if (during) l.git.on.checking = l[end];
      else l[end]();
      await l.merge("foreman");
      l.stopped(new RegExp(`is ${state}; only the owner merges it`), l.first);
      assert.deepEqual(l.checks(), during ? ["test"] : []);
      delete l.git.on.checking;
      await l.merge("owner");
      l.landed(l.git.at("churn/a"));
    }
  }
});
