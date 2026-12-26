// `sf merge` and the foreman's merge tool, with stub workers in real hc terminals and the real pi against a fake model.
import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { openDb, setMerged } from "../src/db.ts";
import { cli, finished, git, hc, PROJECT_STATE_DIR, repo, root, sf, started, until } from "./env.ts";
import { type Call } from "./fake.ts";
import {
  accepted, brief, commitOnMain, doing, ended, failSuite, hasBranch, head, heldAuto, heldMerges, hold, idle, ledger, merge,
  mergeFailures, mergeLog, model, options, order, passed, proofs, refused, rosterOrder, running, script, slow, sql, task,
  unchecked, underAuto, withFull, withPi, worktree,
} from "./merge-env.ts";

const waits = (slug: string) => mergeLog(slug).match(/waiting for the merges of /g)?.length ?? 0;

const mergeRow = (slug: string) => sql("SELECT pid, restarted FROM merges WHERE order_id = ?", `t/${slug}`)[0];
const mergePids = (slug: string) =>
  spawnSync("pgrep", ["-f", `main.ts merge-run (--foreman )?t/${slug}$`], { encoding: "utf8" })
    .stdout.split("\n").filter(Boolean).map(Number);

/** Kills the order's merge process. It does not read the roster, which would start the merge again. */
async function killMerge(slug: string) {
  process.kill(mergeRow(slug).pid, "SIGKILL");
  await until(() => !running("merge-run", slug), `the killed merge of ${slug} to end`);
}

function reconciled() {
  const result = sf(["reconcile"]);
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
    const { pid } = mergeRow(slug);
    await killMerge(slug);
    await Promise.all([reconcile(), reconcile()]);
    await reconcile();
    const pids = mergePids(slug);
    assert.deepEqual(pids, [mergeRow(slug).pid]);
    assert.notEqual(pids[0], pid);
    assert.deepEqual(rosterOrder(slug).merge, shown);
  }
  await inLine(slug, 3);
}

test("a foreman's merge that was killed while it waited is started again", withPi, async () => {
  await heldAuto(async (release) => {
    script("slain");
    await doing("slain", "waiting");
    await until(() => !running("wake-run", "slain"), "the wake of slain");
    await killTwice("slain");
    release();
    await until(() => order("slain").state === "merged" && idle("slain"), "slain to merge");
    assert.match(mergeLog("slain"), / merge t\/slain after waiting \d+ s, asked by the foreman$/m);
    assert.equal(waits("slain"), 3, mergeLog("slain"));
  });
});

test("a foreman's merge that is started again still may not change a protected path", withPi, async () => {
  const factory = join(repo, ".factory/factory.yaml");
  const manual = readFileSync(factory, "utf8");
  writeFileSync(factory, manual.replace("  id: t\n", '  id: t\n  protectedPaths: ["guard-*"]\n'));
  try {
    await heldAuto(async (release) => {
      script("guard-back");
      await doing("guard-back", "waiting");
      await until(() => !running("wake-run", "guard-back"), "the wake of guard-back");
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
  await until(() => !running("merge-run", "mine"), "the merge of mine");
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
    await until(() => !running("merge-run", "felled"), "the merge of felled");
    assert.equal(order("felled").state, "merged", mergeLog("felled"));
    assert.match(mergeLog("felled"), / merge t\/felled after waiting \d+ s, asked by the owner$/m);
    assert.equal(waits("felled"), 3, mergeLog("felled"));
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
    await until(() => !running("merge-run", "reused"), "the merge of reused");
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
    assert.equal(mergeRow(slug).restarted, 1);
  } finally {
    rmSync(hold, { force: true });
  }
  await until(() => !running("merge-run", slug), `the merge of ${slug}`);
  assert.equal(order(slug).state, "merged", mergeLog(slug));
});

test("a killed merge of a merged order is started once more to remove the branch", options, async () => {
  for (const [slug, again] of [["buried", true], ["entombed", false]] as const) {
    await task(slug, `${slug}-a`);
    git(repo, "merge", "-q", "--ff-only", `sf/${slug}`);
    sql("UPDATE orders SET state = 'merged', merged_commit = ? WHERE slug = ?", head("main"), slug);
    const release = heldMerges();
    try {
      accepted(slug);
      await inLine(slug, 1);
      // Marking the order merged gives its merge a new restart.
      sql("UPDATE merges SET restarted = 1 WHERE order_id = ?", `t/${slug}`);
      const db = openDb(join(PROJECT_STATE_DIR, "sf.sqlite"));
      setMerged(db, `t/${slug}`, head("main"));
      db.close();
      assert.equal(mergeRow(slug).restarted, 0);
      await killMerge(slug);
      if (!again) sql("UPDATE merges SET restarted = 1 WHERE order_id = ?", `t/${slug}`);
      reconciled();
      if (!again) assert.deepEqual([mergeRow(slug), mergePids(slug)], [undefined, []]);
    } finally {
      release();
    }
    await until(() => !running("merge-run", slug), `the merge of ${slug}`);
    assert.equal(order(slug).state, "merged", mergeLog(slug));
    assert.deepEqual([existsSync(worktree(slug)), hasBranch(slug)], [!again, !again], mergeLog(slug));
  }
});

test("of two sf merge at once for one order, only one is accepted", options, async () => {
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
  await until(() => !running("merge-run", "twice"), "the merge of twice");
  assert.equal(order("twice").state, "merged", mergeLog("twice"));
  assert.equal(waits("twice"), 1, mergeLog("twice"));
});

test("the foreman is refused a merge during the owner's merge", withPi, async () => {
  await passed("crossed");
  await heldAuto(async (release) => {
    accepted("crossed");
    model.scripts.crossed = (): Call[] => [["merge", {}]];
    const text = join(root, "crossed.say");
    writeFileSync(text, "Merge it.\n");
    const said = sf(["say", "t/crossed", "--text-file", text]);
    assert.equal(said.status, 0, said.stderr);
    // The merge only waits in line.
    assert.equal(said.stderr, "");
    const decision = () =>
      sql("SELECT d.result FROM decisions d JOIN events e USING (event_id) WHERE e.order_id = 't/crossed' AND d.tool = 'merge'")[0];
    await until(() => decision() && !running("wake-run", "crossed"), "the wake of crossed");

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

/** Sends the owner's reply and returns what `sf say` wrote to stderr. */
function say(slug: string, reply: string): string {
  const text = join(root, `${slug}.say`);
  writeFileSync(text, `${reply}\n`);
  const said = sf(["say", `t/${slug}`, "--text-file", text]);
  assert.equal(said.status, 0, said.stderr);
  assert.deepEqual(Object.keys(JSON.parse(said.stdout)), ["order", "slug", "event"]);
  return said.stderr;
}

const settled = (slug: string) =>
  sql("SELECT 1 FROM events WHERE order_id = ? AND settled_at IS NOT NULL", `t/${slug}`).length;

const checkingFixed = (slug: string) => {
  const log = join(PROJECT_STATE_DIR, "orders", slug, "merge.log");
  return until(() => existsSync(log) && mergeLog(slug).includes("running fixed"), `the check of ${slug}`);
};

const mergedIdle = (slug: string) => until(() => order(slug).state === "merged" && idle(slug), `${slug} to merge`);

test("a reply during the owner's merge is warned of, and reported unread once it lands", withPi, async () => {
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

test("a reply during the foreman's merge is warned of, and reported unread once it lands", withPi, async () => {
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
