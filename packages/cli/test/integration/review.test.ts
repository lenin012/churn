import { finished, git, HOME, json, makeRepo, repo, root, churn, CHURN_STATE_DIR, start, started, TEST_LIMIT_MS, until, worker } from "../env.ts";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { directorySource, loadDefinition } from "@churn/definition";
import { statePaths } from "@churn/journal";
import { addMerge, createRequest, latestReview, openDb, setOneOrderFeature } from "../../src/db.ts";
import { mergeRun } from "../../src/merge.ts";
import { changeId, reviewRole, verdicts, verifyRole } from "../../src/review.ts";
import { referencesOf, sectionOf } from "../brief-layout.ts";
import { type Call, fakeModel } from "../fake.ts";
import { foremanWorker } from "../foreman-factory.ts";
import { waking } from "../wait-state.ts";

makeRepo({
  ".factory/factory.yaml": `schemaVersion: "0.2.0"
name: test
description: A factory for tests.
codeForges: [github]
repositories:
  - owner: example
    name: test
workerDefaults:
  harness:
    type: stub
    model: none
x-churn:
  id: t
  account: personal
  merge:
    target: dev
    policy: auto
  checks:
    typecheck: { run: "test -e fixed" }
blueprint:
  worker: foreman
  start:
    to: plan
  stages:
    plan:
      worker: planner
      prompt: Plan.
      to: work
    work:
      worker: implementer
      prompt: Do the work.
      x-churn: { checks: [typecheck] }
      to: review
    review:
      worker: reviewer
      prompt: Review.
      to:
        - stage: work
          when: Changes.
          x-churn: { outcomes: [changes_requested] }
        - stage: end
          when: Approved.
          x-churn: { outcomes: [approve] }
`,
  ".factory/workers/foreman/worker.md": foremanWorker,
  ".factory/workers/planner/worker.md": worker("spec"),
  ".factory/workers/implementer/worker.md": worker("implement"),
  ".factory/workers/reviewer/worker.md": worker("review"),
});
// The target differs from main, so that a diff against main would show this file.
git(repo, "switch", "-q", "-c", "dev");
writeFileSync(join(repo, "only-on-dev"), "dev\n");
git(repo, "add", ".");
git(repo, "commit", "-q", "-m", "dev");
git(repo, "switch", "-q", "main");
// v0.1 takes only the default branch as the target.
git(repo, "config", "worktrunk.default-branch", "dev");

const database = () => openDb(statePaths(process.env, "t").db);
const rows = (sql: string) => {
  const db = database();
  try {
    return db.prepare(sql).all().map((row) => ({ ...row }));
  } finally {
    db.close();
  }
};
const review = () => {
  const db = database();
  try {
    return latestReview(db, "t/change");
  } finally {
    db.close();
  }
};
const ledger = () => [
  rows("SELECT * FROM proofs ORDER BY rowid"),
  rows("SELECT * FROM check_passes ORDER BY rowid"),
];

async function run(role: string, script: string, order = "change") {
  const { terminal, runDir } = started(role, order, `stub ${role}:\n${script}`);
  await finished(terminal);
  return runDir;
}
const taskOf = (runDir: string) => {
  const { id } = json(runDir, "attempt.json");
  return rows(`SELECT tasks.state, head_commit, outcome, result FROM attempts JOIN tasks USING (task_id) WHERE attempt_id = '${id}'`)[0]!;
};

