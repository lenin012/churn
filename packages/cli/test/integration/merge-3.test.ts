// `churn merge` and the foreman's merge tool, with stub workers in real hc terminals and the stand-in foreman against a fake model.
import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { openDb, setMerged } from "../../src/db.ts";
import { agentRunning, cli, finished, git, hc, PROJECT_STATE_DIR, repo, root, churn, started, until } from "../env.ts";
import { type Call } from "../fake.ts";
import {
  accepted, allWaiting, brief, commitOnMain, doing, ended, failSuite, hasBranch, head, heldAuto, heldMerges, hold, idle,
  ledger, merge, mergeFailures, mergeLog, model, options, order, passed, proofs, refused, rosterOrder, script,
  slow, sql, task, unchecked, underAuto, withFull, worktree,
} from "../merge-env.ts";
import * as state from "../wait-state.ts";
import { exited, merging, waking } from "../wait-state.ts";

const waits = (slug: string) => mergeLog(slug).match(/waiting for the merges of /g)?.length ?? 0;

const mergeRow = (slug: string) => state.mergeRow(`t/${slug}`);
const mergePids = (slug: string) =>
  spawnSync("pgrep", ["-f", `main.ts merge-run (--foreman )?t/${slug}$`], { encoding: "utf8" })
    .stdout.split("\n").filter(Boolean).map(Number);

/** Kills the order's merge process. It does not read the roster, which would start the merge again. */
async function killMerge(slug: string) {
  const { pid } = mergeRow(slug)!;
  process.kill(pid, "SIGKILL");
  await exited([pid]);
  return pid;
}

function reconciled() {
  const result = churn(["reconcile"]);
  assert.equal(result.status, 0, result.stderr);
}

/** Waits for the n-th process of the order's merge to stand in line. */
const inLine = (slug: string, n: number) =>
  until(() => existsSync(join(PROJECT_STATE_DIR, "orders", slug, "merge.log")) && waits(slug) === n, `${slug} to wait in line`);

/** Kills the waiting merge twice. Each time, reconciles that run at once and one after start one new process. */
async function killTwice(slug: string) {
  const reconcile = () =>
    new Promise<void>((resolve, reject) => {
      execFile(process.execPath, [cli, "reconcile"], { cwd: repo }, (error, _, stderr) =>
        error ? reject(new Error(stderr)) : resolve(),
      );
    });
  const shown = rosterOrder(slug).merge;
  for (const n of [1, 2]) {
    await inLine(slug, n);
    const pid = await killMerge(slug);
    await Promise.all([reconcile(), reconcile()]);
    await reconcile();
    const pids = mergePids(slug);
    assert.deepEqual(pids, [mergeRow(slug)!.pid]);
    assert.notEqual(pids[0], pid);
    assert.deepEqual(rosterOrder(slug).merge, shown);
  }
  await inLine(slug, 3);
}

test("a foreman's merge that was killed while it waited is started again", options, async () => {
  await heldAuto(async (release) => {
    script("slain");
    await doing("slain", "waiting");
    await until(() => !waking("t/slain"), "the wake of slain");
    await killTwice("slain");
    release();
    await until(() => order("slain").state === "merged" && idle("slain"), "slain to merge");
    assert.match(mergeLog("slain"), / merge t\/slain after waiting \d+ s, asked by the foreman$/m);
    assert.equal(waits("slain"), 3, mergeLog("slain"));
  });
});

test("a foreman's merge that is started again still may not change a protected path", options, async () => {
  const factory = join(repo, ".factory/factory.yaml");
  const manual = readFileSync(factory, "utf8");
  writeFileSync(factory, manual.replace("  id: t\n", '  id: t\n  protectedPaths: ["guard-*"]\n'));
  try {
    await heldAuto(async (release) => {
      script("guard-back");
      await doing("guard-back", "waiting");
      await until(() => !waking("t/guard-back"), "the wake of guard-back");
      await inLine("guard-back", 1);
      await killMerge("guard-back");
      reconciled();
      release();
      await until(() => order("guard-back").state === "blocked" && idle("guard-back"), "guard-back to be blocked");
      assert.equal(
        order("guard-back").reason,
        "merge: changes protected paths guard-back-a; only the owner merges it",
        mergeLog("guard-back"),
      );
    });
  } finally {
    writeFileSync(factory, manual);
  }
});

