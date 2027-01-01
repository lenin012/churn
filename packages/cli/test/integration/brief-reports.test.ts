// A worker brief holds one copy of each report. Only an order in a lane has stages, whose reports the brief also
// lists. The real hc and wt, a fake model, and stub workers.
import { churn, CHURN_STATE_DIR, git, HOME, makeRepo, PROJECT_STATE_DIR, repo, TEST_LIMIT_MS, until, worker } from "../env.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { type BriefSections, briefSections, renderBrief } from "@churn/journal";
import { changedFiles, changedFilesSection } from "../../src/brief-diff.ts";
import { createOrder, createRequest, openDb, setOneOrderFeature, stageReports } from "../../src/db.ts";
import { fixDiff, repeatReviewSection, reviewOutcomes } from "../../src/review.ts";
import { referencesOf, sectionOf } from "../brief-layout.ts";
import { type Call, fakeModel } from "../fake.ts";
import { foremanWorker } from "../foreman-factory.ts";
import { pending, waking } from "../wait-state.ts";

const blueprint = `      start: { to: plan }
      stages:
        plan: { worker: planner, prompt: Plan., to: work }
        work: { worker: implementer, prompt: Do the work., x-churn: { checks: [typecheck] }, to: review }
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
        finish: { worker: tester-fixer, prompt: Finish., x-churn: { checks: [typecheck, test] }, to: end }
`;

// A second stage of the same reviewer.
const rechecked = blueprint.replace(/^ {8}review:\n[\s\S]*?(?=^ {8}finish:)/m,
  (review) => review + review.replace("review:", "recheck:"));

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
  generatedPaths: ["dist/**"]
  merge:
    target: main
    policy: auto
  checks:
    typecheck: { run: "test -e fixed" }
    test: { run: "test ! -e need-repair || test -e repaired" }
  lanes:
    staged:
      goal: Change what needs a plan.
      blueprint:
        worker: foreman
${blueprint.replace(/^/gm, "  ")}
    rechecked:
      goal: Change what needs two kinds of review.
      blueprint:
        worker: foreman
${rechecked.replace(/^/gm, "  ")}
blueprint:
  worker: foreman
${blueprint.replace(/^ {4}/gm, "")}`,
  ".factory/workers/foreman/worker.md": foremanWorker,
  ".factory/workers/planner/worker.md": worker("spec"),
  ".factory/workers/implementer/worker.md": worker("implement"),
  ".factory/workers/reviewer/worker.md": worker("review"),
  ".factory/workers/tester-fixer/worker.md": worker("verify"),
  // For the first review that leaves patches out.
  "dist/out.js": "built-one\n",
  "package-lock.json": "locked-one\n",
  "dead.txt": "buried-one\n",
});
const model = await fakeModel(CHURN_STATE_DIR!, HOME!);
const options = { timeout: TEST_LIMIT_MS };

function withDb<T>(use: (db: ReturnType<typeof openDb>) => T): T {
  mkdirSync(PROJECT_STATE_DIR, { recursive: true });
  const db = openDb(join(PROJECT_STATE_DIR, "churn.sqlite"));
  try {
    return use(db);
  } finally {
    db.close();
  }
}
const rows = (sql: string) => withDb((db) => db.prepare(sql).all().map((row) => ({ ...row }) as Record<string, string>));
const briefOf = (attemptId: string) =>
  readFileSync(join(rows(`SELECT run_dir FROM attempts WHERE attempt_id = '${attemptId}'`)[0]!.run_dir!, "brief.md"), "utf8");
const ended = (attemptId: string) =>
  until(
    () =>
      rows(`SELECT 1 FROM attempts WHERE attempt_id = '${attemptId}' AND ended_at IS NOT NULL`).length &&
      !pending(`t/${attemptId.split("/")[0]}`) && !waking(`t/${attemptId.split("/")[0]}`),
    `${attemptId} to end`,
  );

// A report line starts with its marker. The script line that says it starts with "say".
const report = (...lines: string[]) => `say Report.\\n${lines.join("\\n")}\\nOUTCOME: done`;
const count = (brief: string, marker: string) => brief.match(new RegExp(`^${marker}`, "gm"))?.length ?? 0;
/** What the files that a brief links hold. */
const linked = (brief: string) => referencesOf(brief).map(({ content }) => content.toString()).join("\n");
/** That no line of the brief starts with the marker, and that one of its files has it, once. */
const onlyLinked = (brief: string, marker: string) =>
  assert.deepEqual([count(brief, marker), count(linked(brief), marker)], [0, 1], brief);
const withLink = (brief: string, stage: string) =>
  assert.match(brief, new RegExp(`### ${stage}\\n\\nFull result: \\S+attempt-result\\.json`), brief);
