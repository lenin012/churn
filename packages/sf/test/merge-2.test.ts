// `sf merge` and the foreman's merge tool, with stub workers in real hc terminals and the real pi against a fake model.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { protectedChanges } from "../src/merge.ts";
import { finished, git, hc, repo, root, until } from "./env.ts";
import { type Call } from "./fake.ts";
import {
  accepted, brief, commitOnMain, doing, ended, firstTask, handIn, hasBranch, head, heldAuto, hold, idle, merge,
  mergeFailures, mergeLog, model, options, order, passed, proofs, refused, rosterOrder, running, script, slow, sql, task,
  toolNames, unchecked, underAuto, underWay, withFull, withPi, worktree,
} from "./merge-env.ts";

test("with policy auto an order goes from sf order to merged with no other command", withPi, async () => {
  const factory = join(repo, ".factory/factory.yaml");
  const manual = readFileSync(factory, "utf8");
  writeFileSync(factory, manual.replace("    target: main\n", "    target: main\n    policy: auto\n"));
  try {
    script("auto");
    await until(() => order("auto")?.state !== "open" && idle("auto"), "auto to merge");

    assert.equal(order("auto").state, "merged", mergeLog("auto"));
    assert.equal(order("auto").merged_commit, head("main"));
    assert.ok(toolNames(model.bodies[0]!).includes("merge"));
    assert.equal(mergeLog("auto").match(/merge t\/auto after waiting \d+ s, asked by the foreman$/gm)!.length, 1);
    assert.ok(!existsSync(worktree("auto")));
  } finally {
    writeFileSync(factory, manual);
  }
});