test("the owner's merge is on the roster as the owner's, and a second one is refused", options, async () => {
  await task("mine", "mine-a");
  const release = heldMerges();
  try {
    accepted("mine");
    const waiting = rosterOrder("mine");
    assert.deepEqual([waiting.merge.doing, waiting.merge.by], ["waiting", "owner"]);
    assert.equal(waiting.mergeable, false);
    refused("mine", /a merge is already under way/);
    // The rebased commit needs a check run of its own.
    commitOnMain("before-mine", "x\n");
    writeFileSync(hold, "");
    release();
    const log = join(PROJECT_STATE_DIR, "orders/mine/merge.log");
    await until(() => existsSync(log) && mergeLog("mine").includes("running fixed"), "the check of mine");
    const checking = rosterOrder("mine");
    assert.deepEqual(checking.merge, { askedAt: waiting.merge.askedAt, doing: "checking", by: "owner" });
    assert.equal(checking.mergeable, false);
    refused("mine", /a merge is already under way/);
  } finally {
    rmSync(hold, { force: true });
    release();
  }
  await until(() => !merging("t/mine"), "the merge of mine");
  assert.equal(order("mine").state, "merged", mergeLog("mine"));
  assert.equal(rosterOrder("mine").merge, null);
  assert.equal(waits("mine"), 1, mergeLog("mine"));
});

test("an owner's merge that was killed while it waited is started again", options, async () => {
  await task("felled", "felled-a");
  const release = heldMerges();
  try {
    accepted("felled");
    await killTwice("felled");
    release();
    await until(() => !merging("t/felled"), "the merge of felled");
    assert.equal(order("felled").state, "merged", mergeLog("felled"));
    assert.match(mergeLog("felled"), / merge t\/felled after waiting \d+ s, asked by the owner$/m);
    assert.equal(waits("felled"), 3, mergeLog("felled"));
  } finally {
    release();
  }
});

test("a killed merge keeps its row, and watching it starts nothing", options, async () => {
  await task("watched", "watched-a");
  const release = heldMerges();
  try {
    accepted("watched");
    await inLine("watched", 1);
    const pid = await killMerge("watched");
    for (let poll = 0; poll < 5; poll++) {
      assert.equal(mergeRow("watched")?.pid, pid);
      assert.equal(merging("t/watched"), false);
      assert.deepEqual(mergePids("watched"), []);
      await sleep(50);
    }
    reconciled();
    release();
    await until(() => !merging("t/watched"), "the merge of watched");
    assert.equal(order("watched").state, "merged", mergeLog("watched"));
  } finally {
    release();
  }
});

test("a killed merge whose pid another process has got is started again", options, async () => {
  await task("reused", "reused-a");
  const release = heldMerges();
  try {
    accepted("reused");
    await inLine("reused", 1);
    await killMerge("reused");
    sql("UPDATE merges SET pid = ? WHERE order_id = 't/reused'", String(process.pid));
    reconciled();
    release();
    await until(() => !merging("t/reused"), "the merge of reused");
    assert.equal(order("reused").state, "merged", mergeLog("reused"));
  } finally {
    release();
  }
});

test("a merge that dies during its checks is started once more, and then blocks the order", options, async () => {
  const slug = "doomed";
  await task(slug, "doomed-a");
  commitOnMain("before-doomed", "x\n");
  const log = join(PROJECT_STATE_DIR, "orders", slug, "merge.log");
  const checking = (n: number) =>
    until(() => existsSync(log) && mergeLog(slug).match(/running fixed/g)?.length === n, `check ${n} of ${slug}`);
  writeFileSync(hold, "");
  try {
    accepted(slug);
    await checking(1);
    await killMerge(slug);
    reconciled();
    await checking(2);
    await killMerge(slug);
    reconciled();
    const reason = "merge: the merge process died, and so did the one started in its place";
    assert.deepEqual([order(slug).state, order(slug).reason], ["blocked", reason]);
    reconciled();
    assert.deepEqual([mergeRow(slug), mergePids(slug)], [undefined, []]);

    accepted(slug);
    await checking(3);
    await killMerge(slug);
    reconciled();
    await checking(4);
    assert.equal(mergeRow(slug)!.restarted, 1);
  } finally {
    rmSync(hold, { force: true });
  }
  await until(() => !merging(`t/${slug}`), `the merge of ${slug}`);
  assert.equal(order(slug).state, "merged", mergeLog(slug));
});

