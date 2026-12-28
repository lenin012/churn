import {
  blocked, briefOf, ledgerLines, merged, model, options, orderOf, rolesOf, rows, testProofs, withDb,
} from "../feature-landing-env.ts";
import { repo, churn, until } from "../env.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createOrder, createRequest, setOneOrderFeature } from "../../src/db.ts";
import type { Call } from "../fake.ts";

/** A one-order feature as hand-in makes it, which the foreman's script then runs. */
function seed(slug: string, script: (prompt: string) => Call[]) {
  model.scripts[slug] = script;
  withDb((db) => {
    const requestId = createRequest(db, { repo, text: "Add a feature." });
    const { orderId } = createOrder(db, {
      factory: "t", repo, slug, title: slug, goal: `Build both parts of ${slug}.`, direct: false, definitionHash: "",
    });
    setOneOrderFeature(db, orderId, requestId, { reviewer: "reviewer", verifier: "tester-fixer" });
  });
  const woken = churn(["wake", `t/${slug}`]);
  assert.equal(woken.status, 0, woken.stderr);
}

const done = (report: string) => `say ${report}\\nOUTCOME: done`;

/** The foreman as its role says, after it first tries to give the findings to an implementer. */
function foreman(files: string[], verdict: string, { tokens = 1000, repair = "" } = {}) {
  let tasks = 0;
  const add = (role: string, script: string): Call => {
    tasks++;
    return ["add_task", { role, brief: `Do it.\n\nstub:\n${script}` }];
  };
  const start = (task: number): Call => ["start_attempt", { task }];
  return (prompt: string): Call[] => {
    if (prompt.includes("a new work order")) return [add("planner", done("The plan has its steps.")), start(1)];
    if (prompt.includes("(planner) ended.")) {
      return [...files.map((file) => add("implementer", `write ${file} yes\nusage ${tokens}\n${done("Did it.")}`)), start(2)];
    }
    const step = Number(/\/implementer\/(\d+) of task/.exec(prompt)?.[1]);
    if (step < files.length) return [start(step + 2)];
    if (step) return [add("reviewer", `say Finding: ${files[0]} is wrong.\\nOUTCOME: ${verdict}`), start(tasks)];
    if (prompt.includes("(reviewer) ended.")) {
      return [
        ["add_task", { role: "implementer", brief: "Fix it." }],
        add("tester-fixer", `${repair}\n${done("Fixed.")}`),
        start(tasks),
      ];
    }
    return prompt.includes("(tester-fixer) ended.") ? [["merge", {}]] : [];
  };
}

const record = (attemptId: string) => {
  const [row] = rows(`SELECT run_dir FROM attempts WHERE attempt_id = '${attemptId}'`);
  return JSON.parse(readFileSync(join(row!.run_dir!, "attempt.json"), "utf8"));
};
const results = (slug: string) => rows(`SELECT result FROM decisions JOIN events USING (event_id)
  WHERE order_id = 't/${slug}'`).map((row) => row.result);

test("one cold review of the whole change goes to the warm tester-fixer, and the full gate lands it", options, async () => {
  seed("both", foreman(["a1", "a2"], "changes_requested", { repair: "write a1 fixed" }));
  await merged("both");
  assert.deepEqual(rolesOf("both"), ["planner", "implementer", "implementer", "reviewer", "tester-fixer"]);

  const review = briefOf("both/reviewer/1");
  assert.match(review, /Build both parts of both\./);
  assert.match(review, /\+\+\+ b\/a1[\s\S]+\+\+\+ b\/a2/);
  assert.match(review, /OUTCOME: too_large/);
  assert.equal(record("both/reviewer/1").resumes, undefined);
  assert.equal(record("both/implementer/2").resumes, "both/implementer/1");

  const verifier = record("both/tester-fixer/1");
  assert.equal(verifier.resumes, "both/implementer/2");
  assert.equal(verifier.transcriptPath, record("both/implementer/1").transcriptPath);
  assert.equal(verifier.testLine, true);
  const brief = briefOf("both/tester-fixer/1");
  assert.match(brief, /## The review of the whole change[\s\S]+Finding: a1 is wrong\./);
  assert.doesNotMatch(brief, /The review asked for changes/);
  assert.ok(results("both").some((result) => result!.includes("its findings go there")));

  const landed = orderOf("both").merged_commit!;
  assert.deepEqual(testProofs("both"), [{ commit_sha: landed, passed: 1 }]);
  // The tester-fixer proved the typecheck on that commit before the gate did.
  const gate = ledgerLines().filter((line) => line.commit === landed && line.edge === "end").slice(-3);
  assert.deepEqual(gate.map((line) => line.check), ["install", "typecheck", "test"]);
});

test("findings that do not fit one task block the order for the owner", options, async () => {
  seed("large", foreman(["b1"], "too_large"));
  await blocked("large");
  assert.match(orderOf("large").reason!, /do not fit one task[\s\S]+Finding: b1 is wrong\./);
  assert.deepEqual(rolesOf("large"), ["planner", "implementer", "reviewer"]);
  assert.notEqual(churn(["merge", "t/large"]).status, 0);
});

test("a session near its window is not resumed, and an approval goes to the tester-fixer too", options, async () => {
  seed("full", foreman(["c1"], "approve", { tokens: 180_000 }));
  await merged("full");
  assert.deepEqual(rolesOf("full"), ["planner", "implementer", "reviewer", "tester-fixer"]);
  assert.equal(record("full/tester-fixer/1").resumes, undefined);
  assert.match(briefOf("full/tester-fixer/1"), /The reviewer approved the change\./);
});

test("a protected path is asked of the owner once, at the final landing", options, async () => {
  seed("guarded", foreman(["guard-d", "d2"], "approve"));
  await blocked("guarded");
  assert.match(orderOf("guarded").reason!, /changes protected paths guard-d; only the owner merges it/);
  assert.deepEqual(rolesOf("guarded"), ["planner", "implementer", "implementer", "reviewer", "tester-fixer"]);
  assert.deepEqual(testProofs("guarded"), []);
  const asked = churn(["merge", "t/guarded"]);
  assert.equal(asked.status, 0, asked.stderr);
  await until(() => orderOf("guarded").state === "merged", "guarded to merge");
  await merged("guarded");
  assert.equal(testProofs("guarded").length, 1);
});
