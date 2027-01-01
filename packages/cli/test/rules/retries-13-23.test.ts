// The rules retries-13 to retries-23 of docs/rules-catalogue.md: how a dead merge, a check and a grant's retry end, and
// what a later attempt starts from and reads.
import { forSeeds, live, newPid, project } from "./project.ts";
import { failures, fixer, records, reviewer, worktree } from "./retries-01-12-fixtures.ts";
import { shell, station, world } from "./retries-13-23-fixtures.ts";
import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import {
  addInput, addMerge, blockOrder, claimAttempt, countRetries, deadMerges, finishAttempt, joinLine, lineTickets, linkWork,
  mergeRefusal, orderById, packetRows, projectedLine, recordMergeFailure, recordResult, restartMerge, setMergeChecking,
  setMerged, setNotStarted,
} from "../../src/db.ts";
import { runCheck } from "../../src/checks.ts";
import { resolveIntent } from "../../src/delegated-blockers.ts";
import { currentAuthority } from "../../src/delegated-spend.ts";
import { issueGrant } from "../../src/delegation.ts";
import { reportOf } from "../../src/report.ts";
import { loadFactory, previousReview } from "../../src/start.ts";
import { project as projectStates } from "../../src/supervision-state.ts";
import { referencesOf } from "../brief-layout.ts";

const pick = <T>(random: (n: number) => number, from: readonly T[]): T => from[random(from.length)]!;

/** Orders whose merges are asked for, die and are started again. */
function merges(t: TestContext) {
  const made = project(t);
  const { db, repo, order, direct, pass, all } = made;
  const pidOf = (orderId: string) => all("SELECT pid FROM merges WHERE order_id = ?", orderId)[0]?.pid as number | undefined;
  return {
    ...made, pidOf,
    ask(slug: string, { by = "owner" as "owner" | "foreman", layered = false } = {}) {
      const { orderId } = order(slug);
      pass(direct(slug));
      assert.equal(addMerge(db, orderId, by, newPid, { layered }), undefined);
      return orderId;
    },
    /** The merge gets its turn, and runs its checks. */
    checks: (orderId: string) => setMergeChecking(db, orderId, pidOf(orderId)!),
    dies: (orderId: string) => void live.delete(pidOf(orderId)!),
    /** Who the merge is started again for, if it is, and whether that blocked the order. */
    restart(orderId: string) {
      let by: string | undefined;
      const blocked = restartMerge(db, orderId, (asker) => {
        by = asker;
        return newPid();
      });
      return { by, blocked };
    },
    line: () => projectedLine(db, repo).map((ticket) => ticket.orderId),
  };
}

test("retries-13: a dead merge goes behind all that wait, however often it only waited, and once after its turn came", (t) => {
  const { db, ask, checks, dies, restart, line, pidOf } = merges(t);
  let waited = 0;
  let blocked = 0;
  forSeeds(40, (random, seed) => {
    const askers = new Map(["a", "b", "c"].map((name) => {
      const by = pick(random, ["owner", "foreman"] as const);
      return [ask(`${name}${seed}`, { by }), by];
    }));
    const expected = [...askers.keys()];
    const again = new Set<string>();
    for (let i = 0; i < 12 && expected.length; i++) {
      const orderId = pick(random, expected);
      assert.deepEqual(restart(orderId), { by: undefined, blocked: false }, "a merge that lives is left alone");
      const turn = random(3) === 0;
      if (turn) checks(orderId);
      dies(orderId);
      assert.deepEqual(deadMerges(db).map((dead) => dead.orderId), [orderId]);
      expected.splice(expected.indexOf(orderId), 1);
      if (again.has(orderId)) {
        assert.deepEqual(restart(orderId), { by: undefined, blocked: true });
        const { state, reason } = orderById(db, orderId);
        assert.equal(state, "blocked");
        assert.match(reason!, /the merge process died, and so did the one started in its place/);
        assert.equal(pidOf(orderId), undefined);
        blocked++;
      } else {
        assert.deepEqual(restart(orderId), { by: askers.get(orderId), blocked: false });
        assert.equal(orderById(db, orderId).state, "open");
        expected.push(orderId);
        if (turn) again.add(orderId);
        else waited++;
      }
      assert.deepEqual(line(), expected);
    }
    for (const orderId of expected) {
      const pid = pidOf(orderId)!;
      live.delete(pid);
      db.prepare("DELETE FROM merges WHERE order_id = ?").run(orderId);
    }
  });
  assert.ok(waited > 40 && blocked > 10, `${waited} waited, ${blocked} blocked`);
});