/** That the stage's report is said to be in that section of the brief. */
const inSection = (brief: string, stage: string, section: string) =>
  assert.ok(brief.includes(`### ${stage}\n\nIts report is in the section \`${section}\`.`), brief);
const inFile = (brief: string, stage: string) =>
  assert.ok(brief.includes(`### ${stage}\n\nIts report is in the file \``), brief);

/** That every file that the brief names is in its own run folder, and that it names no other attempt's folder. */
function ownFolderOnly(attemptId: string) {
  const runs = rows(`SELECT attempt_id, run_dir FROM attempts WHERE order_id = 't/${attemptId.split("/")[0]}'`);
  const brief = briefOf(attemptId);
  for (const { attempt_id: other, run_dir: dir } of runs) {
    if (other !== attemptId) assert.ok(!brief.includes(`${resolve(dir!)}/`), brief);
  }
  const own = resolve(runs.find((run) => run.attempt_id === attemptId)!.run_dir!);
  for (const { path } of referencesOf(brief)) assert.equal(dirname(dirname(path)), own, brief);
}

/** A foreman that adds a task and starts it, numbering it after the ones before. */
function foreman(route: (prompt: string) => [role: string, script: string, stage?: string] | "merge" | undefined) {
  let tasks = 0;
  return (prompt: string): Call[] => {
    const next = route(prompt);
    if (next === "merge") return [["merge", {}]];
    if (!next) return [];
    const [role, script, stage] = next;
    return [
      ["add_task", { role, brief: `Do it.\n\nstub:\n${script}`, ...(stage && { stage }) }],
      ["start_attempt", { task: ++tasks }],
    ];
  };
}

function seed(slug: string, script: (prompt: string) => Call[], { oneOrder = false, lane = "staged" } = {}) {
  model.scripts[slug] = script;
  withDb((db) => {
    const requestId = oneOrder ? createRequest(db, { repo, text: "Add a feature." }) : undefined;
    const { orderId } = createOrder(db, {
      factory: "t", repo, slug, title: slug, goal: "Add the files.", direct: true, definitionHash: "h", lane,
    });
    if (requestId) setOneOrderFeature(db, orderId, requestId, { reviewer: "reviewer", verifier: "tester-fixer" });
  });
  const woken = churn(["wake", `t/${slug}`]);
  assert.equal(woken.status, 0, woken.stderr);
}