test("a killed merge of a merged order is started once more to remove the branch", options, async () => {
  for (const [slug, again] of [["buried", true], ["entombed", false]] as const) {
    await task(slug, `${slug}-a`);
    git(repo, "merge", "-q", "--ff-only", `churn/${slug}`);
    sql("UPDATE orders SET state = 'merged', merged_commit = ? WHERE slug = ?", head("main"), slug);
    const release = heldMerges();
    try {
      accepted(slug);
      await inLine(slug, 1);
      // Marking the order merged gives its merge a new restart.
      sql("UPDATE merges SET restarted = 1 WHERE order_id = ?", `t/${slug}`);
      const db = openDb(join(PROJECT_STATE_DIR, "churn.sqlite"));
      setMerged(db, `t/${slug}`, head("main"));
      db.close();
      assert.equal(mergeRow(slug)!.restarted, 0);
      await killMerge(slug);
      if (!again) sql("UPDATE merges SET restarted = 1 WHERE order_id = ?", `t/${slug}`);
      reconciled();
      if (!again) assert.deepEqual([mergeRow(slug), mergePids(slug)], [undefined, []]);
    } finally {
      release();
    }
    await until(() => !merging(`t/${slug}`), `the merge of ${slug}`);
    assert.equal(order(slug).state, "merged", mergeLog(slug));
    assert.deepEqual([existsSync(worktree(slug)), hasBranch(slug)], [!again, !again], mergeLog(slug));
  }
});

test("of two churn merge at once for one order, only one is accepted", options, async () => {
  await task("twice", "twice-a");
  const ask = () =>
    new Promise<{ status: unknown; stderr: string }>((resolve) => {
      execFile(process.execPath, [cli, "merge", "t/twice"], { cwd: repo }, (error, _, stderr) =>
        resolve({ status: error ? error.code : 0, stderr }),
      );
    });
  const release = heldMerges();
  try {
    const results = await Promise.all([ask(), ask()]);
    assert.deepEqual(results.map((r) => r.status).sort(), [0, 1], results.map((r) => r.stderr).join(""));
    assert.match(results.find((r) => r.status === 1)!.stderr, /a merge is already under way/);
  } finally {
    release();
  }
  await until(() => !merging("t/twice"), "the merge of twice");
  assert.equal(order("twice").state, "merged", mergeLog("twice"));
  assert.equal(waits("twice"), 1, mergeLog("twice"));
});

test("the foreman is refused a merge during the owner's merge", options, async () => {
  await passed("crossed");
  await heldAuto(async (release) => {
    accepted("crossed");
    model.scripts.crossed = (): Call[] => [["merge", {}]];
    const text = join(root, "crossed.say");
    writeFileSync(text, "Merge it.\n");
    const said = churn(["say", "t/crossed", "--text-file", text]);
    assert.equal(said.status, 0, said.stderr);
    // The merge only waits in line.
    assert.equal(withoutSetup(said.stderr), "");
    const decision = () =>
      sql("SELECT d.result FROM decisions d JOIN events e USING (event_id) WHERE e.order_id = 't/crossed' AND d.tool = 'merge'")[0];
    await until(() => decision() && !waking("t/crossed"), "the wake of crossed");

    assert.match(decision().result, /^refused: a merge is already under way/);
    assert.equal(rosterOrder("crossed").merge.by, "owner");
    assert.equal(order("crossed").state, "open");
    assert.equal(waits("crossed"), 1, mergeLog("crossed"));
    release();
    await until(() => order("crossed").state === "merged" && idle("crossed"), "crossed to merge");
    // The foreman acted on the reply.
    assert.equal(rosterOrder("crossed").unreadReply, false);
  });
});

const warning = "A merge is running: this reply may not be read\n";
/** stderr without the line that an installation with no side adds. */
function withoutSetup(stderr: string) {
  return stderr.replace(/^No side is declared.*\n/m, "");
}

/** Sends the owner's reply and returns what `churn say` wrote to stderr. */
function say(slug: string, reply: string): string {
  const text = join(root, `${slug}.say`);
  writeFileSync(text, `${reply}\n`);
  const said = churn(["say", `t/${slug}`, "--text-file", text]);
  assert.equal(said.status, 0, said.stderr);
  assert.deepEqual(Object.keys(JSON.parse(said.stdout)), ["order", "slug", "event"]);
  return withoutSetup(said.stderr);
}

const settled = (slug: string) =>
  sql("SELECT 1 FROM events WHERE order_id = ? AND settled_at IS NOT NULL", `t/${slug}`).length;

const checkingFixed = (slug: string) => {
  const log = join(PROJECT_STATE_DIR, "orders", slug, "merge.log");
  return until(() => existsSync(log) && mergeLog(slug).includes("running fixed"), `the check of ${slug}`);
};

const mergedIdle = (slug: string) => until(() => order(slug).state === "merged" && idle(slug), `${slug} to merge`);