test("retries-13: the later death of a merge that has landed its order does not block it", (t) => {
  const { db, ask, checks, dies, restart } = merges(t);
  const orderId = ask("a");
  checks(orderId);
  dies(orderId);
  assert.deepEqual(restart(orderId), { by: "owner", blocked: false });
  setMerged(db, orderId, "c");
  // One that has not landed would be blocked at the first of these.
  for (const by of ["owner", undefined]) {
    checks(orderId);
    dies(orderId);
    assert.deepEqual(restart(orderId), { by, blocked: false });
    const { state, reason } = orderById(db, orderId);
    assert.deepEqual([state, reason], ["merged", null]);
  }
});

for (const layered of [true, false]) {
  test(`retries-13: a merge that a reconcile starts again ${layered ? "keeps its priority over" : "has no priority over"} a diagnostic ${layered ? "with" : "without"} layered checks`, async (t) => {
    const { db, repo, order, ask, dies, line, reconciled } = merges(t);
    if (layered) {
      // Layered checks need the lane `integration`.
      const stages = { work: { worker: "integration", prompt: "Do it.", to: "end" } };
      const lane = { goal: "Repair.", blueprint: { worker: "foreman", start: { to: "work" }, stages } };
      const added = `  layeredChecks: { enabled: true }\n  lanes: ${JSON.stringify({ integration: lane })}\n`;
      const file = join(repo, ".factory/factory.yaml");
      writeFileSync(file, readFileSync(file, "utf8").replace("  account: personal\n", (line) => line + added));
      mkdirSync(join(repo, ".factory/workers/integration"));
      writeFileSync(join(repo, ".factory/workers/integration/worker.md"),
        "---\ndescription: The integration.\nworkerRole: implement\n---\nDo what the brief says.\n");
      assert.equal((await loadFactory(repo, undefined, { wt: false })).definition.layeredChecks?.enabled, true);
    }
    const dead = ask("dead", { layered });
    const { orderId: diagnostic } = order("diagnostic");
    joinLine(db, { orderId: diagnostic, repo, pid: newPid() });
    const waiting = ask("waiting", { layered });
    dies(dead);
    const started = (await reconciled()).filter((command) => command.includes("merge"));
    assert.equal(started.length, 1);
    assert.ok(started[0]!.includes(dead), started[0]);
    assert.deepEqual(line(), layered ? [waiting, dead, diagnostic] : [diagnostic, waiting, dead]);
    assert.equal(lineTickets(db, repo).at(-1)!.merge, layered ? "priority" : "fifo");
  });
}

test("retries-14: after a failed merge the foreman may not merge until a later event, and the owner may", (t) => {
  for (const failure of Object.values(failures)) {
    const later: ((made: ReturnType<typeof records>) => unknown)[] = [
      ({ db, orderId }) => addInput(db, orderId, "Go on."),
      ({ delegated }) => delegated(),
      ({ run }) => run("implementer"),
    ];
    for (const event of later) {
      const made = records(t);
      const { db, orderId, run, mergeFails, settleAll } = made;
      run("implementer");
      const refused = (by: "owner" | "foreman") => mergeRefusal(db, orderId, by);
      assert.equal(refused("foreman"), undefined);
      for (let i = 0; i < 2; i++) {
        mergeFails(failure);
        assert.equal(refused("foreman"), "the merge failed, and only a later event allows another");
        // That the failure was handled is no later event.
        settleAll(orderId);
        assert.match(refused("foreman")!, /only a later event/);
        assert.equal(refused("owner"), undefined);
      }
      event(made);
      assert.equal(refused("foreman"), undefined);
    }
  }
});

type Station = Awaited<ReturnType<typeof station>>;
type Step = Awaited<ReturnType<Station["step"]>>;

test("retries-15: an implementer of a standalone order resumes the step before it, past one that did not start", async (t) => {
  const { db, step, launch, direct, end, sessionOf } = await station(t);
  const first = await step("implementer");
  assert.equal(first.record.resumes, undefined);
  setNotStarted(db, direct("a"), "no terminal");
  const second = await launch("implementer");
  assert.equal(second.record.resumes, first.id);
  assert.equal(sessionOf(second.id), sessionOf(first.id));
  assert.equal(second.record.transcriptPath, first.record.transcriptPath);
  // Only the step just before counts, and this one fails.
  end(second.id, { outcome: "failed", passed: false });
  const third = await launch("implementer");
  assert.equal(third.record.resumes, undefined);
  assert.notEqual(sessionOf(third.id), sessionOf(first.id));
});

