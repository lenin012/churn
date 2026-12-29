import assert from "node:assert/strict";
import { test } from "node:test";
import { diffSection, featureSections } from "../../src/review.ts";

test("a feature verifier is given the draft, each slice and the change section, with no patch of its own", () => {
  const proof = { check: "test" as const, where: "a.test.ts", shows: "it adds" };
  const sections = featureSections({
    brief: {
      need: "Adding.",
      decisions: { follows: ["0001"], needs_adr: null },
      assumptions: [{ field: "need", text: "Integers only.", kind: "choice" as never }],
      slices: [{ id: "s1", title: "Add", change: "Add two.", outcome: "Sums.", proof, after: [] }],
      settled: ["## The owner's decisions\n\nUse integers."],
    },
    slices: [{ sliceId: "s1", landingCommit: "abc123", report: "Did the adding.\n" }],
    change: { changedFiles: "- `a.ts`: +1 -0" },
  });

  assert.equal(sections.need, "Adding.");
  assert.equal(sections.settled, "## The owner's decisions\n\nUse integers.");
  assert.ok(sections.decisions!.includes('"0001"'), sections.decisions);
  assert.ok(sections.assumptions!.includes("Integers only."), sections.assumptions);
  for (const part of [
    "### s1: Add", "Change: Add two.", "Outcome: Sums.", "Proof (test, a.test.ts): it adds", "Landing commit: abc123",
    "Did the adding.",
  ]) {
    assert.ok(sections.slices!.includes(part), part);
  }
  assert.equal(sections.changedFiles, "- `a.ts`: +1 -0");
  assert.equal(sections.diff, undefined);
  assert.doesNotMatch(Object.values(sections).join("\n"), /```diff/);
});

test("the whole diff stays inside a longer fence", () => {
  const section = diffSection("feature", "main", "+```\n");
  assert.match(section, /^The whole feature against `main`\./);
  assert.ok(section.endsWith("````diff\n+```\n````"), section);
});
