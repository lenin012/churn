import assert from "node:assert/strict";
import { test } from "node:test";
import { featureSections } from "../../src/review.ts";

test("a feature verifier is given the draft, each slice and the whole diff", () => {
  const proof = { check: "test" as const, where: "a.test.ts", shows: "it adds" };
  const text = featureSections({
    brief: {
      need: "Adding.",
      decisions: { follows: ["0001"], needs_adr: null },
      assumptions: [{ field: "need", text: "Integers only.", kind: "choice" as never }],
      slices: [{ id: "s1", title: "Add", change: "Add two.", outcome: "Sums.", proof, after: [] }],
      settled: ["## The owner's decisions\n\nUse integers."],
    },
    slices: [{ sliceId: "s1", landingCommit: "abc123", report: "Did the adding.\n" }],
    target: "main",
    diff: "+```\n",
  });

  for (const part of [
    "## The feature's need\n\nAdding.", "Use integers.", '"0001"', "Integers only.", "### s1: Add", "Change: Add two.",
    "Outcome: Sums.", "Proof (test, a.test.ts): it adds", "Landing commit: abc123", "Did the adding.",
    "against `main`", "````diff\n+```\n````",
  ]) {
    assert.ok(text.includes(part), part);
  }
});
