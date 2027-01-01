// A whole feature from hand-in to the default branch: the stand-in foreman against a fake model, which answers only it.
import { git, repo, root, churn, until } from "../env.ts";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  attemptsOf, briefOf, commitOnMain, deliver, enroll, flaky, holdLine, inLine, mainHead, merged, mergeFailures,
  model, options, orderOf, repairing, rolesOf, slice,
} from "../feature-landing-env.ts";

test("the tester-fixer resolves a conflict with main, and the feature lands", options, async () => {
  const landing = "land-a-clashing-feature";
  model.scripts["clash-one"] = deliver("clash-one", ["approve"]);
  model.scripts[landing] = repairing();
  const release = holdLine();
  try {
    await enroll("A clashing feature", [slice("s1", "clash-one", [])], "", "write clash-one both");
    await until(() => inLine() === 2, "the landing to wait");
    commitOnMain("clash-one", "main");
  } finally {
    release();
  }
  await merged(landing);

  assert.deepEqual(mergeFailures(landing), [{ cause: "conflict", files: ["clash-one"] }]);
  assert.match(briefOf(attemptsOf(landing)[1]!.attempt_id!), /## Resolve the conflict first[\s\S]*\n- clash-one\n/);
  assert.equal(mainHead(), orderOf(landing).merged_commit);
  assert.equal(git(repo, "show", "main:clash-one"), "both");
});

test("a standalone order gets a tester-fixer only after a failure, and a review only after its change", options, async () => {
  const order = (slug: string, repair?: string) => {
    model.scripts[slug] = deliver(slug, ["approve", "approve"], repair);
    const goal = join(root, `${slug}.goal`);
    writeFileSync(goal, "The goal.\n");
    const made = churn(["order", "--title", slug, "--goal-file", goal, "--direct"]);
    assert.equal(made.status, 0, made.stderr);
  };

  writeFileSync(flaky, "");
  order("alone-unchanged");
  await merged("alone-unchanged");
  assert.deepEqual(rolesOf("alone-unchanged"), ["implementer", "reviewer", "tester-fixer"]);
  assert.equal(mergeFailures("alone-unchanged").length, 1);
});
