// Every worker brief is rendered by the schema: a list of where each section stands, then the sections in one order.
// The real hc and wt, a fake model, and stub workers.
import {
  churn, CHURN_STATE_DIR, finished, HOME, makeRepo, PROJECT_STATE_DIR, repo, root, TEST_LIMIT_MS, until, worker,
} from "../env.ts";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createOrder, createRequest, openDb, setOneOrderFeature } from "../../src/db.ts";
import { assertLayout, referencesOf, sectionOf } from "../brief-layout.ts";
import { type Call, fakeModel } from "../fake.ts";
import { foremanWorker } from "../foreman-factory.ts";
import { pending, waking } from "../wait-state.ts";

const blueprint = `start: { to: plan }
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
    target: main
    policy: auto
  limits:
    workers: 1
  checks:
    typecheck: { run: "test -e fixed" }
    test: { run: "test ! -e need-repair || test -e repaired" }
  lanes:
    staged:
      goal: Change what needs a plan.
      blueprint:
        worker: foreman
${blueprint.replace(/^(?=.)/gm, "        ")}    helped:
      goal: Change what needs no plan.
      blueprint:
        worker: foreman
        start: { to: help }
        stages:
          help: { worker: helper, prompt: Help., x-churn: { checks: [typecheck, test] }, to: end }
blueprint:
  worker: foreman
${blueprint.replace(/^(?=.)/gm, "  ")}`,
  ".factory/workers/foreman/worker.md": foremanWorker,
  ".factory/workers/planner/worker.md": worker("spec"),
  ".factory/workers/implementer/worker.md": worker("implement"),
  ".factory/workers/reviewer/worker.md": worker("review"),
  ".factory/workers/tester-fixer/worker.md": worker("verify"),
  ".factory/workers/helper/worker.md": worker("custom"),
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
const runDirOf = (attemptId: string) => rows(`SELECT run_dir FROM attempts WHERE attempt_id = '${attemptId}'`)[0]!.run_dir!;
const briefOf = (attemptId: string) => readFileSync(join(runDirOf(attemptId), "brief.md"), "utf8");
const resultOf = (attemptId: string) => `Full result: ${join(runDirOf(attemptId), "attempt-result.json")}`;
const ended = (attemptId: string) =>
  until(
    () =>
      rows(`SELECT 1 FROM attempts WHERE attempt_id = '${attemptId}' AND ended_at IS NOT NULL`).length &&
      !pending(`t/${attemptId.split("/")[0]}`) && !waking(`t/${attemptId.split("/")[0]}`),
    `${attemptId} to end`,
  );

const report = (...lines: string[]) => `say Report.\\n${lines.join("\\n")}\\nOUTCOME: done`;

/** A foreman that adds a task and starts it, numbering it after the ones before. */
function foreman(route: (prompt: string) => [role: string, script: string] | "merge" | undefined, note?: string) {
  let tasks = 0;
  return (prompt: string): Call[] => {
    const next = route(prompt);
    if (next === "merge") return [["merge", {}]];
    if (!next) return [];
    const [role, script] = next;
    return [["add_task", { role, brief: `Do it.\n\nstub:\n${script}` }], ["start_attempt", { task: ++tasks, note }]];
  };
}

function seed(slug: string, script: (prompt: string) => Call[], { oneOrder = false } = {}) {
  model.scripts[slug] = script;
  withDb((db) => {
    const requestId = oneOrder ? createRequest(db, { repo, text: "Add a feature." }) : undefined;
    const { orderId } = createOrder(db, {
      factory: "t", repo, slug, title: slug, goal: "Add the files.", direct: true, definitionHash: "h", lane: "staged",
    });
    if (requestId) setOneOrderFeature(db, orderId, requestId, { reviewer: "reviewer", verifier: "tester-fixer" });
  });
  const woken = churn(["wake", `t/${slug}`]);
  assert.equal(woken.status, 0, woken.stderr);
}