test("two orders of one repository merged at once both land, one after the other", options, async () => {
  await task("first", "first-a");
  await task("second", "second-a");
  commitOnMain("before-both", "x\n");
  writeFileSync(slow, "");
  try {
    accepted("first");
    accepted("second");
    await until(() => !running("merge-run", "first") && !running("merge-run", "second"), "both merges");
  } finally {
    rmSync(slow);
  }

  const slugs = ["first", "second"];
  for (const slug of slugs) assert.equal(order(slug).state, "merged", mergeLog(slug));
  for (const slug of slugs) assert.match(mergeLog(slug), new RegExp(` merge t/${slug} after waiting \\d+ s, asked by the owner$`, "m"));
  const time = (slug: string, line: RegExp) => mergeLog(slug).split("\n").find((l) => line.test(l))!.split(" ")[0]!;
  const [early, late] = slugs.sort((a, b) => time(a, / merged /).localeCompare(time(b, / merged /)));
  assert.ok(time(late!, / waiting for the merges of /) < time(early!, / merged /), mergeLog(late!));
  assert.ok(time(late!, / merge t\//) >= time(early!, / merged /), mergeLog(late!));
  assert.equal(order(late!).merged_commit, head("main"));
});

test("protectedChanges finds changed, deleted, and nested files", async () => {
  const dir = join(root, "guarded");
  mkdirSync(dir);
  const write = (name: string, text: string) => {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  };
  const commit = () => {
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "x");
  };
  git(dir, "init", "-q", "-b", "main");
  for (const [name, value] of [["user.name", "test"], ["user.email", "test@example.invalid"], ["commit.gpgsign", "false"]]) {
    git(dir, "config", name!, value!);
  }
  for (const name of ["AGENTS.md", "gone.pem", "package.json", "plain"]) write(name, "1\n");
  commit();
  git(dir, "checkout", "-q", "-b", "change");
  rmSync(join(dir, "gone.pem"));
  for (const name of ["AGENTS.md", "plain", ".factory/workers/x.md", "sub/AGENTS.md", "packages/a/tsconfig.json"]) write(name, "2\n");
  commit();

  const patterns = [".factory/**", "AGENTS.md", "**/package.json", "tsconfig*.json", "**/*.pem"];
  assert.deepEqual(await protectedChanges(dir, "main", patterns), [
    ".factory/workers/x.md", "AGENTS.md", "gone.pem", "packages/a/tsconfig.json", "sub/AGENTS.md",
  ]);
  assert.deepEqual(await protectedChanges(dir, "main", []), []);
});

test("the foreman's merge of a protected path blocks the order, and the owner's lands it", withPi, async () => {
  const factory = join(repo, ".factory/factory.yaml");
  const manual = readFileSync(factory, "utf8");
  const auto = manual.replace("    target: main\n", "    target: main\n    policy: auto\n");
  writeFileSync(factory, auto.replace("  id: t\n", '  id: t\n  protectedPaths: ["guard-*"]\n'));
  try {
    model.scripts.guard = (prompt): Call[] => (prompt.includes("a new work order") ? firstTask("guard-a") : [["merge", {}]]);
    const main = head("main");
    handIn("guard");
    await until(() => order("guard")?.state === "blocked" && idle("guard"), "guard to be blocked");
    assert.equal(order("guard").reason, "merge: changes protected paths guard-a; only the owner merges it", mergeLog("guard"));
    assert.equal(head("main"), main);
    assert.equal(rosterOrder("guard").mergeable, true);
    assert.equal(rosterOrder("guard").merge, null);

    await merge("guard");
    assert.equal(order("guard").state, "merged", mergeLog("guard"));
    assert.equal(order("guard").merged_commit, head("main"));
    const asked = mergeLog("guard").matchAll(/merge t\/guard after waiting \d+ s, asked by the (owner|foreman)$/gm);
    assert.deepEqual([...asked].map((match) => match[1]), ["foreman", "owner"]);
  } finally {
    writeFileSync(factory, manual);
  }
});

test("a check that fails the merge goes to the foreman, whose worker is told the log", withPi, async () => {
  await passed("told", [
    ["add_task", { role: "implementer", brief: "Mend it.\n\nstub:\nsleep 30" }],
    ["start_attempt", { task: 2 }],
  ]);
  commitOnMain("broken", "x\n");
  try {
    await merge("told");
    const attempt = () => sql("SELECT run_dir, terminal FROM attempts WHERE attempt_id = 'told/implementer/2'")[0];
    await until(() => attempt()?.terminal && idle("told"), "the second attempt");

    assert.equal(order("told").state, "open", mergeLog("told"));
    const [{ created_at }] = sql("SELECT created_at FROM events WHERE order_id = 't/told' AND kind = 'merge_failed'");
    assert.deepEqual(rosterOrder("told").mergeFailure, { cause: "check", at: created_at });
    assert.equal(new Date(created_at).toISOString(), created_at);
    const [failure] = mergeFailures("told");
    assert.deepEqual([failure.cause, failure.checks.map((c: { name: string }) => c.name)], ["check", ["fixed"]]);
    assert.match(model.prompts.told!.at(-1)!, /Event: the merge failed: the checks fixed failed/);
    const told = readFileSync(join(attempt().run_dir, "brief.md"), "utf8");
    assert.match(told, /## The merge failed the check `fixed` on the commit `[0-9a-f]{40}` rebased onto main \(full log: `[^`]+fixed\.log`\)\. From its log:\n[\s\S]*?\n~~~~\nBROKEN-FILE\n~~~~/);
    await hc.kill(attempt().terminal);
    await finished(attempt().terminal);
    await until(() => idle("told"), "told to settle");
  } finally {
    git(repo, "rm", "-q", "broken");
    git(repo, "commit", "-q", "-m", "mended again");
  }
});

test("a conflict goes to the foreman with the files, and a foreman that does nothing leaves the order blocked", withPi, async () => {
  await passed("torn");
  commitOnMain("torn-a", "main\n");
  await merge("torn");
  await until(() => order("torn").state === "blocked" && idle("torn"), "torn to be blocked");

  assert.deepEqual(mergeFailures("torn"), [{ cause: "conflict", files: ["torn-a"] }]);
  assert.equal(order("torn").reason, "foreman took no action: That is all.", mergeLog("torn"));
  assert.match(model.prompts.torn!.at(-1)!, /the merge failed: the branch conflicts with the target in torn-a\. Nothing was merged/);
  assert.equal(rosterOrder("torn").mergeFailure, null);
});
