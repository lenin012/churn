import { test } from "node:test";
import { strict as assert } from "node:assert";
import { assessSkillTrials } from "../../src/skill-eval-assessment.ts";
import type { TrialLedger } from "../../src/skill-eval-trials.ts";

test("numeric assessment preserves incomplete observations and compares observed ranges", () => {
  const scenario = { id: "one", title: "One", kind: "fits", brief: "", commit: "", checks: {} };
  const trials = ["with", "with", "without", "without", "with"].map((arm) => ({ scenario, arm, review: true }));
  const entry = (elapsed: number, lines: number, priced: boolean) => ({
    trial: { status: "complete", measurements: { run: { elapsedMs: elapsed, changedLines: lines, usage: null,
      price: priced ? { usd: { input: 1, cacheRead: 0, cacheCreation: 0, output: 0 } } : { unpriced: "no model" } } } },
    review: null,
  });
  const ledger = { plan: { trials }, entries: [entry(1, 2, true), entry(3, 4, false), entry(5, 4, true),
    entry(7, 8, true), { trial: { status: "interrupted" }, review: null }] } as unknown as TrialLedger;
  const assessment = assessSkillTrials(ledger).scenarios[0]!;
  const elapsed = assessment.measures.find((measure) => measure.name === "elapsedMs")!;
  assert.equal(elapsed.arms.with.median, 2);
  assert.equal(elapsed.medianDifference, -4);
  assert.equal(elapsed.result, "better");
  assert.deepEqual([elapsed.arms.with.planned, elapsed.arms.with.ran, elapsed.arms.with.unmeasured], [3, 2, 1]);
  const lines = assessment.measures.find((measure) => measure.name === "changedLines")!;
  assert.equal(lines.result, "no measurable difference");
  const price = assessment.measures.find((measure) => measure.name === "trialListPriceUsd")!;
  assert.deepEqual(price.arms.with.observations[1], { unpriced: "no model" });
  assert.equal(price.result, "no measurable difference");
  const review = assessment.measures.find((measure) => measure.name === "reviewFindings")!;
  assert.equal(review.medianDifference, null);
  assert.match(review.reason, /missing/);
  ledger.entries[2] = entry(3, 4, true) as unknown as TrialLedger["entries"][number];
  assert.match(assessSkillTrials(ledger).scenarios[0]!.measures[0]!.reason, /overlap or touch/);
});
