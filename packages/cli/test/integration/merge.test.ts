// `churn merge` and the foreman's merge tool, with stub workers in real hc terminals and the stand-in foreman against a fake model.
import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { finished, git, hc, repo, churn, started, until } from "../env.ts";
import { interruptPush } from "../git-fault.ts";
import {
  commitOnMain, hasBranch, head, merge, mergeLog, move, options, order, proofs, refused, rosterOrder, sql, task, worktree,
} from "../merge-env.ts";

test("a passed order lands as the branch's own commits, and the worktree and branch go", options, async () => {
  await task("clean", "clean-a");
  await task("clean", "clean-b");
  const tip = head("churn/clean");
  assert.deepEqual([rosterOrder("clean").mergeable, rosterOrder("clean").mergedCommit], [true, null]);
  await merge("clean");

  assert.deepEqual(order("clean"), { state: "merged", reason: null, merged_commit: tip }, mergeLog("clean"));
  assert.equal(head("main"), tip);
  assert.equal(git(repo, "log", "-2", "--format=%s", "main"), "test: add clean-b\ntest: add clean-a");
  assert.ok(!existsSync(worktree("clean")) && !hasBranch("clean"));
  // The proof of the second task's attempt stands, so nothing ran again.
  assert.doesNotMatch(mergeLog("clean"), /running fixed/);
  assert.deepEqual([rosterOrder("clean").mergeable, rosterOrder("clean").mergedCommit], [false, tip.slice(0, 7)]);
  refused("clean", /the work order is merged/);
});

test("a moved target is rebased onto, and the new head is proved and lands", options, async () => {
  await task("moved", "moved-a");
  const before = head("churn/moved");
  commitOnMain("elsewhere", "x\n");
  await merge("moved");

  const landed = head("main");
  assert.notEqual(landed, before);
  assert.deepEqual(order("moved"), { state: "merged", reason: null, merged_commit: landed }, mergeLog("moved"));
  assert.equal(git(repo, "log", "-2", "--format=%s", "main"), "test: add moved-a\nmain: elsewhere");
  assert.deepEqual(proofs("moved", landed), [{ name: "fixed", passed: 1 }]);
});

test("a target that moves while the checks run is rebased onto again", options, async () => {
  await task("again", "again-a");
  commitOnMain("sooner", "x\n");
  writeFileSync(move, "");
  await merge("again");

  assert.equal(order("again").state, "merged", mergeLog("again"));
  assert.equal(order("again").merged_commit, head("main"));
  assert.equal(git(repo, "log", "-3", "--format=%s", "main"), "test: add again-a\nmoved\nmain: sooner");
  assert.equal(mergeLog("again").match(/running fixed/g)!.length, 2);
});

test("a check that fails after the rebase blocks the order, and the target stays", options, async () => {
  await task("failing", "failing-a");
  commitOnMain("broken", "x\n");
  const main = head("main");
  await merge("failing");

  const tip = head("churn/failing");
  assert.equal(order("failing").state, "blocked");
  assert.equal(order("failing").reason, `merge: fixed failed on ${tip.slice(0, 7)}`);
  assert.equal(head("main"), main);
  assert.deepEqual(proofs("failing", tip), [{ name: "fixed", passed: 0 }]);
  git(repo, "rm", "-q", "broken");
  git(repo, "commit", "-q", "-m", "mended");
});

test("a rebase conflict blocks the order with the files", options, async () => {
  await task("conflict", "clash", "branch");
  commitOnMain("clash", "main\n");
  const [main, tip] = [head("main"), head("churn/conflict")];
  await merge("conflict");

  assert.deepEqual([order("conflict").state, order("conflict").reason], ["blocked", "merge: conflict with main in clash"]);
  assert.deepEqual([head("main"), head("churn/conflict")], [main, tip]);
  assert.ok(!existsSync(git(worktree("conflict"), "rev-parse", "--path-format=absolute", "--git-path", "rebase-merge")));
});

test("churn merge refuses an order that is not ready", options, async () => {
  refused("absent", /no work order t\/absent/);
  const { terminal } = started("implementer", "busy", "status working\nsleep 30");
  refused("busy", /task 1 is running/);
  await until(async () => (await hc.get(terminal))!.status?.state === "working", "the agent's status");
  await hc.kill(terminal);
  await finished(terminal);
  assert.equal(churn(["reconcile"]).status, 0);
  refused("busy", /task 1 is failed/);
  sql("DELETE FROM attempts WHERE order_id = 't/busy'");
  sql("DELETE FROM events WHERE order_id = 't/busy'");
  sql("DELETE FROM tasks WHERE order_id = 't/busy'");
  refused("busy", /the work order has no task/);
});

test("churn merge finishes the removal for an order already marked merged", options, async () => {
  await task("half", "half-a");
  git(repo, "merge", "-q", "--ff-only", "churn/half");
  sql("UPDATE orders SET state = 'merged', merged_commit = ? WHERE slug = 'half'", head("main"));
  await merge("half");
  assert.ok(!existsSync(worktree("half")) && !hasBranch("half"), mergeLog("half"));
});

test("churn merge killed after the fast-forward ends merged when run again", options, async () => {
  await task("killed", "killed-a");
  const tip = head("churn/killed");
  await interruptPush("killed", { moment: "after" });
  assert.equal(head("main"), tip);
  assert.equal(order("killed").state, "open");
  assert.ok(existsSync(worktree("killed")));

  await merge("killed");
  assert.deepEqual(order("killed"), { state: "merged", reason: null, merged_commit: tip }, mergeLog("killed"));
  assert.ok(!existsSync(worktree("killed")) && !hasBranch("killed"));
});

