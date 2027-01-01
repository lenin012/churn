// `churn merge` and the foreman's merge tool, with stub workers in real hc terminals and the stand-in foreman against a fake model.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { protectedChanges } from "../../src/merge.ts";
import { agentRunning, finished, git, hc, repo, root, until } from "../env.ts";
import { type Call } from "../fake.ts";
import {
  accepted, allWaiting, brief, commitOnMain, doing, ended, firstTask, handIn, hasBranch, head, heldAuto, hold, idle,
  merge, mergeFailures, mergeLog, model, options, order, passed, proofs, refused, rosterOrder, script, sql,
  task, toolNames, unchecked, underAuto, withFull, worktree,
} from "../merge-env.ts";
import { merging } from "../wait-state.ts";

test("with policy auto an order goes from churn order to merged with no other command", options, async () => {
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
  writeFileSync(hold, "");
  try {
    accepted("first");
    accepted("second");
    await allWaiting(["first", "second"]);
    rmSync(hold, { force: true });
    await until(() => !merging("t/first") && !merging("t/second"), "both merges");
  } finally {
    rmSync(hold, { force: true });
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

test("the foreman's merge of a protected path blocks the order, and the owner's lands it", options, async () => {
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

test("a check that fails the merge goes to the foreman, whose worker is told the log", options, async () => {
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
    assert.match(told, /The merge failed the check `fixed` on the commit `[0-9a-f]{40}` rebased onto main \(full log: `[^`]+fixed\.log`\)\. From its log:\n[\s\S]*?\n~~~~\nBROKEN-FILE\nchurn: a check gets only a short environment\..*\n~~~~/);
    // A wrapper that is killed before it has set itself up records no end.
    await until(agentRunning(attempt().run_dir), "the agent");
    await hc.kill(attempt().terminal);
    await finished(attempt().terminal);
    await until(() => order("told").state === "blocked" && idle("told"), "told to settle");
  } finally {
    git(repo, "rm", "-q", "broken");
    git(repo, "commit", "-q", "-m", "mended again");
  }
});

test("a conflict goes to the foreman with the files, and a foreman that does nothing leaves the order blocked", options, async () => {
  await passed("torn");
  commitOnMain("torn-a", "main\n");
  await merge("torn");
  await until(() => order("torn").state === "blocked" && idle("torn"), "torn to be blocked");

  assert.deepEqual(mergeFailures("torn"), [{ cause: "conflict", files: ["torn-a"] }]);
  assert.equal(order("torn").reason, "foreman took no action: That is all.", mergeLog("torn"));
  assert.match(model.prompts.torn!.at(-1)!, /the merge failed: the branch conflicts with the target in torn-a\. Nothing was merged/);
  assert.equal(rosterOrder("torn").mergeFailure, null);
});

test("with policy auto a conflict goes back to a worker, and the order ends merged", options, async () => {
  commitOnMain("shared", "base\n");
  const factory = join(repo, ".factory/factory.yaml");
  const manual = readFileSync(factory, "utf8");
  writeFileSync(factory, manual.replace("    target: main\n", "    target: main\n    policy: auto\n"));
  const work = (n: number, text: string, subject: string): Call[] => [
    ["add_task", { role: "implementer", brief: `Do it.\n\nstub:\nwrite shared ${text}\nsay Did it.\\nCOMMIT: ${subject}\\nOUTCOME: done` }],
    ["start_attempt", { task: n }],
  ];
  let moved = "";
  // The roster once the fix attempt has ended, so after a later event than the failure.
  let fixed: any;
  try {
    model.scripts.knot = (prompt): Call[] => {
      if (prompt.includes("a new work order")) return work(1, "branch", "test: change shared");
      if (prompt.includes("Event: the merge failed")) return work(2, "both", "keep both changes");
      // The first worker has ended: the target changes the same line before the merge.
      if (!moved) {
        commitOnMain("shared", "main\n");
        moved = head("main");
      } else {
        fixed = rosterOrder("knot");
      }
      return [["merge", {}]];
    };
    handIn("knot");
    await until(() => mergeFailures("knot").length > 0, "the conflict");
    await until(() => order("knot").state !== "open" && idle("knot"), "knot to merge");
  } finally {
    writeFileSync(factory, manual);
  }

  assert.equal(order("knot").state, "merged", mergeLog("knot"));
  assert.deepEqual([fixed.state, fixed.mergeFailure.cause], ["open", "conflict"]);
  assert.equal(new Date(fixed.mergeFailure.at).toISOString(), fixed.mergeFailure.at);
  assert.equal(rosterOrder("knot").mergeFailure, null);
  assert.deepEqual(mergeFailures("knot"), [{ cause: "conflict", files: ["shared"] }]);
  const [{ run_dir }] = sql("SELECT run_dir FROM attempts WHERE attempt_id = 'knot/implementer/2'");
  assert.match(readFileSync(join(run_dir, "brief.md"), "utf8"), /## Resolve the conflict first[\s\S]*\n- shared\n/);
  assert.equal(order("knot").merged_commit, head("main"));
  assert.equal(head("main^"), moved);
  assert.match(git(repo, "log", "-1", "--format=%b", "main"), /^- test: change shared$/m);
  assert.equal(git(repo, "show", "main:shared"), "both");
});

// `extra` is a check that no stage names.
const withExtra = (factory: string) =>
  factory.replace(/ {4}fixed: .*\n/, '$&    extra: { run: "test ! -e rotten || { echo ROTTEN-FILE; exit 1; }", required: false }\n');
const withoutChecks = (factory: string) =>
  factory.replace(/ {2}checks:\n {4}fixed: .*\n/, "").replace("      x-churn: { checks: [fixed] }\n", "");

test("an order whose tasks name no check is proved by every declared check", options, async () => {
  await underAuto(withExtra, async () => {
    unchecked("every", brief("every-a"));
    await ended("every");

    assert.equal(order("every").state, "merged", mergeLog("every"));
    assert.equal(order("every").merged_commit, head("main"));
    // The rows come back by name. The log shows the declared order.
    assert.deepEqual(proofs("every", head("main")), [{ name: "extra", passed: 1 }, { name: "fixed", passed: 1 }]);
    assert.match(mergeLog("every"), / running fixed on [\s\S]* running extra on /);
  });
});

test("a check that failed for an order is required of it from then on", options, async () => {
  let rotten = "";
  try {
    await underAuto(withExtra, async () => {
      unchecked("rot", brief("rot-a"), (prompt) => {
        if (prompt.includes("Event: the merge failed")) {
          return mergeFailures("rot").length > 1
            ? []
            : [["add_task", { role: "implementer", brief: brief("rot-b") }], ["start_attempt", { task: 2 }]];
        }
        if (!rotten) {
          commitOnMain("rotten", "x\n");
          rotten = head("main");
        }
        return [["merge", {}]];
      });
      await ended("rot");

      assert.equal(order("rot").state, "blocked", mergeLog("rot"));
      assert.equal(head("main"), rotten);
      const failed = mergeFailures("rot").map((f) => [f.cause, f.checks.map((c: { name: string }) => c.name)]);
      assert.deepEqual(failed, [["check", ["extra"]], ["check", ["extra"]]], mergeLog("rot"));
    });
  } finally {
    if (rotten) {
      git(repo, "rm", "-q", "rotten");
      git(repo, "commit", "-q", "-m", "mended after rot");
    }
  }
});

test("without a declared check, an unchecked order is left for the owner to merge", options, async () => {
  await underAuto(withoutChecks, async () => {
    const main = head("main");
    unchecked("bare", brief("bare-a"));
    await ended("bare");

    assert.equal(order("bare").state, "blocked", mergeLog("bare"));
    assert.match(order("bare").reason, /no check proved it/);
    assert.equal(head("main"), main);

    await merge("bare");
    assert.equal(order("bare").state, "merged", mergeLog("bare"));
    assert.equal(order("bare").merged_commit, head("main"));
  });
});

test("an order with nothing to land is merged without a check", options, async () => {
  for (const [slug, change] of [["void", withExtra], ["void-bare", withoutChecks], ["void-full", withFull]] as const) {
    await underAuto(change, async () => {
      let main = "";
      unchecked(slug, "Look.\n\nstub:\nsay Did it.\\nOUTCOME: done", () => {
        // The branch is then behind the target.
        commitOnMain(`before-${slug}`, "x\n");
        main = head("main");
        return [["merge", {}]];
      });
      await ended(slug);

      assert.equal(order(slug).state, "merged", mergeLog(slug));
      assert.equal(head("main"), main);
      assert.ok(!existsSync(worktree(slug)) && !hasBranch(slug), mergeLog(slug));
      assert.doesNotMatch(mergeLog(slug), / running \S+ on /);
    });
  }
});

function underWayForForeman(slug: string) {
  const shown = rosterOrder(slug);
  assert.deepEqual([shown.merge.by, shown.mergeable], ["foreman", false]);
  refused(slug, /a merge is already under way/);
  return shown.merge;
}

test("the roster shows a foreman's merge as waiting, then checking, until it ends", options, async () => {
  await heldAuto(async (release) => {
    script("shown");
    await doing("shown", "waiting");
    const waiting = underWayForForeman("shown");
    assert.equal(waiting.doing, "waiting");
    assert.ok(Date.parse(waiting.askedAt));
    // The rebased commit needs a check run of its own.
    commitOnMain("before-shown", "x\n");
    writeFileSync(hold, "");
    release();
    await doing("shown", "checking");
    assert.deepEqual(underWayForForeman("shown"), { askedAt: waiting.askedAt, doing: "checking", by: "foreman" });
    rmSync(hold);
    await until(() => order("shown").state === "merged" && idle("shown"), "shown to merge");
    const shown = rosterOrder("shown");
    assert.equal(shown.merge, null);
    assert.equal(shown.unreadReply, false);
  });
});

test("a foreman's merge that failed is no longer on the roster", options, async () => {
  await heldAuto(async (release) => {
    model.scripts.sunk = (prompt): Call[] => {
      if (prompt.includes("a new work order")) return firstTask("sunk-a");
      return prompt.includes("Event: the merge failed") ? [] : [["merge", {}]];
    };
    handIn("sunk");
    await doing("sunk", "waiting");
    commitOnMain("broken", "x\n");
    try {
      release();
      await until(() => order("sunk").state === "blocked" && idle("sunk"), "sunk to be blocked");
      assert.equal(mergeFailures("sunk").length, 1, mergeLog("sunk"));
      assert.equal(rosterOrder("sunk").merge, null);
    } finally {
      git(repo, "rm", "-q", "broken");
      git(repo, "commit", "-q", "-m", "mended after sunk");
    }
  });
});