test("retries-15: in a one-order feature the implementer resumes, and the review and each tester-fixer are cold", async (t) => {
  const { step, launch, sessionOf, mergeFails } = await station(t, "whole");
  const first = await step("implementer");
  const second = await step("implementer");
  assert.equal(second.record.resumes, first.id);
  const review = await step(reviewer);
  assert.equal(review.record.resumes, undefined);
  assert.notEqual(sessionOf(review.id), sessionOf(second.id));

  const fixed = await step(fixer);
  assert.equal(fixed.record.resumes, undefined);
  mergeFails(failures.check);
  const again = await launch(fixer);
  assert.equal(again.record.resumes, undefined);
  assert.equal(new Set([second, review, fixed, again].map(({ id }) => sessionOf(id))).size, 4);
});

const always: [kind: Parameters<typeof station>[1], role: string][] = [
  ["standalone", "planner"], ["standalone", reviewer], ["standalone", fixer], ["slice", "implementer"], ["landing", fixer],
  ["landing", "implementer"], ["whole", "planner"], ["whole", reviewer],
];
for (const [kind, role] of always) {
  test(`retries-15: the ${role} of a ${kind} order starts cold, also after a step of its own role`, async (t) => {
    const { step, launch, sessionOf } = await station(t, kind);
    const before = await step(role);
    const next = await launch(role);
    assert.equal(next.record.resumes, undefined);
    assert.notEqual(sessionOf(next.id), sessionOf(before.id));
  });
}

test("retries-15: an implementer whose step came after another role's starts cold", async (t) => {
  for (const between of ["planner", reviewer]) {
    const { step, choose } = await station(t);
    await step("implementer");
    await step(between);
    assert.equal((await choose("implementer")).resumes, undefined, between);
  }
});

const change = (set: string) => ({ db }: Station, { id }: Step) =>
  void db.prepare(`UPDATE attempts SET ${set} WHERE attempt_id = ?`).run(id);
const other = (field: "worktree" | "account" | "harness" | "definition") => (_: Station, { runDir, record }: Step) =>
  writeFileSync(join(runDir, "attempt.json"), JSON.stringify({ ...record, [field]: "other" }));
const took = (ms: number) => change(`started_at = '2026-01-01T00:00:00.000Z', ended_at = '${new Date(Date.UTC(2026, 0, 1) + ms).toISOString()}'`);
const elsewhere = /ran with another worktree, account, harness or definition/;
const disturbed: [what: string, disturb: (made: Station, step: Step) => void, why: RegExp | undefined][] = [
  ["that is undisturbed", () => {}, undefined],
  ["whose task failed", ({ db }) => void db.prepare("UPDATE tasks SET state = 'failed'").run(), /did not succeed/],
  ["that gave no report", change("result = 'no_report'"), /did not succeed/],
  ["that needs input", change("outcome = 'needs_input'"), /did not succeed/],
  ["without a session", change("session_id = NULL"), /did not succeed/],
  ["without a record", (_, { runDir }) => rmSync(join(runDir, "attempt.json")), /left no readable record/],
  ["in another worktree", other("worktree"), elsewhere],
  ["on another account", other("account"), elsewhere],
  ["on another harness", other("harness"), elsewhere],
  ["under another definition", other("definition"), elsewhere],
  ["just under 80 % of its minute", took(47_999), undefined],
  ["of 80 % of its minute", took(48_000), /used 80 % or more of its 1 minutes/],
  ["without an end", change("ended_at = NULL"), /used 80 % or more/],
  ["without a transcript", (_, { record }) => rmSync(record.transcriptPath!), /left no transcript/],
  ["with an unfinished transcript", (_, { record }) => writeFileSync(record.transcriptPath!, "{"), /left an unfinished transcript/],
];
for (const [what, disturb, why] of disturbed) {
  test(`retries-15: a step after one ${what} ${why ? "starts cold" : "resumes it"}`, async (t) => {
    const made = await station(t);
    const before = await made.step("implementer");
    const session = made.sessionOf(before.id);
    disturb(made, before);
    const { resumes, sessionId, why: said } = await made.choose("implementer");
    assert.equal(resumes, why ? undefined : before.id);
    assert.equal(sessionId === session, !why);
    if (why) assert.match(said!, why);
  });
}

const usage = (input: number, read: number, creation: number) =>
  ({ input_tokens: input, cache_read_input_tokens: read, cache_creation_input_tokens: creation, output_tokens: 1 });