test("review, cold implementer and tester-fixer briefs of a standalone order hold each report once", options, async () => {
  const verdicts = ["stub reviewer/1:", "say FINDINGS: a is wrong.\\nOUTCOME: changes_requested",
    "stub reviewer/2:", "say OUTCOME: approve"].join("\n");
  const steps = [
    "## Step 1: Add it", "**Failure paths:**",
    "- A missing file is refused: `test/fixed.test.ts`, \"refuses a missing file\"",
    "## Step 2: Check it", "No refusal, error or failure path.",
  ];
  const wholePlan = `${["Report.", "PLAN-BODY: add two files.", ...steps].join("\n")}\n`;
  seed("alone", foreman((prompt) => {
    if (prompt.includes("Event: the merge failed")) return ["tester-fixer", `write repaired yes\n${report("REPAIRED", "COMMIT: fix: repair the check")}`];
    if (prompt.includes("a new work order")) return ["planner", report("PLAN-BODY: add two files.", ...steps)];
    if (prompt.includes("(planner) ended.")) {
      return ["implementer", `write fixed yes\nwrite need-repair yes\nusage 160000\n${report("WORK-ONE", "COMMIT: feat: add initial files")}`];
    }
    if (prompt.includes("The review asked for changes")) return ["implementer", `write more yes\n${report("WORK-TWO", "COMMIT: fix: address review")}`];
    if (prompt.includes("(implementer) ended.")) return ["reviewer", verdicts];
    return prompt.includes("The review approved the change.") ? "merge" : undefined;
  }));
  await ended("alone/tester-fixer/1");

  const first = briefOf("alone/reviewer/1");
  onlyLinked(first, "PLAN-BODY");
  assert.match(first, /\n## Plan\n\nThe whole plan is in the file `/);
  inSection(first, "plan", "Plan");
  inFile(first, "work");
  onlyLinked(first, "WORK-ONE");
  for (const id of ["alone/reviewer/1", "alone/reviewer/2", "alone/tester-fixer/1"]) ownFolderOnly(id);
  assert.doesNotMatch(sectionOf(first, "Reports of earlier stages"), /COMMIT: feat: add initial files/);

  const cold = briefOf("alone/implementer/2");
  assert.match(cold, /## The work so far/);
  assert.match(cold, /### plan\n\nFull result: \S+\n\nReport\.\nPLAN-BODY/);
  assert.equal(count(cold, "PLAN-BODY"), 1, cold);
  assert.equal(count(cold, "FINDINGS"), 1, cold);
  withLink(cold, "review");

  const repeat = briefOf("alone/reviewer/2");
  onlyLinked(repeat, "PLAN-BODY");
  onlyLinked(repeat, "FINDINGS");
  onlyLinked(repeat, "WORK-TWO");
  for (const brief of [first, repeat]) {
    const [plan] = referencesOf(sectionOf(brief, "Plan"));
    assert.equal(plan!.content.toString(), wholePlan);
  }

  const fixer = briefOf("alone/tester-fixer/1");
  onlyLinked(fixer, "PLAN-BODY");
  onlyLinked(fixer, "WORK-TWO");
  inSection(fixer, "plan", "Plan");
  // The failed check's excerpt stays, and its whole log is a copy.
  const [failure] = rows("SELECT payload FROM events WHERE order_id = 't/alone' AND kind = 'merge_failed'");
  const logPath: string = JSON.parse(failure!.payload!).checks[0].logPath;
  const [copy] = referencesOf(fixer).filter(({ path }) => path.endsWith(".log"));
  assert.deepEqual(copy!.content, readFileSync(logPath));
  assert.match(sectionOf(fixer, "Failed checks"), /\nWhole log: `[^`]+`\n[\s\S]+\n~~~~\n[\s\S]+\n~~~~/);

  // A first review reads the whole diff. A repeat with a baseline, and the tester-fixer, get the changed files.
  assert.match(first, /\n## Diff\n/);
  assert.doesNotMatch(first, /## Changed files/);
  for (const brief of [repeat, fixer]) {
    assert.doesNotMatch(brief, /## Diff\n/);
    assert.match(brief, /## Changed files\n/);
  }
  const listed = sectionOf(repeat, "Changed files");
  const fix = sectionOf(repeat, "The fix diff");
  const [read, head] = ["alone/reviewer/1", "alone/reviewer/2"].map((id) =>
    rows(`SELECT base_commit FROM attempts WHERE attempt_id = '${id}'`)[0]!.base_commit!);
  // The records of the earlier review.
  assert.match(repeat, /"text": "As the summary says\."/);
  assert.match(listed, /\n- `fixed`: \+1 -0\n- `more`: \+1 -0\n- `need-repair`: \+1 -0\n/);
  assert.match(listed, new RegExp(`from the commit \`[0-9a-f]{40}\` to \`${head}\``));
  assert.match(listed, /\ngit --no-pager --literal-pathspecs .+ diff .+ -- <path>\n/);
  // Only the fix diff holds a patch.
  assert.doesNotMatch(repeat.replace(fix, ""), /diff --git/);
  assert.match(fix, new RegExp(`The diff from \`${read}\` to \`${head}\``));
  assert.deepEqual(fix.match(/^diff --git .*$/gm), ["diff --git a/more b/more"]);
});

// What an earlier review left decides whether the next one gets the changed files or the whole diff.
for (const [slug, change, baseline] of [
  ["gone", `base_commit = '${"1".repeat(40)}'`, false],
  ["legacy", "findings = NULL", true],
] as const) {
  test(`a repeat review of a ${slug} report reads the whole diff`, options, async () => {
    seed(slug, foreman((prompt) => {
      if (prompt.includes("a new work order")) return ["planner", report("PLAN-BODY: add a file.")];
      if (prompt.includes("(planner) ended.")) {
        return ["implementer", `write fixed yes\nwrite package-lock.json locked-${slug}\n${report("WORK-ONE", "COMMIT: feat: update lockfile")}`];
      }
      if (prompt.includes("The review asked for changes")) {
        // Before the repeat review is added, so before its brief is written.
        withDb((db) => db.exec(`UPDATE attempts SET ${change} WHERE attempt_id = '${slug}/reviewer/1'`));
        return ["implementer", `write more yes\n${report("WORK-TWO", "COMMIT: fix: address review")}`];
      }
      return prompt.includes("(implementer) ended.")
        ? ["reviewer", ["stub reviewer/1:", "say FINDINGS: a is wrong.\\nOUTCOME: changes_requested",
          "stub reviewer/2:", "say OUTCOME: approve"].join("\n")]
        : undefined;
    }));
    await ended(`${slug}/reviewer/2`);

    const brief = briefOf(`${slug}/reviewer/2`);
    assert.match(brief, /\n## Diff\n/);
    assert.doesNotMatch(brief, /## Changed files/);
    // Only a first review leaves patches out.
    assert.match(brief, new RegExp(`\\n\\+locked-${slug}\\n`));
    assert.doesNotMatch(brief, /## Files not pasted/);
    // Only the report without records stays in the brief.
    if (baseline) assert.match(brief, /## The previous review\n[\s\S]+^FINDINGS/m);
    else onlyLinked(brief, "FINDINGS");
    // A legacy report keeps its text without finding ids, and its commit still gives the fix diff.
    assert.equal(brief.includes('"text": "As the summary says."'), !baseline, brief);
    assert.equal(brief.includes("The fix diff is unavailable"), !baseline, brief);
  });
}

test("a repeat review at another stage of the reviewer holds the previous review once", options, async () => {
  seed("again", foreman((prompt) => {
    if (prompt.includes("a new work order")) return ["planner", report("PLAN-BODY: add a file.")];
    if (prompt.includes("(planner) ended.")) return ["implementer", `write fixed yes\n${report("WORK-ONE", "COMMIT: feat: add fixed file")}`];
    if (prompt.includes("The review asked for changes")) return ["implementer", `write more yes\n${report("WORK-TWO", "COMMIT: fix: address review")}`];
    if (prompt.includes("Event: attempt again/implementer/1")) {
      return ["reviewer", "say FINDINGS: a is wrong.\\nOUTCOME: changes_requested", "review"];
    }
    return prompt.includes("(implementer) ended.") ? ["reviewer", "say OUTCOME: approve", "recheck"] : undefined;
  }), { lane: "rechecked" });
  await ended("again/reviewer/2");

  const brief = briefOf("again/reviewer/2");
  assert.match(brief, /Stage: recheck\n/);
  assert.match(brief, /## The previous review\n[\s\S]+ It is in the file `/);
  onlyLinked(brief, "FINDINGS");
  inSection(brief, "review", "The previous review");
  ownFolderOnly("again/reviewer/2");
});

test("the reviewer and the tester-fixer of a one-order feature get the plan and the review once", options, async () => {
  const steps = [
    "## Step 1: Add it", "**Goal:** Add the file.", "**Files to change:** `src/fixed.ts`", "**Failure paths:**",
    "- A missing file is refused: `test/fixed.test.ts`, \"refuses a missing file\"",
    "- A write error ends the run: `test/fixed.test.ts`, \"ends at a write error\"",
    "## Step 2: Read it", "**Files to change:** `src/read.ts`", "**Failure paths:**",
    "- An empty file is an error: `test/read.test.ts`, \"reports an empty file\"",
    "## Step 3: Check it", "**Files only to read:** none", "No refusal, error or failure path.",
  ];
  seed("whole", foreman((prompt) => {
    if (prompt.includes("a new work order")) return ["planner", report("PLAN-BODY: add a file.", ...steps)];
    if (prompt.includes("(planner) ended.")) return ["implementer", `write fixed yes\n${report("WORK-ONE", "COMMIT: feat: add fixed file")}`];
    if (prompt.includes("(implementer) ended.")) return ["reviewer", "say FINDINGS: a is wrong.\\nOUTCOME: approve"];
    return prompt.includes("(reviewer) ended.") ? ["tester-fixer", report("FIXED")] : undefined;
  }), { oneOrder: true });
  await ended("whole/tester-fixer/1");

  const review = briefOf("whole/reviewer/1");
  onlyLinked(review, "PLAN-BODY");
  const unread = "could not be read from the plan, so open the step";
  assert.ok(sectionOf(review, "Plan").includes([
    "- Step 1, lines 3-8 of that file: Add the file.", "  - Files to change: `src/fixed.ts`", `  - Files only to read: ${unread}`,
    "- Step 2, lines 9-12 of that file: Read it", "  - Files to change: `src/read.ts`", `  - Files only to read: ${unread}`,
    "- Step 3, lines 13-15 of that file: Check it", `  - Files to change: ${unread}`, "  - Files only to read: none",
  ].join("\n")), review);
  const [plan] = referencesOf(sectionOf(review, "Plan"));
  assert.equal(plan!.content.toString(), `${["Report.", "PLAN-BODY: add a file.", ...steps].join("\n")}\n`);
  inSection(review, "plan", "Plan");
  onlyLinked(review, "WORK-ONE");

  const brief = briefOf("whole/tester-fixer/1");
  onlyLinked(brief, "PLAN-BODY");
  assert.doesNotMatch(sectionOf(brief, "Plan"), /Step 1/);
  onlyLinked(brief, "FINDINGS");
  assert.match(sectionOf(brief, "The review of the whole change"),
    /Its report is in the file `[^`]+`\.\n\nIts findings, as data:\n\n```json\n\[\]\n```/);
  inSection(brief, "plan", "Plan");
  inSection(brief, "review", "The review of the whole change");
  ownFolderOnly("whole/tester-fixer/1");
});

test("a first review lists generated, lock and deleted files in place of their patches", options, async () => {
  seed("generated", foreman((prompt) => {
    if (prompt.includes("a new work order")) return ["planner", report("PLAN-BODY: rebuild.")];
    if (prompt.includes("(planner) ended.")) {
      const script = ["write fixed yes", "write kept.txt kept-two", "write dist/out.js built-two",
        "write package-lock.json locked-two", "churn rm dead.txt", report("WORK-ONE", "COMMIT: feat: rebuild generated files")];
      return ["implementer", script.join("\n")];
    }
    return prompt.includes("(implementer) ended.") ? ["reviewer", "say OUTCOME: approve"] : undefined;
  }));
  await ended("generated/reviewer/1");

  const brief = briefOf("generated/reviewer/1");
  const listed = sectionOf(brief, "Files not pasted");
  assert.match(listed, /\n- `dead\.txt`: \+0 -1, deleted\n- `dist\/out\.js`: \+1 -1, generated\n- `package-lock\.json`: \+1 -1, generated\n/);
  const patch = sectionOf(brief, "Diff");
  assert.match(patch, /without the patches of the files in the section `Files not pasted`/);
  assert.match(patch, /\n\+kept-two\n/);
  assert.doesNotMatch(brief, /built-two|locked-two|buried-one/);

  const command = /\n(git --no-pager .+ -- )<path>\n/.exec(listed)![1]!;
  const worktree = git(repo, "worktree", "list", "--porcelain").split("\n\n")
    .find((entry) => entry.endsWith("\nbranch refs/heads/churn/generated"))!.split("\n")[0]!.slice("worktree ".length);
  const shown = execFileSync("sh", ["-c", `${command}dist/out.js`], { cwd: worktree, encoding: "utf8" });
  assert.match(shown, /^diff --git a\/dist\/out\.js b\/dist\/out\.js\n[\s\S]+\n-built-one\n\+built-two\n$/);
});

/** The sections of a brief, as its contents give them: heading, bytes and body. */
function sectionsOf(brief: string) {
  const lines = brief.split("\n");
  return [...brief.matchAll(/^- (.+): lines (\d+)-(\d+), (\d+) bytes$/gm)].map(([, heading, first, last, bytes]) => ({
    heading: heading!,
    bytes: Number(bytes),
    body: lines.slice(Number(first) + 1, Number(last)).join("\n"),
  }));
}

test("a repeat review of a large fix gets a smaller brief than one that pastes everything", options, async (t) => {
  const generated = Array.from({ length: 2_000 }, (_, n) => `generated line ${n} of the measured fixture\n`).join("");
  const plan = [1, 2, 3].flatMap((n) => [`## Step ${n}: Part ${n}`, `**Goal:** Do part ${n}.`,
    `**Files to change:** \`src/part-${n}.ts\``, `The words of part ${n}, which the brief need not paste.`]);
  let worktree = "";
  seed("measured", foreman((prompt) => {
    if (prompt.includes("a new work order")) return ["planner", report("PLAN-BODY: three parts.", ...plan)];
    if (prompt.includes("(planner) ended.")) return ["implementer", `write fixed yes\n${report("WORK-ONE", "COMMIT: feat: add fixed file")}`];
    if (prompt.includes("The review asked for changes")) return ["implementer", `write more yes\n${report("WORK-TWO", "COMMIT: fix: address review")}`];
    if (prompt.includes("Event: attempt measured/implementer/2")) {
      // Before the repeat review is added, so that its fix range holds a large file.
      worktree = git(repo, "worktree", "list", "--porcelain").split("\n\n")
        .find((entry) => entry.endsWith("\nbranch refs/heads/churn/measured"))!.split("\n")[0]!.slice("worktree ".length);
      writeFileSync(join(worktree, "generated.txt"), generated);
      git(worktree, "add", "generated.txt");
      const who = { NAME: "fixture", EMAIL: "fixture@example.invalid", DATE: "2026-01-01T00:00:00Z" };
      const env = Object.fromEntries(["AUTHOR", "COMMITTER"].flatMap((role) =>
        Object.entries(who).map(([name, value]) => [`GIT_${role}_${name}`, value])));
      execFileSync("git", ["-C", worktree, "commit", "-q", "-m", "chore: generate"], { env: { ...process.env, ...env } });
    }
    return prompt.includes("(implementer) ended.")
      ? ["reviewer", ["stub reviewer/1:", "say FINDINGS: a is wrong.\\nOUTCOME: changes_requested",
        "stub reviewer/2:", "say OUTCOME: approve"].join("\n")]
      : undefined;
  }));
  await ended("measured/reviewer/2");

  const final = briefOf("measured/reviewer/2");
  const attempt = (id: string) =>
    rows(`SELECT outcome, summary, findings, base_commit FROM attempts WHERE attempt_id = 'measured/${id}'`)[0]!;
  const previous = attempt("reviewer/1");
  const read = previous.base_commit!;
  const head = attempt("reviewer/2").base_commit!;
  const changedLines = git(worktree, "diff", "--numstat", read, head).split("\n")
    .flatMap((row) => row.split("\t").slice(0, 2)).reduce((sum, n) => sum + Number(n), 0);
  assert.ok(changedLines >= 2_000, String(changedLines));
  const fix = fixDiff(worktree, read, head);

  // What the brief was before: the same commits and reports, all pasted.
  const reports = withDb((db) => stageReports(db, "t/measured"));
  const [planned, worked] = [reports.get("plan")!, reports.get("work")!];
  const full = (runDir: string) => `Full result: ${join(runDir, "attempt-result.json")}`;
  const sections: BriefSections = Object.fromEntries(sectionsOf(final)
    .filter(({ heading }) => heading !== "Outcomes" && heading !== "Report")
    .map(({ heading, body }) => [briefSections.find(([, name]) => name === heading)![0], body]));
  Object.assign(sections, {
    plan: planned.summary,
    earlierReports: `### plan\n\n${full(planned.runDir)}\n\n### work\n\n${full(worked.runDir)}\n\n${worked.summary.trim()}`,
    changedFiles: changedFilesSection("change of this work order", "main", changedFiles(worktree, "main", head)),
    ...repeatReviewSection({
      outcome: previous.outcome!, summary: previous.summary!, commit: read, head, diff: fix, listed: true,
    }),
  });
  const original = renderBrief({ attemptId: "measured/reviewer/2", sections, outcomes: reviewOutcomes });

  const [before, after] = [Buffer.byteLength(original), Buffer.byteLength(final)];
  assert.ok(after < before, `${after} of ${before}`);
  assert.match(final, new RegExp(`^# Attempt measured/reviewer/2\\n\\nThis brief is ${after} bytes in UTF-8\\. Moved to `));
  const [patch] = referencesOf(final).filter(({ path }) => path.endsWith(".patch"));
  assert.equal(patch!.content.toString(), fix);
  t.diagnostic(`fixture measurement: ${changedLines} changed lines in the fix range`);
  t.diagnostic(`fixture measurement: repeat review brief ${before} bytes before, ${after} after, ${before - after} less`);

  for (const id of ["planner/1", "implementer/2"]) {
    const control = briefOf(`measured/${id}`);
    assert.doesNotMatch(control, /^This brief is /m);
    const largest = sectionsOf(control).sort((a, b) => b.bytes - a.bytes).slice(0, 3)
      .map(({ heading, bytes }) => `${heading} ${bytes}`);
    t.diagnostic(`fixture measurement: ${id}, ${Buffer.byteLength(control)} bytes, largest sections: ${largest.join(", ")}`);
  }
});

test("a report that equals the plan's text is still shown under its own stage", options, async () => {
  seed("equal", foreman((prompt) => {
    if (prompt.includes("a new work order")) return ["planner", report("SAME-TEXT")];
    if (prompt.includes("(planner) ended.")) return ["implementer", `write fixed yes\n${report("SAME-TEXT", "COMMIT: feat: add fixed file")}`];
    return prompt.includes("(implementer) ended.") ? ["reviewer", "say OUTCOME: approve"] : undefined;
  }));
  await ended("equal/reviewer/1");

  const brief = briefOf("equal/reviewer/1");
  assert.deepEqual([count(brief, "SAME-TEXT"), count(linked(brief), "SAME-TEXT")], [0, 2], brief);
  inSection(brief, "plan", "Plan");
  inFile(brief, "work");
});