test("a reply during the owner's merge is warned of, and reported unread once it lands", options, async () => {
  await passed("late");
  assert.equal(say("late", "Read me."), "");
  await until(() => settled("late") === 3 && idle("late"), "the first reply of late");
  const prompts = model.prompts.late!.length;
  // The rebased commit needs a check run of its own.
  commitOnMain("before-late", "x\n");
  writeFileSync(hold, "");
  try {
    accepted("late");
    await checkingFixed("late");
    assert.equal(say("late", "Too late."), warning);
  } finally {
    rmSync(hold, { force: true });
  }
  await mergedIdle("late");
  assert.equal(rosterOrder("late").unreadReply, true);
  assert.equal(model.prompts.late!.length, prompts);
});

test("a reply during the foreman's merge is warned of, and reported unread once it lands", options, async () => {
  await heldAuto(async (release) => {
    script("tardy");
    await doing("tardy", "waiting");
    commitOnMain("before-tardy", "x\n");
    writeFileSync(hold, "");
    release();
    await checkingFixed("tardy");
    const prompts = model.prompts.tardy!.length;
    assert.equal(say("tardy", "Too late."), warning);
    rmSync(hold);
    await mergedIdle("tardy");
    assert.equal(rosterOrder("tardy").unreadReply, true);
    assert.equal(model.prompts.tardy!.length, prompts);
  });
});

test("a reply during a merge that fails is read by the foreman", options, async () => {
  await passed("heard");
  commitOnMain("broken", "x\n");
  try {
    writeFileSync(hold, "");
    try {
      accepted("heard");
      await checkingFixed("heard");
      assert.equal(say("heard", "Still here."), warning);
    } finally {
      rmSync(hold, { force: true });
    }
    await until(() => order("heard").state === "blocked" && idle("heard"), "heard to be blocked");
    assert.ok(model.prompts.heard!.some((prompt) => prompt.includes("the owner says:\nStill here.")));
    assert.equal(rosterOrder("heard").unreadReply, false);
  } finally {
    git(repo, "rm", "-q", "broken");
    git(repo, "commit", "-q", "-m", "mended after heard");
  }
});

test("a reply that was read before the merge is not reported unread", options, async () => {
  await passed("early");
  assert.equal(say("early", "Read me."), "");
  await until(() => settled("early") === 3 && idle("early"), "the reply of early");
  await merge("early");
  assert.equal(order("early").state, "merged", mergeLog("early"));
  assert.equal(rosterOrder("early").unreadReply, false);
});

async function underFull(run: () => Promise<void>) {
  const factory = join(repo, ".factory/factory.yaml");
  const manual = readFileSync(factory, "utf8");
  writeFileSync(factory, withFull(manual));
  try {
    await run();
  } finally {
    writeFileSync(factory, manual);
    rmSync(failSuite, { force: true });
  }
}

const noted = () => (existsSync(ledger) ? readFileSync(ledger, "utf8").split("\n").filter(Boolean) : []);
/** What a merge that ran every check on `commit` writes. */
const everyCheck = (commit: string) => ["setup", "fixed", "start", "end"].map((what) => `${what} ${commit}`);
const ran = (slug: string) => [...mergeLog(slug).matchAll(/ running (\S+) on /g)].map((match) => match[1]);

test("a full gate takes no worker proof, keeps the target on a failed suite, and reuses its own passes", options, async () => {
  await underFull(async () => {
    for (const file of ["full-a", "full-b"]) await task("full", file, "yes", "implementer", "churn check setup\n");
    const [main, tip] = [head("main"), head("churn/full")];
    // What the worker of the second task proved on the very commit that is to land.
    assert.deepEqual(
      proofs("full", tip).sort((a, b) => a.name.localeCompare(b.name)),
      ["fixed", "setup", "suite -- full-a", "suite -- full-b"].map((name) => ({ name, passed: 1 })),
    );

    rmSync(ledger, { force: true });
    writeFileSync(failSuite, "");
    await merge("full");
    assert.equal(order("full").reason, `merge: suite failed on ${tip.slice(0, 7)}`, mergeLog("full"));
    assert.equal(head("main"), main);
    assert.deepEqual(noted(), everyCheck(tip));

    rmSync(failSuite);
    rmSync(ledger);
    await merge("full");
    assert.deepEqual(order("full"), { state: "merged", reason: null, merged_commit: tip }, mergeLog("full"));
    assert.equal(head("main"), tip);
    assert.deepEqual(noted(), [`start ${tip}`, `end ${tip}`]);
    assert.deepEqual(ran("full"), ["setup", "fixed", "suite", "suite"]);
  });
});