test("a review reads the goal, the plan, and the whole diff, and records its verdict", { timeout: TEST_LIMIT_MS }, async () => {
  await run("planner", "say 1. Add two files.\\nOUTCOME: done");
  await run("implementer", "write fixed yes\nwrite one.txt ``` first hunk\nsay COMMIT: feat: add first hunk\\nOUTCOME: done");
  const last = await run("implementer", "write two.txt second hunk\nsay COMMIT: feat: add second hunk\\nOUTCOME: done");
  const worktree: string = json(last, "attempt.json").worktree;
  const head = git(worktree, "rev-parse", "HEAD");
  assert.equal(git(worktree, "rev-list", "--count", "dev..HEAD"), "2");
  const before = ledger();

  const approved = await run("reviewer", "say Fine.\\nOUTCOME: approve");
  const brief = readFileSync(join(approved, "brief.md"), "utf8");
  assert.match(brief, /\n## Goal\n\n# Work on change\n/);
  assert.match(brief, /\n## Plan\n\nThe whole plan is in the file `[^`]+`\. [\s\S]+\n- Step 1, lines 1-1 of that file: Add two files\.\n/);
  assert.equal(referencesOf(brief)[0]!.content.toString(), "1. Add two files.\n");
  assert.match(brief, /\n````diff\ndiff --git /);
  for (const added of ["+yes", "+``` first hunk", "+second hunk"]) assert.ok(brief.includes(`\n${added}\n`), added);
  assert.doesNotMatch(brief, /only-on-dev|COMMIT/);
  assert.match(brief, /`OUTCOME: approve`, `OUTCOME: changes_requested`, `OUTCOME: needs_input`, `OUTCOME: failed`\./);
  assert.doesNotMatch(brief, /## The previous review|## The fix diff/);

  const record = json(approved, "attempt.json");
  assert.deepEqual(record.checks, []);
  assert.deepEqual(Object.keys(record.review.outcomes), ["approve", "changes_requested", "needs_input", "failed"]);
  assert.equal(record.review.change, changeId(worktree, "dev"));
  assert.deepEqual(taskOf(approved), { state: "passed", head_commit: null, outcome: "approve", result: "reported" });
  assert.deepEqual(review(), { attemptId: record.id, outcome: "approve", change: record.review.change });

  const changes = await run("reviewer", "say two.txt:1 is wrong.\\nOUTCOME: changes_requested");
  assert.equal(taskOf(changes).state, "passed");
  assert.equal(review()!.outcome, "changes_requested");

  // Neither of these completes a review, so the verdict before them stays.
  const done = await run("reviewer", "say OUTCOME: done");
  assert.deepEqual(taskOf(done), { state: "failed", head_commit: null, outcome: null, result: "no_report" });
  assert.equal(review()!.attemptId, json(changes, "attempt.json").id);
  const repeated = readFileSync(join(done, "brief.md"), "utf8");
  assert.ok(repeated.includes("## The previous review"), repeated);
  assert.ok(repeated.includes(`Nothing changed between \`${head}\` and \`${head}\`.`), repeated);

  assert.equal(git(worktree, "rev-parse", "HEAD"), head);
  assert.deepEqual(ledger(), before);

  // A commit that is no longer in the repository gives no baseline.
  const gone = "1".repeat(40);
  const db = database();
  try {
    db.prepare("UPDATE attempts SET base_commit = ? WHERE attempt_id = ?").run(gone, json(changes, "attempt.json").id);
  } finally {
    db.close();
  }
  const wrote = await run("reviewer", "write sneaky x\nsay OUTCOME: approve");
  const lost = readFileSync(join(wrote, "brief.md"), "utf8");
  assert.ok(lost.includes(`It read the commit \`${gone}\`.`), lost);
  assert.match(lost, /The fix diff is unavailable/);
  assert.match(lost, /\n````diff\ndiff --git /);
  assert.equal(taskOf(wrote).state, "failed");
  assert.equal(review()!.attemptId, json(changes, "attempt.json").id);
  assert.equal(git(worktree, "rev-parse", "HEAD"), head);
  assert.deepEqual(ledger(), before);

  const refused = start("reviewer", "change", "stub reviewer:\nsay OUTCOME: approve");
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /its worktree has uncommitted changes/);
});

const implement = (slug: string, file: string) =>
  run("implementer", `write fixed yes\nwrite ${file} mine\nsay COMMIT: feat: write ${file}\\nOUTCOME: done`, slug);
const approve = (slug: string) => run("reviewer", "say OUTCOME: approve", slug);
const stateOf = (slug: string) => rows(`SELECT state, reason FROM orders WHERE slug = '${slug}'`)[0]!;
const worktreeOf = (slug: string) => `${repo}.churn-${slug}`;
const mergeLog = (slug: string) => readFileSync(join(statePaths(process.env, "t").order(slug), "merge.log"), "utf8");

function commitOnDev(file: string, text: string) {
  git(repo, "switch", "-q", "dev");
  writeFileSync(join(repo, file), text);
  git(repo, "add", file);
  git(repo, "commit", "-q", "-m", `dev: ${file}`);
  git(repo, "switch", "-q", "main");
}

async function merge(slug: string) {
  const result = churn(["merge", `t/${slug}`]);
  assert.equal(result.status, 0, result.stderr);
  await until(() => !rows("SELECT * FROM merges").length, `the merge of ${slug}`);
}

/** The owner's merge and the foreman's both refuse to start. */
function refusedBoth(slug: string, reason: string) {
  const result = churn(["merge", `t/${slug}`]);
  assert.equal(result.status, 1, result.stdout);
  assert.ok(result.stderr.includes(reason), result.stderr);
  const db = database();
  try {
    const start = () => assert.fail("a merge process started");
    assert.equal(addMerge(db, `t/${slug}`, "foreman", start, { review: true }), reason);
  } finally {
    db.close();
  }
}

test("only the approved change lands, through a clean rebase of it", { timeout: TEST_LIMIT_MS }, async () => {
  await implement("gate", "gate-a");
  const target = git(repo, "rev-parse", "dev");
  refusedBoth("gate", "the change has no review");
  await run("reviewer", "say No.\\nOUTCOME: changes_requested", "gate");
  refusedBoth("gate", "the latest review asked for changes");
  const first = await approve("gate");
  assert.match(readFileSync(join(first, "brief.md"), "utf8"), /\n## The previous review\n/);
  await implement("gate", "gate-b");
  refusedBoth("gate", "a task ran after the latest review");
  const second = await approve("gate");
  assert.doesNotMatch(readFileSync(join(second, "brief.md"), "utf8"), /## The previous review|## The fix diff/);

  // A commit by hand runs no task, so only the merge itself can see it.
  const worktree = worktreeOf("gate");
  writeFileSync(join(worktree, "gate-a"), "changed by hand\n");
  git(worktree, "commit", "-q", "-a", "-m", "by hand");
  const proofs = ledger();
  await merge("gate");
  assert.deepEqual(stateOf("gate"), { state: "blocked", reason: "merge: the change needs a new review" }, mergeLog("gate"));
  assert.equal(git(repo, "rev-parse", "dev"), target);
  assert.doesNotMatch(mergeLog("gate"), /running typecheck/);
  assert.deepEqual(ledger(), proofs);

  await approve("gate");
  commitOnDev("moved", "x\n");
  await merge("gate");
  assert.equal(stateOf("gate").state, "merged", mergeLog("gate"));
  assert.equal(git(repo, "show", "dev:gate-a"), "changed by hand");
});

test("a resolved conflict needs a new approval, for the foreman's merge too", { timeout: TEST_LIMIT_MS }, async () => {
  await implement("clash", "clash-file");
  await approve("clash");
  commitOnDev("clash-file", "theirs\n");
  const worktree = worktreeOf("clash");
  assert.throws(() => git(worktree, "rebase", "-q", "dev"));
  writeFileSync(join(worktree, "clash-file"), "both\n");
  git(worktree, "add", "clash-file");
  git(worktree, "-c", "core.editor=true", "rebase", "--continue");
  const target = git(repo, "rev-parse", "dev");

  const db = database();
  try {
    assert.equal(addMerge(db, "t/clash", "foreman", () => process.pid, { review: true }), undefined);
  } finally {
    db.close();
  }
  await mergeRun("t/clash", "foreman");
  // The refused merge sets it, which would fail this file.
  process.exitCode = 0;
  assert.deepEqual(stateOf("clash"), { state: "blocked", reason: "merge: the change needs a new review" });
  assert.equal(git(repo, "rev-parse", "dev"), target);

  await approve("clash");
  await merge("clash");
  assert.equal(stateOf("clash").state, "merged", mergeLog("clash"));
  assert.equal(git(repo, "show", "dev:clash-file"), "both");
});

const model = await fakeModel(CHURN_STATE_DIR, HOME);

test("the findings reach the fix and its retry word for word", { timeout: TEST_LIMIT_MS }, async () => {
  const findings = 'fix-file:1 says `mine`, not "theirs".\n  - and $HOME is * unquoted';
  const add = (role: string, brief: string): Call => ["add_task", { role, brief }];
  const startTask = (task: number): Call => ["start_attempt", { task }];
  const twice = (role: string, brief: string): Call[] => [add(role, brief), add(role, brief)];
  const reviewBrief = `Review.\n\nstub reviewer/1:\nsay ${findings.replaceAll("\n", "\\n")}\\nOUTCOME: changes_requested\n`
    + "stub reviewer/2:\nsay OUTCOME: approve";
  const fixBrief = "Fix.\n\nstub implementer/2:\nsay OUTCOME: failed\nstub implementer/3:\nwrite more yes\nsay COMMIT: fix: address findings\\nOUTCOME: done";
  model.scripts.fixes = (prompt) => {
    const ended = /\nEvent: attempt fixes\/(\S+)/.exec(prompt)?.[1];
    if (!ended) return [add("implementer", "Do.\n\nstub:\nwrite fixed yes\nsay COMMIT: feat: add fixed file\\nOUTCOME: done"), startTask(1)];
    if (ended === "implementer/1") return [...twice("reviewer", reviewBrief), startTask(2)];
    if (ended === "reviewer/1") return [...twice("implementer", fixBrief), startTask(3)];
    if (ended === "implementer/2") return [startTask(3)];
    if (ended === "implementer/3") return [add("reviewer", reviewBrief), startTask(4)];
    return [add("reviewer", reviewBrief)];
  };

  const goal = join(root, "fixes.goal");
  writeFileSync(goal, "Write the files.\n");
  const made = churn(["order", "--title", "fixes", "--goal-file", goal, "--direct"]);
  assert.equal(made.status, 0, made.stderr);
  const unsettled = () => rows("SELECT 1 FROM events WHERE order_id = 't/fixes' AND settled_at IS NULL").length;
  await until(() => stateOf("fixes").state === "blocked" || (model.prompts.fixes?.length === 6 && !unsettled()), "fixes");
  assert.equal(stateOf("fixes").state, "open", String(stateOf("fixes").reason));

  assert.deepEqual(rows("SELECT role FROM tasks WHERE order_id = 't/fixes' ORDER BY n").map((t) => t.role),
    ["implementer", "reviewer", "implementer", "reviewer"]);
  const briefs = Object.fromEntries(
    rows("SELECT attempt_id, run_dir FROM attempts WHERE order_id = 't/fixes'")
      .map((a) => [String(a.attempt_id).slice("fixes/".length), readFileSync(join(String(a.run_dir), "brief.md"), "utf8")]),
  );
  const appended = `The review asked for changes. Its findings:\n\n${findings}\n`;
  for (const fix of ["implementer/2", "implementer/3"]) assert.ok(briefs[fix]!.includes(appended), briefs[fix]);
  for (const other of ["implementer/1", "reviewer/1", "reviewer/2"]) {
    assert.doesNotMatch(briefs[other]!, /The review asked for changes/);
  }
  assert.ok(linked(briefs["reviewer/2"]!).includes(findings), briefs["reviewer/2"]);

  const prompts = model.prompts.fixes!;
  assert.match(prompts[0]!, /^Review: none yet$/m);
  assert.match(prompts[2]!, /^Review: the latest one asked for changes \(rejections since the owner's last input: 1; the order blocks at 3\)$/m);
  assert.match(prompts[2]!, /ended\. The review asked for changes \(rejections since the owner's last input: 1; the order blocks at 3\)\./);
  assert.match(prompts[3]!, /^Review: the latest one asked for changes \(rejections since the owner's last input: 1; the order blocks at 3\); tasks were added after it$/m);
  assert.match(prompts[5]!, /^Review: the latest one approved$/m);
  assert.match(prompts[5]!, /ended\. The review approved the change\./);
});

const loopOptions = { timeout: TEST_LIMIT_MS };
/** What the files that a brief links hold. */
const linked = (brief: string) => referencesOf(brief).map(({ content }) => content.toString()).join("\n");
const joined = (lines: string[]) => lines.join("\n");
const add = (role: string, brief: string): Call => ["add_task", { role, brief }];
/** Adds a task and starts it. Its number follows those that the prompt shows. */
const delegate = (prompt: string, role: string, brief: string): Call[] =>
  [add(role, brief), ["start_attempt", { task: (prompt.match(/^Task \d+:/gm)?.length ?? 0) + 1 }]];
/** Each implementer attempt writes its own file. */
const writer = (slug: string) =>
  joined(["Do.", "",...[1, 2, 3, 4, 5].flatMap((n) =>
    [`stub implementer/${n}:`, "write fixed yes", `write ${slug}-${n} yes`, `say COMMIT: feat: write ${slug}-${n}\\nOUTCOME: done`])]);
/** The reviewer gives these verdicts in turn. */
const reader = (...verdicts: string[]) =>
  joined(["Review.", "",...verdicts.flatMap((verdict, i) =>
    [`stub reviewer/${i + 1}:`, `say Finding ${i + 1}.\\nOUTCOME: ${verdict}`])]);
const endedIn = (prompt: string) => /\nEvent: attempt [\w-]+\/(\w+)\/\d+/.exec(prompt)?.[1];

function handIn(slug: string) {
  const goal = join(root, `${slug}.goal`);
  writeFileSync(goal, "Write the files.\n");
  const made = churn(["order", "--title", slug, "--goal-file", goal, "--direct"]);
  assert.equal(made.status, 0, made.stderr);
}

const settled = (slug: string) =>
  until(() => {
    // One statement, because an attempt that ends between two would show neither its running task nor its event.
    const still = () =>
      !rows(`SELECT 1 FROM events WHERE order_id = 't/${slug}' AND settled_at IS NULL
        UNION ALL SELECT 1 FROM tasks WHERE order_id = 't/${slug}' AND state = 'running'`).length;
    const done = ["blocked", "merged"].includes(String(stateOf(slug).state)) || still();
    return done && !waking(`t/${slug}`) && !rows("SELECT 1 FROM merges").length;
  }, `${slug} to settle`);
const rolesOf = (slug: string) =>
  rows(`SELECT role FROM tasks WHERE order_id = 't/${slug}' ORDER BY n`).map((t) => t.role);
const briefOf = (attemptId: string) =>
  readFileSync(join(String(rows(`SELECT run_dir FROM attempts WHERE attempt_id = '${attemptId}'`)[0]!.run_dir), "brief.md"), "utf8");
const loopRoles = ["implementer", "reviewer", "implementer", "reviewer"];

test("a rejected change is fixed, read again, approved, and merged by the foreman", loopOptions, async () => {
  model.scripts.loop = (prompt) => {
    if (endedIn(prompt) === "implementer") return delegate(prompt, "reviewer", reader("changes_requested", "approve"));
    if (prompt.includes("The review approved the change.")) return [["merge", {}]];
    return delegate(prompt, "implementer", writer("loop"));
  };
  handIn("loop");
  await settled("loop");

  assert.equal(stateOf("loop").state, "merged", String(stateOf("loop").reason));
  assert.deepEqual(rolesOf("loop"), loopRoles);
  assert.doesNotMatch(briefOf("loop/reviewer/1"), /loop-2/);
  assert.match(briefOf("loop/reviewer/2"), /\n\+\+\+ b\/loop-2\n/);
  assert.equal(git(repo, "show", "dev:loop-2"), "yes");

  assert.doesNotMatch(briefOf("loop/reviewer/1"), /## The previous review|## The fix diff/);
  const firstRun = String(rows("SELECT run_dir FROM attempts WHERE attempt_id = 'loop/reviewer/1'")[0]!.run_dir);
  const repeated = briefOf("loop/reviewer/2");
  assert.ok(linked(repeated).includes("Finding 1."), repeated);
  assert.ok(repeated.includes(`It read the commit \`${json(firstRun, "attempt.json").base}\`.`), repeated);
  const listed = sectionOf(repeated, "Changed files");
  const fix = sectionOf(repeated, "The fix diff");
  // The whole change is listed, not pasted.
  for (const file of ["loop-1", "loop-2"]) assert.ok(`${listed}\n`.includes(`\n- \`${file}\`: +1 -0\n`), listed);
  assert.doesNotMatch(repeated.replace(fix, ""), /diff --git/);
  assert.ok(fix.includes("b/loop-2"), fix);
  assert.ok(!fix.includes("b/loop-1"), fix);
});

test("the one review of a one-order feature gets nothing of an earlier one", loopOptions, async () => {
  await implement("single", "single-file");
  const db = database();
  try {
    const requestId = createRequest(db, { repo, text: "Add a feature." });
    setOneOrderFeature(db, "t/single", requestId,{ reviewer: "reviewer", verifier: "tester-fixer" });
  } finally {
    db.close();
  }
  await run("reviewer", "say No.\\nOUTCOME: changes_requested", "single");
  const second = await run("reviewer", "say OUTCOME: approve", "single");
  const brief = readFileSync(join(second, "brief.md"), "utf8");
  assert.match(brief, /`OUTCOME: too_large`/);
  assert.doesNotMatch(brief, /## The previous review|## The fix diff/);
});

test("the third rejection blocks without asking the model, and churn say counts anew", loopOptions, async () => {
  const verdicts = reader("changes_requested", "changes_requested", "changes_requested", "changes_requested", "approve");
  model.scripts.rejected = (prompt) => {
    if (endedIn(prompt) === "implementer") return delegate(prompt, "reviewer", verdicts);
    if (prompt.includes("The review approved the change.")) return [];
    return delegate(prompt, "implementer", writer("rejected"));
  };
  handIn("rejected");
  await settled("rejected");

  assert.deepEqual(stateOf("rejected"), {
    state: "blocked",
    reason: "the review asked for changes 3 times. Its latest findings:\n\nFinding 3.\n\n" +
      "required [other] stub:1-1 F1: As the summary says.",
  });
  assert.deepEqual(rolesOf("rejected"), [...loopRoles, "implementer", "reviewer"]);
  assert.equal(model.prompts.rejected!.length, 6);
  const third = "ended:rejected/reviewer/3";
  assert.ok(rows(`SELECT settled_at FROM events WHERE event_id = '${third}'`)[0]!.settled_at);
  assert.deepEqual(rows(`SELECT 1 FROM decisions WHERE event_id = '${third}'`), []);

  const text = join(root, "rejected.say");
  writeFileSync(text, "Try once more.\n");
  const said = churn(["say", "t/rejected", "--text-file", text]);
  assert.equal(said.status, 0, said.stderr);
  await settled("rejected");

  assert.equal(stateOf("rejected").state, "open", String(stateOf("rejected").reason));
  assert.equal(rolesOf("rejected").length, 10);
  assert.ok(model.prompts.rejected!.some((p) => /ended\. The review asked for changes \(rejections since the owner's last input: 1; the order blocks at 3\)\./.test(p) && p.includes("Finding 4.")));
});

test("an interrupted run that is asked again adds neither a second review nor a second fix", loopOptions, async () => {
  const interrupted = new Set<string>();
  const once = (step: string, calls: Call[]): Call[] => {
    if (interrupted.has(step)) return calls;
    interrupted.add(step);
    model.failAfterTools.add("replay");
    return calls.slice(0, 1);
  };
  model.scripts.replay = (prompt) => {
    if (prompt.includes("the owner says") || prompt.includes("The review approved the change.")) return [];
    const role = endedIn(prompt);
    if (!role) return delegate(prompt, "implementer", writer("replay"));
    // The task that the interrupted run added is shown when it is asked again, so the numbers are given.
    if (role === "reviewer") return once("fix", [add("implementer", writer("replay")), ["start_attempt", { task: 3 }]]);
    if (prompt.includes("attempt replay/implementer/2")) return delegate(prompt, "reviewer", reader("changes_requested", "approve"));
    return once("review", [add("reviewer", reader("changes_requested", "approve")), ["start_attempt", { task: 2 }]]);
  };
  const again = async () => {
    await settled("replay");
    assert.equal(stateOf("replay").state, "blocked");
    assert.match(String(stateOf("replay").reason), /^foreman failed: /);
    const text = join(root, "replay.say");
    writeFileSync(text, "Go on.\n");
    const said = churn(["say", "t/replay", "--text-file", text]);
    assert.equal(said.status, 0, said.stderr);
  };
  handIn("replay");
  await again();
  await again();
  await settled("replay");

  const wakeLog = () => readFileSync(join(statePaths(process.env, "t").order("replay"), "wake.log"), "utf8");
  assert.equal(stateOf("replay").state, "open", `${stateOf("replay").reason}\n${wakeLog()}`);
  assert.deepEqual(rolesOf("replay"), loopRoles);
  const results = rows("SELECT result FROM decisions JOIN events USING (event_id) WHERE order_id = 't/replay'");
  for (const task of ["task 2 for the reviewer", "task 3 for the implementer"]) {
    assert.ok(results.some((d) => d.result === `${task} was already added for this; none was added`), task);
  }
});

test("a merge of a stale approval asks for a new review, and then lands", loopOptions, async () => {
  let changed = false;
  model.scripts.stale = (prompt) => {
    if (endedIn(prompt) === "implementer" || prompt.includes("the change needs a new review")) {
      return delegate(prompt, "reviewer", reader("approve", "approve"));
    }
    if (!prompt.includes("The review approved the change.")) return delegate(prompt, "implementer", writer("stale"));
    if (!changed) {
      changed = true;
      writeFileSync(join(worktreeOf("stale"), "stale-1"), "changed by hand\n");
      git(worktreeOf("stale"), "commit", "-q", "-a", "-m", "by hand");
    }
    return [["merge", {}]];
  };
  handIn("stale");
  await until(() => stateOf("stale").state !== "open" && !rows("SELECT 1 FROM merges").length, "stale to merge");
  await settled("stale");

  assert.equal(stateOf("stale").state, "merged", mergeLog("stale"));
  assert.match(mergeLog("stale"), /the change needs a new review/);
  assert.deepEqual(rolesOf("stale"), ["implementer", "reviewer", "reviewer"]);
  assert.equal(git(repo, "show", "dev:stale-1"), "changed by hand");
});

test("an order whose foreman skips the review is blocked", loopOptions, async () => {
  model.scripts.skip = (prompt) => (endedIn(prompt) ? [] : delegate(prompt, "implementer", writer("skip")));
  handIn("skip");
  await settled("skip");

  assert.deepEqual(stateOf("skip"), { state: "blocked", reason: "foreman took no action: That is all." });
  assert.deepEqual(rows("SELECT state FROM tasks WHERE order_id = 't/skip'"), [{ state: "passed" }]);
});

test("this repository's factory turns the review and the verifier on", async () => {
  const source = directorySource(fileURLToPath(new URL("../../../..", import.meta.url)));
  // Asking wt for the default branch would write to this repository's git config.
  const loaded = await loadDefinition({ ...source, defaultBranch: undefined });
  assert.ok(loaded.ok, JSON.stringify(loaded.problems));
  const { definition } = loaded;

  assert.equal(reviewRole(definition), "reviewer");
  const stage = definition.stages.review!;
  assert.deepEqual(stage.to.flatMap((edge) => edge.outcomes).sort(), [...verdicts].sort());
  assert.deepEqual(stage.checks, []);
  assert.equal(definition.roles.reviewer!.permissions.access, "read");
  assert.doesNotMatch(definition.roles[definition.foreman]!.instructions, /never add a reviewer|no reviewer task/i);

  assert.equal(verifyRole(definition), "tester-fixer");
  const finish = definition.stages.finish!;
  assert.deepEqual(finish.checks, ["typecheck", "unit", "rules", "integration"]);
  assert.deepEqual(finish.to, [{ to: "merge", outcomes: ["done"] }]);
  assert.ok(Object.values(definition.stages).every((s) => s.to.every((edge) => edge.to !== "finish")));
  const { harness, limits, permissions } = definition.roles["tester-fixer"]!;
  assert.equal(harness.model, "opus");
  assert.deepEqual(limits, { minutes: 120, diffLines: 400 });
  assert.deepEqual([permissions.access, permissions.unlisted], ["write", "deny"]);
});

/** A `raw` reviewer script line: `words`, then these findings if any, then the verdict. */
function raw(words: string, outcome: string, findings?: object[]) {
  const block = findings ? `\\n\`\`\`json\\n${JSON.stringify({ findings })}\\n\`\`\`` : "";
  return `raw ${words}${block}\\nOUTCOME: ${outcome}`;
}
const record = (more: object = {}) => ({
  id: "F1", file: "typed-file", startLine: 1, endLine: 1, kind: "other", required: true, text: "It is wrong.",
  state: "open", ...more,
});
const attemptOf = (runDir: string) =>
  rows(`SELECT result, outcome, summary, findings FROM attempts WHERE attempt_id = '${json(runDir, "attempt.json").id}'`)[0]!;
const reviewOf = (slug: string) => {
  const db = database();
  try {
    return latestReview(db, `t/${slug}`);
  } finally {
    db.close();
  }
};

test("a review with malformed findings does not count, and a repeat keeps each finding's id and text", loopOptions, async () => {
  await implement("typed", "typed-file");
  const bad = await run("reviewer", raw("No.", "changes_requested", [record({ startLine: 3, endLine: 2 })]), "typed");
  assert.deepEqual([taskOf(bad).state, taskOf(bad).result], ["failed", "no_report"]);
  assert.match(String(attemptOf(bad).summary), /^The review does not count\.[\s\S]*findings\[0\]\.endLine[\s\S]*No\./);
  const bare = await run("reviewer", raw("No.", "changes_requested"), "typed");
  assert.equal(taskOf(bare).result, "no_report");
  assert.match(String(attemptOf(bare).summary), /no fenced json block/);
  assert.equal(reviewOf("typed"), undefined);

  const first = await run("reviewer", raw("No.", "changes_requested", [record()]), "typed");
  assert.equal(taskOf(first).state, "passed");
  assert.deepEqual([attemptOf(first).summary, JSON.parse(String(attemptOf(first).findings))], ["No.", [record()]]);

  const reworded = await run("reviewer", raw("Still.", "changes_requested", [record({ text: "Other." })]), "typed");
  assert.equal(taskOf(reworded).result, "no_report");
  assert.equal(reviewOf("typed")!.attemptId, json(first, "attempt.json").id);

  const settled = await run("reviewer", raw("Fixed.", "approve", [record({ state: "fixed" })]), "typed");
  assert.equal(taskOf(settled).state, "passed");
  assert.equal(reviewOf("typed")!.outcome, "approve");
});

test("a review that was launched without the findings format settles as before", loopOptions, async () => {
  await implement("flying", "flying-file");
  const runDir = await run("reviewer", raw("No.", "changes_requested"), "flying");
  assert.equal(taskOf(runDir).state, "failed");

  // As the earlier code left an attempt whose agent had not yet ended.
  const record = json(runDir, "attempt.json");
  delete record.review.findings;
  writeFileSync(join(runDir, "attempt.json"), JSON.stringify(record));
  rmSync(record.transcriptPath, { force: true });
  const db = database();
  try {
    db.prepare("UPDATE attempts SET result = 'running', outcome = NULL, ended_at = NULL WHERE attempt_id = ?")
      .run(record.id);
    db.prepare("UPDATE tasks SET state = 'running' WHERE task_id = (SELECT task_id FROM attempts WHERE attempt_id = ?)")
      .run(record.id);
    db.prepare("DELETE FROM events WHERE event_id = ?").run(`ended:${record.id}`);
  } finally {
    db.close();
  }
  const again = churn(["attempt", runDir]);
  assert.equal(again.status, 0, again.stderr);

  const settled = attemptOf(runDir);
  assert.deepEqual([settled.result, settled.outcome, settled.findings], ["reported", "changes_requested", null]);
  assert.equal(reviewOf("flying")!.outcome, "changes_requested");
});

/** The identity that approvals recorded before. */
function legacyId(worktree: string, target: string): string {
  const diff = execFileSync("git", [
    "-C", worktree, "diff", "--full-index", "--binary", "--no-ext-diff", "--no-textconv", "--no-color", "--no-renames",
    `${target}...HEAD`, "--",
  ]);
  return execFileSync("git", ["-C", worktree, "patch-id", "--verbatim"], { input: diff }).toString().split(" ")[0]!;
}

test("a change keeps its identity through a clean rebase, and loses it with any edit", () => {
  const dir = mkdtempSync(join(root, "id-"));
  const commit = (message: string) => {
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", message);
  };
  const write = (name: string, text: string | Buffer) => writeFileSync(join(dir, name), text);
  const lines = Array.from({ length: 20 }, (_, i) => `line ${i}`);
  const text = (all: string[]) => `${all.join("\n")}\n`;
  const changed = lines.with(15, "changed").toSpliced(5, 0, "extra");
  /** The whole change, the same on every target. */
  const change = () => {
    write("text", text(changed));
    write("tail", "a\nc\n");
    write("added", "x\n");
    write("binary", Buffer.from([0, 1, 3]));
  };
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "test");
  git(dir, "config", "user.email", "test@example.invalid");
  git(dir, "config", "commit.gpgsign", "false");
  write("text", text(lines));
  write("tail", "a\nb\n");
  write("binary", Buffer.from([0, 1, 2]));
  commit("base");
  git(dir, "switch", "-q", "-c", "work");
  assert.equal(changeId(dir, "main"), "");

  change();
  commit("change");
  const first = changeId(dir, "main");
  assert.match(first, /^edits:[0-9a-f]{64}$/);

  // Each mutation is compared with the approved change on its own.
  const differs = (what: string, mutate: () => void) => {
    git(dir, "switch", "-q", "-C", "mutated", "work");
    mutate();
    commit(what);
    assert.notEqual(changeId(dir, "main"), first, what);
  };
  differs("a line added", () => write("text", text(changed.toSpliced(10, 0, "more"))));
  differs("a line removed", () => write("text", text(changed.toSpliced(5, 1))));
  differs("a line altered", () => write("text", text(changed.with(16, "altered"))));
  differs("whitespace on an added line", () => write("text", text(changed.with(16, "changed "))));
  differs("a CR on an added line", () => write("text", text(changed.with(16, "changed\r"))));
  differs("a file added", () => write("second", "x\n"));
  differs("a file dropped", () => git(dir, "rm", "-q", "added"));
  differs("a path", () => git(dir, "mv", "added", "renamed"));
  differs("a file mode", () => chmodSync(join(dir, "text"), 0o755));
  differs("binary contents", () => write("binary", Buffer.from([0, 1, 4])));
  differs("the newline at the end", () => write("tail", "a\nc"));

  // The same final contents on a target that differs only in a line that the change removes.
  const removedDiffers = (what: string, file: string, old: string) => {
    git(dir, "switch", "-q", "-C", "alt", "main");
    write(file, old);
    commit(what);
    git(dir, "switch", "-q", "-C", "mutated");
    change();
    commit("change");
    assert.notEqual(changeId(dir, "alt"), first, what);
  };
  removedDiffers("whitespace on a removed line", "text", text(lines.with(15, "line 15 ")));
  removedDiffers("the newline at the old end", "tail", "a\nb");

  // The target moves the line numbers of the change, and alters a line of its old context.
  git(dir, "switch", "-q", "main");
  write("text", text(["new", "new", ...lines.with(13, "target")]));
  commit("target moves");
  git(dir, "switch", "-q", "work");
  const legacy = legacyId(dir, "main");
  git(dir, "rebase", "-q", "main");
  assert.equal(changeId(dir, "main"), first);
  assert.notEqual(legacyId(dir, "main"), legacy);
});

test("an approval lands through a rebase onto changes of neighboring lines", { timeout: TEST_LIMIT_MS }, async () => {
  const base = ["one", "two", "three", "four", "five"];
  const text = (all: string[]) => `${all.join("\n")}\n`;
  const ours = base.with(1, "mine");
  const theirs = base.with(3, "theirs");

  // Git conflicts on edits that touch, so one unchanged line between them is the closest clean rebase.
  const dir = mkdtempSync(join(root, "near-"));
  const mergeFile = (other: string[]) => {
    for (const [name, all] of Object.entries({ base, ours, other })) writeFileSync(join(dir, name), text(all));
    return spawnSync("git", ["merge-file", "-p", "ours", "base", "other"], { cwd: dir, encoding: "utf8" });
  };
  assert.equal(mergeFile(base.with(2, "theirs")).status, 1, "a substitution of the next line");
  assert.equal(mergeFile(base.toSpliced(2, 0, "theirs")).status, 1, "an insertion next to the line");
  assert.equal(mergeFile(theirs).status, 0, "one line between");

  commitOnDev("near", text(base));
  await implement("near", "near-file");
  const worktree = worktreeOf("near");
  writeFileSync(join(worktree, "near"), text(ours));
  git(worktree, "commit", "-q", "-a", "-m", "by hand");
  await approve("near");
  const approved = git(worktree, "rev-parse", "HEAD");
  commitOnDev("near", text(theirs));
  await merge("near");

  assert.equal(stateOf("near").state, "merged", mergeLog("near"));
  assert.equal(git(repo, "show", "dev:near"), ours.with(3, "theirs").join("\n"));
  assert.equal(git(repo, "show", "dev:near-file"), "mine");
  assert.equal(rows("SELECT 1 FROM attempts WHERE order_id = 't/near' AND attempt_id LIKE 'near/reviewer/%'").length, 1);
  const landed = git(repo, "rev-parse", "dev");
  assert.notEqual(landed, approved);
  const proof = rows(`SELECT passed, log_path FROM proofs
    WHERE order_id = 't/near' AND name = 'typecheck' AND commit_sha = '${landed}'`)[0]!;
  assert.equal(proof.passed, 1);
  assert.ok(String(proof.log_path).endsWith(join("merge", landed.slice(0, 7), "typecheck.log")), String(proof.log_path));
});

test("an approval of the former identity needs one new review", { timeout: TEST_LIMIT_MS }, async () => {
  await implement("legacy", "legacy-file");
  await approve("legacy");
  const legacy = legacyId(worktreeOf("legacy"), "dev");
  const db = database();
  try {
    db.prepare("UPDATE attempts SET reviewed_change = ? WHERE order_id = 't/legacy' AND reviewed_change IS NOT NULL")
      .run(legacy);
  } finally {
    db.close();
  }
  const target = git(repo, "rev-parse", "dev");
  await merge("legacy");
  assert.deepEqual(stateOf("legacy"), { state: "blocked", reason: "merge: the change needs a new review" }, mergeLog("legacy"));
  assert.equal(git(repo, "rev-parse", "dev"), target);

  await approve("legacy");
  await merge("legacy");
  assert.equal(stateOf("legacy").state, "merged", mergeLog("legacy"));
  assert.equal(git(repo, "show", "dev:legacy-file"), "mine");
});