test("a direct start and a queued start with a note", options, async () => {
  const go = join(root, "go");
  const task = join(root, "holder.md");
  writeFileSync(task, `# Work on holder\n\nstub:\nwait ${go}\nsay Did it.\\nOUTCOME: done\n`);
  const result = churn(["start", "helper", "--brief", task, "--order", "holder", "--lane", "helped"]);
  assert.equal(result.status, 0, result.stderr);
  const holder = JSON.parse(result.stdout) as { terminal: string; runDir: string };
  const direct = readFileSync(join(holder.runDir, "brief.md"), "utf8");
  assertLayout(direct, ["Assignment", "Outcomes", "Report"]);
  assert.match(sectionOf(direct, "Assignment"), /^\n# Work on holder\n\nstub:\nwait /);

  seed("noted", foreman((prompt) => (prompt.includes("a new work order") ? ["planner", report("Planned.")] : undefined),
    "Mind the note."));
  try {
    await until(() => rows("SELECT 1 FROM queued_starts WHERE order_id = 't/noted'").length, "the start to be queued");
  } finally {
    writeFileSync(go, "");
  }
  await finished(holder.terminal);
  await ended("noted/planner/1");

  const queued = briefOf("noted/planner/1");
  assertLayout(queued, ["Assignment", "Note", "Stage", "Outcomes", "Report"]);
  assert.equal(sectionOf(queued, "Note"), "\nMind the note.\n");
});

test("each brief of a lane order, through a repeat review and a failed merge", options, async () => {
  const verdicts = ["stub reviewer/1:", "say FINDINGS: a is wrong.\\nOUTCOME: changes_requested",
    "stub reviewer/2:", "say OUTCOME: approve"].join("\n");
  seed("alone", foreman((prompt) => {
    if (prompt.includes("Event: the merge failed")) return ["tester-fixer", `write repaired yes\n${report("REPAIRED", "COMMIT: fix: repair the check")}`];
    if (prompt.includes("a new work order")) return ["planner", report("PLAN-BODY: add two files.")];
    if (prompt.includes("(planner) ended.")) {
      return ["implementer", `write fixed yes\nwrite need-repair yes\nusage 160000\n${report("WORK-ONE", "COMMIT: feat: add initial files")}`];
    }
    if (prompt.includes("The review asked for changes")) return ["implementer", `write more yes\n${report("WORK-TWO", "COMMIT: fix: address review")}`];
    if (prompt.includes("(implementer) ended.")) return ["reviewer", verdicts];
    return prompt.includes("The review approved the change.") ? "merge" : undefined;
  }));
  await ended("alone/tester-fixer/1");

  const planner = briefOf("alone/planner/1");
  assertLayout(planner, ["Assignment", "Stage", "Outcomes", "Report"]);
  assert.match(sectionOf(planner, "Stage"), /^\nStage: plan\n\nPlan\.\n/);

  const implementer = briefOf("alone/implementer/1");
  assertLayout(implementer, ["Assignment", "Stage", "Outcomes", "Report", "Reports of earlier stages"]);
  assert.ok(implementer.includes(resultOf("alone/planner/1")), implementer);

  const review = briefOf("alone/reviewer/1");
  assertLayout(review, [
    "Assignment", "Stage", "Findings format 1", "Outcomes", "Report", "Goal", "Plan", "Reports of earlier stages", "Diff",
  ]);
  assert.match(referencesOf(sectionOf(review, "Plan"))[0]!.content.toString(), /PLAN-BODY/);

  const fix = briefOf("alone/implementer/2");
  assertLayout(fix, [
    "Assignment", "Stage", "Findings to fix", "Outcomes", "Report", "The work so far", "Reports of earlier stages",
  ]);
  assert.match(sectionOf(fix, "Findings to fix"), /^\nThe review asked for changes\. Its findings:\n\n[\s\S]*FINDINGS/);

  const repeat = briefOf("alone/reviewer/2");
  assertLayout(repeat, [
    "Assignment", "Stage", "Findings format 1", "Outcomes", "Report", "Goal", "Plan", "The previous review",
    "Reports of earlier stages", "Changed files", "The fix diff",
  ]);
  assert.match(sectionOf(repeat, "The fix diff"), /the section `Changed files` shows/);

  const fixer = briefOf("alone/tester-fixer/1");
  assertLayout(fixer, [
    "Assignment", "Stage", "Outcomes", "Report", "Goal", "Plan", "Reports of earlier stages", "Failed checks",
    "Changed files",
  ]);
  assert.match(sectionOf(fixer, "Failed checks"), /^\n### The merge failed the check `test` on the commit `[0-9a-f]{40}`/);
  assert.match(sectionOf(fixer, "Failed checks"), /\nWhole log: `\/[^`]+\.log`\n/);
});

test("the planner, the reviewer and the tester-fixer of a one-order feature", options, async () => {
  seed("whole", foreman((prompt) => {
    if (prompt.includes("a new work order")) return ["planner", report("PLAN-BODY: add a file.")];
    if (prompt.includes("(planner) ended.")) return ["implementer", `write fixed yes\nwrite whole yes\n${report("WORK-ONE", "COMMIT: feat: add feature files")}`];
    if (prompt.includes("(implementer) ended.")) return ["reviewer", "say FINDINGS: a is wrong.\\nOUTCOME: approve"];
    return prompt.includes("(reviewer) ended.") ? ["tester-fixer", report("FIXED")] : undefined;
  }), { oneOrder: true });
  await ended("whole/tester-fixer/1");

  const planner = briefOf("whole/planner/1");
  assertLayout(planner, ["Assignment", "Stage", "Outcomes", "Report", "Goal"]);
  assert.equal(sectionOf(planner, "Goal"), "\nAdd the files.\n");

  const review = briefOf("whole/reviewer/1");
  assertLayout(review, [
    "Assignment", "Stage", "Findings format 1", "Outcomes", "Report", "Goal", "Plan", "Reports of earlier stages", "Diff",
  ]);
  assert.match(sectionOf(review, "Diff"), /\ndiff --git a\/whole b\/whole\n/);

  const fixer = briefOf("whole/tester-fixer/1");
  assertLayout(fixer, [
    "Assignment", "Stage", "The review of the whole change", "Outcomes", "Report", "Goal", "Plan",
    "Reports of earlier stages", "Changed files",
  ]);
  const [whole] = referencesOf(sectionOf(fixer, "The review of the whole change"));
  assert.match(whole!.content.toString(), /FINDINGS: a is wrong\./);
  assert.ok(fixer.includes("Its report is in the section `The review of the whole change`."), fixer);
  assert.ok(!fixer.includes(resultOf("whole/reviewer/1")), fixer);
});