test("retries-15: a step resumes only a session of a known size under 80 % of its window", async (t) => {
  for (const [used, model, why] of [
    [usage(9_999, 100_000, 50_000), "claude-haiku-stub", /holds 159999 tokens in its last request/],
    [usage(10_000, 100_000, 50_000), "claude-haiku-stub", /holds 160000 of 200000 tokens/],
    [usage(1, 0, 0), "unknown", /left a session of unknown size/],
  ] as const) {
    const { step, choose } = await station(t);
    const { id } = await step("implementer", used, model);
    const chosen = await choose("implementer");
    assert.equal(chosen.resumes, why ? undefined : id);
    if (why) assert.match(chosen.why!, why);
  }
});

for (const kind of ["standalone", "whole"] as const) {
  test(`retries-15: a Claude Code step of a ${kind} order resumes only under 120,000 tokens in the last request`, async (t) => {
    for (const [last, earlier, resumes] of [
      [119_999, 130_000, true], [120_000, 1_000, false], [120_001, 1_000, false],
    ] as const) {
      const { step, launch, sessionOf } = await station(t, kind, "claude-code");
      const before = await step("implementer", usage(9_999, last - 59_999, 50_000), "claude-sonnet-stub",
        usage(earlier, 0, 0));
      const { id, runDir, record } = await launch("implementer");
      const session = sessionOf(id) as string;
      assert.equal(record.resumes, resumes ? before.id : undefined);
      const flag = record.argv.indexOf(resumes ? "--resume" : "--session-id");
      assert.equal(record.argv[flag + 1], session);
      assert.equal(session === sessionOf(before.id), resumes);
      const message = record.argv.at(-1)!;
      assert.ok(message.startsWith(resumes ? "Your next task is in the brief at " : "Read the brief at "), message);
      assert.ok(message.includes(join(realpathSync(runDir), "brief.md")), message);
    }
  });
}

const left = { files: ["a.txt", "b/c.txt"], notes: ["CONFLICT (content): both"], subjects: ["feat: mine"] };

for (const [kind, role, target] of [
  ["standalone", "implementer", "main"], ["standalone", fixer, "main"], ["whole", "implementer", "main"],
  ["slice", "implementer", "feature/f"], ["landing", fixer, "main"],
] as const) {
  test(`retries-16: the ${role} of a ${kind} order starts on the current ${target}`, async (t) => {
    const { launch } = await station(t, kind);
    const { brief } = await launch(role);
    assert.deepEqual(world.moves, [`rebase onto ${target}`]);
    assert.doesNotMatch(brief, /Resolve the conflict first/);
    assert.deepEqual(world.launched, [worktree.path]);
  });
}

test("retries-16: a task that proves nothing is not rebased", async (t) => {
  const { launch, end } = await station(t);
  end((await launch("planner")).id);
  end((await launch("implementer", [])).id);
  await launch(reviewer);
  assert.deepEqual(world.moves, []);
});

test("retries-16: a dirty worktree, or one that holds a conflict, is not rebased", async (t) => {
  for (const [dirty, unresolved] of [[true, undefined], [false, left], [true, left]] as const) {
    const { launch } = await station(t);
    Object.assign(world, { dirty, unresolved });
    const { brief } = await launch("implementer");
    assert.deepEqual(world.moves, []);
    assert.equal(brief.includes("## Resolve the conflict first"), unresolved !== undefined);
    assert.deepEqual(world.launched, [worktree.path]);
  }
});