test("a full gate runs every declared check for an owner's order that names none", options, async () => {
  await underFull(async () => {
    await task("plain", "plain-a", "yes", "planner");
    commitOnMain("before-plain", "x\n");
    rmSync(ledger, { force: true });
    await merge("plain");

    assert.equal(order("plain").state, "merged", mergeLog("plain"));
    assert.equal(order("plain").merged_commit, head("main"));
    assert.deepEqual(noted(), everyCheck(head("main")));
  });
});

test("a full gate runs every declared check for a foreman's order that names none", options, async () => {
  await underAuto(withFull, async () => {
    rmSync(ledger, { force: true });
    unchecked("led", brief("led-a"));
    await ended("led");

    assert.equal(order("led").state, "merged", mergeLog("led"));
    assert.equal(order("led").merged_commit, head("main"));
    assert.deepEqual(noted(), everyCheck(head("main")));
  });
});

test("a full gate runs no check when nothing lands", options, async () => {
  await underFull(async () => {
    const { terminal } = started("implementer", "idle", "say Did it.\\nOUTCOME: done");
    await finished(terminal);
    await hc.rm(terminal);
    commitOnMain("before-idle", "x\n");
    const main = head("main");
    rmSync(ledger, { force: true });
    await merge("idle");

    assert.equal(order("idle").state, "merged", mergeLog("idle"));
    assert.equal(head("main"), main);
    assert.deepEqual(noted(), []);
    assert.deepEqual(ran("idle"), []);
  });
});

test("the full checks of two orders of one repository do not interleave", options, async () => {
  await underFull(async () => {
    const slugs = ["lane", "lane-two"];
    for (const slug of slugs) await task(slug, `${slug}-a`, "yes", "planner");
    rmSync(ledger, { force: true });
    writeFileSync(slow, "");
    try {
      for (const slug of slugs) accepted(slug);
      await allWaiting(slugs);
      await until(() => noted().some((line) => line.startsWith("start ")), "the first suite to start");
      // One merge is in its suite, and the other has not passed the line.
      assert.equal(slugs.filter((slug) => / merge t\/\S+ after waiting /.test(mergeLog(slug))).length, 1);
      const commit = noted()[0]!.split(" ")[1]!;
      assert.deepEqual(noted(), everyCheck(commit).slice(0, 3));
      rmSync(slow, { force: true });
      await until(() => slugs.every((slug) => !merging(`t/${slug}`)), "both merges");
    } finally {
      rmSync(slow, { force: true });
    }

    for (const slug of slugs) assert.equal(order(slug).state, "merged", mergeLog(slug));
    const last = head("main");
    const first = slugs.map((slug) => order(slug).merged_commit).find((commit) => commit !== last);
    assert.deepEqual(noted(), [...everyCheck(first), ...everyCheck(last)]);
  });
});

test("a full suite that fails the merge reaches the foreman's repair brief", options, async () => {
  await underFull(async () => {
    await passed("mend", [
      ["add_task", { role: "implementer", brief: "Mend it.\n\nstub:\nsleep 30" }],
      ["start_attempt", { task: 2 }],
    ]);
    const main = head("main");
    writeFileSync(failSuite, "");
    await merge("mend");
    const attempt = () => sql("SELECT run_dir, terminal FROM attempts WHERE attempt_id = 'mend/implementer/2'")[0];
    await until(() => attempt()?.terminal && idle("mend"), "the second attempt");

    assert.equal(head("main"), main);
    assert.deepEqual(mergeFailures("mend")[0].checks.map((c: { name: string }) => c.name), ["suite"]);
    const told = readFileSync(join(attempt().run_dir, "brief.md"), "utf8");
    const [{ logPath }] = mergeFailures("mend")[0].checks;
    assert.match(told, /## The merge failed the check `suite` /);
    assert.ok(told.includes(`Whole log: ${logPath}\n`), told);
    assert.match(told, /may show only the last package/);
    // The early failure comes before the end of the log, and the lines between are only in the whole log.
    assert.match(told, /✖ failing tests:\n\nearly-broken-test\n[\s\S]*\n…\n[\s\S]*later package passed 100\nBROKEN-SUITE\nchurn: a check gets only a short environment\..*\n~~~~/);
    assert.doesNotMatch(told, /later package passed 50\n/);
    assert.match(readFileSync(logPath, "utf8"), /later package passed 50\n/);
    // A wrapper that is killed before it has set itself up records no end.
    await until(agentRunning(attempt().run_dir), "the agent");
    await hc.kill(attempt().terminal);
    await finished(attempt().terminal);
    await until(() => order("mend").state === "blocked" && idle("mend"), "mend to settle");
  });
});
