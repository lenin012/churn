// A whole feature from hand-in to the default branch: the stand-in foreman against a fake model, which answers only it.
import { git, repo, root, churn, until } from "../env.ts";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  attemptsOf, blocked, briefOf, commitOnMain, deliver, enroll, flaky, holdLine, inLine, mainHead, merged, mergeFailures,
  model, needing, options, orderOf, repairing, rolesOf, slice,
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

test("a check that keeps failing blocks the landing at the limit, and main stays", options, async () => {
  const landing = "land-a-hopeless-feature";
  model.scripts["hope-one"] = deliver("hope-one", ["approve"]);
  model.scripts[landing] = repairing();
  await needing("hope", async (main) => {
    await enroll("A hopeless feature", [slice("s1", "hope-one", [])], "", "", "");
    await blocked(landing);

    assert.match(orderOf(landing).reason!, /^merge: test failed on [0-9a-f]{7}$/);
    assert.equal(mergeFailures(landing).length, 2);
    assert.deepEqual(rolesOf(landing), ["tester-fixer", "tester-fixer", "tester-fixer"]);
    assert.equal(mainHead(), main);
  });
});

test("a standalone order gets a tester-fixer only after a failure, and a review only after its change", options, async () => {
  const order = (slug: string, repair?: string) => {
    model.scripts[slug] = deliver(slug, ["approve", "approve"], repair);
    const goal = join(root, `${slug}.goal`);
    writeFileSync(goal, "The goal.\n");
    const made = churn(["order", "--title", slug, "--goal-file", goal, "--direct"]);
    assert.equal(made.status, 0, made.stderr);
  };

  order("alone-clean");
  await merged("alone-clean");
  assert.deepEqual(rolesOf("alone-clean"), ["implementer", "reviewer"]);
  assert.deepEqual(mergeFailures("alone-clean"), []);

  await needing("patched", async () => {
    order("alone-changed", "write patched yes");
    await merged("alone-changed");
  });
  assert.deepEqual(rolesOf("alone-changed"), ["implementer", "reviewer", "tester-fixer", "reviewer"]);
  assert.equal(mergeFailures("alone-changed").length, 1);

  writeFileSync(flaky, "");
  order("alone-unchanged");
  await merged("alone-unchanged");
  assert.deepEqual(rolesOf("alone-unchanged"), ["implementer", "reviewer", "tester-fixer"]);
  assert.equal(mergeFailures("alone-unchanged").length, 1);
});