test("retries-16: a conflict of the rebase stays in the worktree, for this worker and the next", async (t) => {
  const { launch, end } = await station(t);
  world.conflicts = left.files;
  const first = await launch("implementer");
  assert.deepEqual(world.moves, ["rebase onto main", "leave the conflict with main"]);
  end(first.id, { outcome: "failed", passed: false });
  const next = await launch("implementer");
  assert.equal(world.moves.length, 2);
  for (const { brief } of [first, next]) {
    assert.match(brief, /## Resolve the conflict first/);
    for (const file of left.files) assert.ok(brief.includes(`\n- ${file}\n`), brief);
  }
  assert.deepEqual(world.launched, [worktree.path, worktree.path]);
});

test("retries-17: a review does not start on an unresolved conflict or on uncommitted changes", async (t) => {
  for (const kind of ["standalone", "whole"] as const) {
    const { refuses, launch } = await station(t, kind);
    world.dirty = true;
    await refuses(reviewer, /cannot review churn\/a: its worktree has uncommitted changes/);
    world.unresolved = left;
    await refuses(reviewer, /cannot review churn\/a: its worktree has an unresolved conflict/);
    world.dirty = false;
    await refuses(reviewer, /cannot review churn\/a: its worktree has an unresolved conflict/);
    world.unresolved = undefined;
    await launch(reviewer);
    assert.equal(world.launched.length, 1);
  }
});

type Shell = Parameters<typeof shell.starts>[0];

/**
 * Runs a check whose shell does `starts`, and `signalled` at each signal to its group. `ended` tells the stand-ins that
 * nothing of the group runs. The clock goes on by a second each time that it is read.
 */
async function checked(
  t: TestContext,
  timeoutMinutes: number,
  { starts = () => {}, signalled = () => {} }: {
    starts?: (child: Shell, ended: () => void) => void;
    signalled?: (signal: string, child: Shell, ended: () => void) => void;
  },
) {
  const { dir } = project(t);
  const signals: { signal: string; at: number }[] = [];
  let clock = 0;
  let group = true;
  let child: Shell | undefined;
  const ended = () => void (group = false);
  const now = t.mock.method(performance, "now", () => (clock += 1000));
  const kill = t.mock.method(process, "kill", (pid: number, signal: string | number) => {
    assert.equal(Math.abs(pid), child!.pid, "only the check is asked about or signalled");
    const runs = pid < 0 ? group : child!.exitCode === null && child!.signalCode === null;
    if (!runs) throw Object.assign(new Error("no such process"), { code: "ESRCH" });
    if (signal === 0) return true;
    assert.ok(pid < 0, "the whole group is signalled");
    signals.push({ signal: String(signal), at: clock });
    signalled(String(signal), child!, ended);
    return true;
  });
  shell.starts = (started) => {
    child = started;
    starts(started, ended);
  };
  try {
    const result = await runCheck({ name: "unit", run: "unit", timeoutMinutes } as Parameters<typeof runCheck>[0],
      dir, join(dir, "unit.log"), {}, { quiet: true });
    return { ...result, signals, group };
  } finally {
    now.mock.restore();
    kill.mock.restore();
  }
}
const SOON = 0.0005;

test("retries-18: a check that passes its time limit fails, even if it then ends well", async (t) => {
  const { passed, timedOut, exitCode, signals, group } = await checked(t, SOON, {
    signalled(_, child, ended) {
      ended();
      child.exits(0);
      child.closes();
    },
  });
  assert.deepEqual({ passed, timedOut, exitCode, group }, { passed: false, timedOut: true, exitCode: 0, group: false });
  assert.deepEqual(signals.map(({ signal }) => signal), ["SIGTERM"]);
});

for (const [what, shellEnds] of [["ignores the first signal", false], ["outlives its shell", true]] as const) {
  test(`retries-18: a group that ${what} after the time limit is killed whole, once its grace is over`, async (t) => {
    const { passed, timedOut, signals, group } = await checked(t, SOON, {
      signalled(signal, child, ended) {
        if (signal === "SIGTERM") {
          // Its end is seen only later, as that of a real process.
          if (shellEnds) setImmediate(() => child.exits(null, "SIGTERM"));
          return;
        }
        ended();
        if (!shellEnds) child.exits(null, "SIGKILL");
        child.closes();
      },
    });
    assert.deepEqual({ passed, timedOut, group }, { passed: false, timedOut: true, group: false });
    assert.deepEqual(signals.map(({ signal }) => signal), ["SIGTERM", "SIGKILL"]);
    assert.ok(signals[1]!.at - signals[0]!.at >= 5_000, JSON.stringify(signals));
  });
}

test("retries-18: a check that ends within its time limit is judged by its exit code", async (t) => {
  for (const code of [0, 1]) {
    const { passed, timedOut, signals } = await checked(t, 5, {
      starts(child, ended) {
        ended();
        child.exits(code);
        child.closes();
      },
    });
    assert.deepEqual({ passed, timedOut, signals }, { passed: code === 0, timedOut: false, signals: [] });
  }
});

for (const retries of [0, 1, 3]) {
  test(`retries-19: a grant of ${retries} retries gives so many, and none starts the count of failed merges again`, async (t) => {
    const { db, dir, repo, paths, order, settleAll } = project(t);
    writeFileSync(join(dir, "config", "config.yaml"), JSON.stringify({
      accounts: { personal: {} }, side: "personal", factories: [{ path: repo }], trees: [{ path: dir, accounts: ["personal"] }],
    }));
    const authority = await currentAuthority(repo, { account: "personal" });
    const { orderId } = order("a", { direct: false });
    settleAll(orderId);
    const { grantId } = issueGrant(db, authority, "issue", {
      level: "outcome", outcome: "it works", criteria: [{ id: "o1", text: "it works", check: "test", evidence: "automated" }],
      scope: { paths: ["src/**"], leave: [] }, actions: ["retry"], choices: [],
      limits: { retries, concurrent: 9, ceilingMicros: null }, expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    });
    linkWork(db, { subjectId: orderId, repo: authority.repo, kind: "order", grantId, scope: { paths: ["src/**"], leave: [] } });
    let woken = 0;
    let blocks = 0;
    /** Blocks the order, and lets supervision resolve that. */
    const blocked = async (cause: "not_started" | "grant" = "not_started") => {
      blockOrder(db, orderId, `the worktree was busy ${++blocks}`, undefined, cause);
      projectStates(db, authority.repo);
      const pending = db.prepare("SELECT id FROM intents WHERE state = 'pending'").all();
      assert.equal(pending.length, 1);
      for (const { id } of pending) await resolveIntent({ db, paths, wake: () => void woken++ }, id as string);
      const { state } = orderById(db, orderId);
      settleAll(orderId);
      return { state, counted: countRetries(db, orderId, grantId) };
    };
    const cap = retries + 1;
    const fails = () => {
      const taken = recordMergeFailure(db, orderId, failures.check, cap);
      settleAll(orderId);
      return taken;
    };

    assert.equal(fails(), true);
    for (let used = 1; used <= retries; used++) {
      assert.deepEqual(await blocked(), { state: "open", counted: used });
      assert.equal(fails(), true);
    }
    assert.equal(fails(), false);
    // What a grant itself had stopped is reopened, but that is no retry.
    assert.deepEqual(await blocked("grant"), { state: "open", counted: retries });
    assert.equal(fails(), false);
    assert.deepEqual(await blocked(), { state: "blocked", counted: retries });
    assert.equal(woken, retries + 1);
    const { why } = packetRows(db, authority.repo).at(-1)!.body as { why: { stopped: string; code: string } };
    assert.equal(why.code, "over_limit");
    assert.equal(why.stopped, `its ${retries} retries are used up`);
    // The owner's own word does start the count again.
    addInput(db, orderId, "Go on.");
    assert.equal(fails(), true);
  });
}

const report = "a.ts:1 says `mine`.\n\n```ts\nconst x = $HOME;\n```\n\n## b.ts\n  - $& and $1\tstay  as they are";
const previous = "## The previous review";
const sendBack = ({ db, orderId }: Station, text: string) => {
  blockOrder(db, orderId, "only the owner merges it", { action: { kind: "merge", protectedPaths: [] } });
  return addInput(db, orderId, text);
};

test("retries-20: a review after one that asked for changes gets that report and the diff since the commit that it read", async (t) => {
  const { reviewed, run } = await station(t);
  run("implementer");
  const read = worktree.head;
  const first = await reviewed("changes_requested", report);
  assert.ok(!first.brief.includes(previous));
  assert.doesNotMatch(first.brief, /runtime rule takes precedence/);
  run("implementer");
  worktree.head = "a".repeat(40);
  world.fixDiff = "diff --git a/a.ts b/a.ts\n-mine\n+ours\n";
  const { brief } = await reviewed("changes_requested", "Another report.");
  assert.match(brief, /runtime rule takes precedence/);
  assert.ok(brief.includes(previous) && brief.includes("reported `changes_requested`"), brief);
  assert.ok(brief.includes(`\n\`\`\`\`\n${report}\n\`\`\`\`\n`), brief);
  assert.ok(brief.includes(`The diff from \`${read}\` to \`${worktree.head}\`.`), brief);
  assert.ok(brief.includes(`\n\`\`\`diff\n${world.fixDiff}\`\`\``), brief);
  assert.deepEqual(world.compared, [[read, worktree.head]]);

  // Only the newest report, and here nothing was changed after it.
  world.fixDiff = "";
  const { brief: next } = await reviewed("approve");
  assert.ok(next.includes("\nAnother report.\n") && !next.includes(report), next);
  assert.ok(next.includes(`Nothing changed between \`${worktree.head}\` and \`${worktree.head}\`.`), next);
});

for (const baseline of ["unknown", "gone"] as const) {
  test(`retries-20: a review whose earlier commit is ${baseline} is told so, and is given no guess`, async (t) => {
    const { db, reviewed, run } = await station(t);
    run("implementer");
    const read = worktree.head;
    const prior = await reviewed("changes_requested", report);
    const finding = { id: "F1", file: "a.ts", startLine: 1, endLine: 1, kind: "other", required: true, text: "Needs a fix", state: "open" };
    db.prepare("UPDATE attempts SET findings = ? WHERE attempt_id = ?").run(JSON.stringify([finding]), prior.id);
    run("implementer");
    worktree.head = "a".repeat(40);
    world.fixDiff = "+a guess\n";
    if (baseline === "gone") world.gone = [read];
    else db.prepare("UPDATE attempts SET base_commit = NULL").run();
    const { brief, record } = await reviewed("approve");
    assert.match(brief, /runtime rule takes precedence/);
    assert.ok(brief.includes("Needs a fix"), brief);
    assert.deepEqual(record.review!.findings!.earlier, [finding]);
    const linked = referencesOf(brief).find(({ path }) => path.endsWith("previous-review.md"))!.content.toString();
    assert.equal(linked, `${report}\n\nrequired [other] a.ts:1-1 F1: Needs a fix`);
    assert.match(brief, /The fix diff is unavailable, .*Review the whole diff afresh\./);
    assert.equal(brief.includes("The commit that it read is not recorded."), baseline === "unknown");
    assert.equal(brief.includes(`It read the commit \`${read}\`.`), baseline === "gone");
    assert.ok(!brief.includes("a guess"), brief);
    assert.deepEqual(world.compared, []);
  });
}

test("retries-20: a review after an approval gets it only while a change that the owner sent back is open", async (t) => {
  const made = await station(t);
  const { db, orderId, reviewed, run } = made;
  run("implementer");
  const prior = await reviewed("approve", report);
  const finding = { id: "F1", file: "a.ts", startLine: 1, endLine: 1, kind: "other", required: false, text: "A prior note", state: "open" };
  db.prepare("UPDATE attempts SET findings = ? WHERE attempt_id = ?").run(JSON.stringify([finding]), prior.id);
  assert.equal(previousReview(db, orderId), undefined);
  const next = await reviewed("approve", report);
  assert.ok(!next.brief.includes(previous) && !next.brief.includes("## The fix diff"), next.brief);
  assert.match(next.brief, /runtime rule takes precedence/);
  assert.ok(next.brief.includes("A prior note"), next.brief);
  assert.deepEqual(next.record.review!.findings!.earlier, [finding]);

  sendBack(made, "Rename it.");
  run("implementer");
  assert.equal(previousReview(db, orderId)!.summary, report);
  const { brief } = await reviewed("approve", "It is renamed.");
  assert.ok(brief.includes("reported `approve`") && brief.includes(`\n${report}\n`), brief);

  assert.equal(previousReview(db, orderId), undefined);
  assert.ok(!(await reviewed("approve")).brief.includes(previous));
});

test("retries-20: another review of a one-order feature gets neither the report nor the diff", async (t) => {
  for (const outcome of ["changes_requested", "too_large", "approve"]) {
    const made = await station(t, "whole");
    const { db, orderId, reviewed, run } = made;
    run("implementer");
    await reviewed(outcome, report);
    run(fixer);
    sendBack(made, "Rename it.");
    assert.equal(previousReview(db, orderId), undefined);
    const { brief } = await reviewed("approve");
    assert.ok(!brief.includes(previous) && !brief.includes("## The fix diff") && !brief.includes(report), brief);
    assert.doesNotMatch(brief, /runtime rule takes precedence/);
    assert.deepEqual(world.compared, []);
  }
});

const words = ["  Use ```ts fences``` and $HOME.\n\n\tKeep `this` indent.", "Then rename it: $& and $1."];
const inOrder = (brief: string, texts: string[]) => {
  const places = texts.map((text) => brief.indexOf(`\n${text}\n`));
  assert.ok(places.every((place, i) => place > (places[i - 1] ?? 0)), `${places}: ${brief}`);
};

test("retries-21: what the owner sent back reaches every later review word for word, in the order sent", async (t) => {
  const made = await station(t);
  const { db, orderId, reviewed, run } = made;
  run("implementer");
  // A reply to another stop sends nothing back.
  blockOrder(db, orderId, "which one?");
  addInput(db, orderId, "The first one.");
  const { brief } = await reviewed("approve");
  assert.ok(!brief.includes("## The owner's directions") && !brief.includes("The first one."), brief);
  for (const [i, text] of words.entries()) {
    sendBack(made, text);
    run("implementer");
    // The first of these reads the revision. The second comes when it is done.
    for (const outcome of ["changes_requested", "approve"]) {
      const { brief } = await reviewed(outcome);
      assert.match(brief, /## The owner's directions/);
      inOrder(brief, words.slice(0, i + 1));
      assert.ok(!brief.includes("The first one."), brief);
      run("implementer");
    }
  }
});

test("retries-21: in a one-order feature it reaches the tester-fixer, its retry, and a review that the owner asks for", async (t) => {
  const made = await station(t, "whole");
  const { db, orderId, reviewed, launch, end, run } = made;
  run("implementer");
  await reviewed("approve", report);
  const first = await launch(fixer);
  assert.doesNotMatch(first.brief, /The owner sent the change back/);
  end(first.id);
  for (const [i, text] of words.entries()) {
    sendBack(made, text);
    for (const passed of [false, true]) {
      const { id, brief } = await launch(fixer);
      assert.match(brief, /The owner sent the change back after that review/);
      inOrder(brief, [report, ...words.slice(0, i + 1)]);
      end(id, { outcome: passed ? "done" : "failed", passed });
    }
  }
  addInput(db, orderId, "Review it again.");
  inOrder((await reviewed("approve")).brief, words);
});

test("retries-22: the report counts the required findings of known kinds in the window's reviews that did not approve", (t) => {
  const { db, dir, repo } = project(t);
  const from = Date.UTC(2026, 0, 2);
  const to = Date.UTC(2026, 0, 3);
  const kinds = ["wrong-behavior", "missing-test", "weakened-check", "outside-plan", "other"];
  const ends = [from - 1, from, from + 1000, to - 1, to, to + 1000];
  const seen = { counted: 0, unrecognized: 0, left: 0 };
  forSeeds(40, (random, seed) => {
    // Another repository in the same records has a finding of its own.
    for (const mine of [false, true]) {
      const own = mine ? `${repo}-${seed}` : `${repo}-other-${seed}`;
      const slug = mine ? `s${seed}` : `other-${seed}`;
      const expected: Record<string, number> = {};
      let reviews = 0;
      let without = 0;
      for (let i = mine ? random(6) : 1; i > 0; i--) {
        const lines = Array.from({ length: random(4) }, () => pick(random, [
          ...kinds.map((kind) => ({ kind, text: `- required [${kind}] a.ts:1: x` })),
          { kind: undefined, text: "required [style] a.ts:1: x" },
          { kind: undefined, text: "note: a.ts:1: x" },
          { kind: undefined, text: "fixed [other] a.ts:1: x" },
        ]));
        const outcome = pick(random, ["changes_requested", "too_large", "approve"]);
        const result = random(5) ? "reported" : "no_report";
        const end = pick(random, ends);
        const claimed = claimAttempt(db, {
          factory: "t", repo: own, slug, title: slug, goal: "g", definitionHash: "h", role: reviewer, checks: [],
          minutes: 1, lastRunDir: 0, runDir: (id) => join(dir, id),
        });
        assert.ok("attemptId" in claimed);
        const id = claimed.attemptId;
        const summary = lines.map(({ text }) => text).join("\n");
        recordResult(db, id, { result, outcome, summary, changedLines: 0, endedAt: new Date(end).toISOString() });
        finishAttempt(db, id, true);
        if (outcome === "approve" || result !== "reported" || end < from || end >= to) {
          seen.left++;
          continue;
        }
        reviews++;
        const known = lines.flatMap(({ kind }) => kind ?? []);
        for (const kind of known) expected[kind] = (expected[kind] ?? 0) + 1;
        if (known.length) seen.counted++;
        else {
          without++;
          seen.unrecognized++;
        }
      }
      if (!mine) continue;
      const { requiredFindingsByKind, reviewsWithoutRecordedKinds } = reportOf(own, from, to).overall.rework;
      const unknown = reviews > 0 && without === reviews;
      assert.deepEqual(requiredFindingsByKind, unknown ? null : expected);
      assert.equal(reviewsWithoutRecordedKinds, without);
    }
  });
  assert.ok(Object.values(seen).every((n) => n > 10), JSON.stringify(seen));
});

test("retries-22: apart from the check of finding records, no other source file of the command knows the kinds", () => {
  const src = new URL("../../src/", import.meta.url);
  const knowing = readdirSync(src).filter((file) => file.endsWith(".ts"))
    .filter((file) => /requiredKinds|wrong-behavior|missing-test|weakened-check|outside-plan/.test(readFileSync(new URL(file, src), "utf8")));
  assert.deepEqual(knowing.sort(), ["report.ts", "review-findings.ts"]);
});
