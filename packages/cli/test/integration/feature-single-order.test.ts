import { briefOf, merged, model, options, rolesOf, rows, withDb } from "../feature-landing-env.ts";
import { git, repo, churn } from "../env.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { handInDraft } from "../../src/curate.ts";
import { createRequest, finishRequest } from "../../src/db.ts";
import type { FeatureDraft } from "../../src/draft.ts";
import { pathsOfRequest } from "../../src/state.ts";
import type { Call } from "../fake.ts";

const part = (id: string, file: string, after: string[]): FeatureDraft["slices"][number] => ({
  id, title: `Write ${file}`, kind: "feat", change: `Change ${file}.`, outcome: `${file} holds.`,
  proof: { check: "inspect", where: file, shows: `${file} is written.` }, touches: [], adds: [file], after,
});
const feature: FeatureDraft = {
  title: "Both parts",
  need: "Both parts are missing.",
  evidence: [],
  decisions: { follows: [], needs_adr: null },
  assumptions: [],
  decided: [],
  slices: [part("s1", "one", []), part("s2", "two", ["s1"])],
};

const done = (report: string) => `say ${report}\\nOUTCOME: done`;
const task = (role: string, script: string): Call => ["add_task", { role, brief: `Do it.\n\nstub:\n${script}` }];
const start = (n: number): Call => ["start_attempt", { task: n }];

model.scripts["both-parts"] = (prompt) => {
  if (prompt.includes("a new work order")) return [task("planner", `usage 1000\n${done("1. one. 2. two.")}`), start(1)];
  if (prompt.includes("(planner) ended.")) {
    return [...["one", "two"].map((file) => task("implementer", `write ${file} yes\nusage 1000\n${done(`Did it.\\nCOMMIT: feat: write ${file}`)}`)), start(2)];
  }
  if (prompt.includes("/implementer/1 of task")) return [start(3)];
  if (prompt.includes("/implementer/2 of task")) return [task("reviewer", "say OUTCOME: approve"), start(4)];
  if (prompt.includes("(reviewer) ended.")) return [task("tester-fixer", done("Verified.")), start(5)];
  return prompt.includes("(tester-fixer) ended.") ? [["merge", {}]] : [];
};

test("a new feature is one work order with one plan, one implementer session, one review and one tester-fixer", options, async () => {
  const requestId = withDb((db) => {
    const id = createRequest(db, { repo, text: "Add a feature." });
    finishRequest(db, id, { kind: "feature", feature });
    return id;
  });
  const handedIn = churn(["curate", "hand-in", requestId]);
  assert.equal(handedIn.status, 0, handedIn.stderr);
  assert.deepEqual(JSON.parse(handedIn.stdout).orders, [{ order: "t/both-parts", slug: "both-parts" }]);
  assert.deepEqual(rows("SELECT order_id FROM orders"), [{ order_id: "t/both-parts" }]);
  assert.deepEqual(rows("SELECT * FROM features"), []);
  assert.deepEqual(rows("SELECT order_id, request_id, reviewer, verifier FROM one_order_features"), [
    { order_id: "t/both-parts", request_id: requestId, reviewer: "reviewer", verifier: "tester-fixer" },
  ]);
  assert.deepEqual(rows("SELECT order_id, request_id FROM request_orders"), [
    { order_id: "t/both-parts", request_id: requestId },
  ]);
  await merged("both-parts");

  assert.deepEqual(rolesOf("both-parts"), ["planner", "implementer", "implementer", "reviewer", "tester-fixer"]);
  // The one planner has the whole draft.
  const planned = briefOf("both-parts/planner/1");
  for (const text of ["Both parts are missing.", "Change one.", "Change two."]) assert.ok(planned.includes(text), text);

  const records = rows("SELECT attempt_id, run_dir, session_id FROM attempts ORDER BY rowid")
    .map((row) => ({ ...JSON.parse(readFileSync(join(row.run_dir!, "attempt.json"), "utf8")), session: row.session_id }));
  const [, first, second, , verifier] = records;
  assert.equal(second.session, first.session);
  assert.equal(second.worktree, first.worktree);
  assert.notEqual(verifier.session, first.session);
  assert.equal(verifier.resumes, undefined);
  assert.deepEqual(records.map((record) => record.limits.diffLines), [undefined, 1200, 1200, undefined, undefined]);
  assert.notEqual(second.base, first.base);
  const secondHead = rows("SELECT head_commit FROM attempts WHERE attempt_id = 'both-parts/implementer/2'")[0]!.head_commit;
  assert.deepEqual(git(repo, "log", "--reverse", "--format=%s", `${first.base}..${secondHead}`).split("\n"),
    ["feat: write one", "feat: write two"]);

  const timing = churn(["timing", "t/both-parts", "--json"]);
  assert.equal(timing.status, 0, timing.stderr);
  const [measured] = JSON.parse(timing.stdout).timings;
  assert.deepEqual(
    [measured.id, measured.kind, measured.title, measured.orders, measured.changedLines, measured.firstPass],
    [requestId, "feature", "Both parts", ["t/both-parts"], 2, true],
  );
  const counts = Object.entries(measured.roles as Record<string, { runs: number; sessions: number }>)
    .map(([role, { runs, sessions }]) => [role, runs, sessions]);
  assert.deepEqual(counts, [["planner", 1, 1], ["implementer", 2, 1], ["reviewer", 1, 1], ["tester-fixer", 1, 1]]);
  assert.equal(git(repo, "show", "main:two"), "yes");
});
