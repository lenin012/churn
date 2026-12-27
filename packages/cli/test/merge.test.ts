// `churn merge` and the foreman's merge tool, with stub workers in real hc terminals and the real pi against a fake model.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { wtDriver } from "@churn/wt";
import { finished, git, hc, PROJECT_STATE_DIR, repo, churn, started, until } from "./env.ts";
import {
  commitOnMain, hasBranch, head, idle, merge, mergeLog, model, move, options, order, proofs, refused, rosterOrder, script,
  sql, task, toolNames, withPi, worktree,
} from "./merge-env.ts";

test("a passed order lands as the branch's own commits, and the worktree and branch go", options, async () => {
  await task("clean", "clean-a");
  await task("clean", "clean-b");
  const tip = head("churn/clean");
  assert.deepEqual([rosterOrder("clean").mergeable, rosterOrder("clean").mergedCommit], [true, null]);
  await merge("clean");

  assert.deepEqual(order("clean"), { state: "merged", reason: null, merged_commit: tip }, mergeLog("clean"));
  assert.equal(head("main"), tip);
  assert.equal(git(repo, "log", "-2", "--format=%s", "main"), "add clean-b\nadd clean-a");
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
  assert.equal(git(repo, "log", "-2", "--format=%s", "main"), "add moved-a\nmain: elsewhere");
  assert.deepEqual(proofs("moved", landed), [{ name: "fixed", passed: 1 }]);
});

test("a target that moves while the checks run is rebased onto again", options, async () => {
  await task("again", "again-a");
  commitOnMain("sooner", "x\n");
  writeFileSync(move, "");
  await merge("again");

  assert.equal(order("again").state, "merged", mergeLog("again"));
  assert.equal(order("again").merged_commit, head("main"));
  assert.equal(git(repo, "log", "-3", "--format=%s", "main"), "add again-a\nmoved\nmain: sooner");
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

test("a worktree with uncommitted changes blocks the order", options, async () => {
  await task("dirty", "dirty-a");
  const main = head("main");
  writeFileSync(join(worktree("dirty"), "loose"), "x\n");
  await merge("dirty");

  assert.equal(order("dirty").reason, `merge: uncommitted changes in ${worktree("dirty")}`);
  assert.equal(head("main"), main);
});

test("a branch whose head is an unresolved conflict is not merged", options, async () => {
  await task("stuck", "stuck-a", "branch");
  commitOnMain("stuck-a", "main\n");
  await wtDriver.leaveConflict(worktree("stuck"), "main");
  const main = head("main");
  await merge("stuck");

  assert.deepEqual([order("stuck").state, order("stuck").reason], ["blocked", "merge: the branch holds an unresolved conflict"], mergeLog("stuck"));
  assert.equal(head("main"), main);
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
  // git runs this as main takes its new commit, and only that once. pkill would skip the merge, its own ancestor.
  const hook = join(repo, ".git/hooks/reference-transaction");
  writeFileSync(
    hook,
    `#!/bin/sh\n[ "$1" = committed ] && grep -q ' refs/heads/main$' || exit 0\nrm "$0"\nps -ax -o pid=,command= | awk '/main.ts merge-run t\\/killed$/ { print $1 }' | xargs kill -9\n`,
  );
  chmodSync(hook, 0o700);
  await merge("killed");
  rmSync(hook, { force: true });
  await until(() => spawnSync("pgrep", ["-f", `${worktree("killed")} step push`]).status !== 0, "wt to end");
  assert.equal(head("main"), tip);
  assert.equal(order("killed").state, "open");
  assert.ok(existsSync(worktree("killed")));
  // What wt may not have finished in the main checkout.
  git(repo, "reset", "-q", "--hard");

  await merge("killed");
  assert.deepEqual(order("killed"), { state: "merged", reason: null, merged_commit: tip }, mergeLog("killed"));
  assert.ok(!existsSync(worktree("killed")) && !hasBranch("killed"));
});

test("with policy manual the foreman is given no merge tool", withPi, async () => {
  script("manual");
  await until(
    () => idle("manual") && sql("SELECT 1 FROM events WHERE order_id = 't/manual' AND settled_at IS NOT NULL").length === 2,
    "manual to settle",
  );

  for (const body of model.bodies) assert.deepEqual(toolNames(body).sort(), ["add_task", "block", "start_attempt"]);
  assert.equal(order("manual").state, "open");
  assert.ok(!existsSync(join(PROJECT_STATE_DIR, "orders/manual/merge.log")));
  assert.equal(rosterOrder("manual").merge, null);
});
