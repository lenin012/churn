import { test } from "node:test";
import { strict as assert } from "node:assert";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { assessSkillTrials, renderSkillAssessmentJson, renderSkillAssessmentText, saveSkillAssessment } from "../../src/skill-eval-assessment.ts";
import type { TrialLedger } from "../../src/skill-eval-trials.ts";

test("declared check comparisons retain unavailable verdicts", () => {
  const scenario = { id: "fit", title: "Fit", kind: "fits", checks: { unit: {} } };
  const trial = (arm: string) => ({ scenario, arm, review: false });
  const entry = (verdict: string) => ({ trial: { status: "complete", measurements: { checks: [{ name: "unit", verdict }],
    run: { price: { unpriced: "missing" } } } }, review: null });
  const ledger = { plan: { trials: [trial("with"), trial("with"), trial("without")] },
    entries: [entry("passed"), entry("unknown"), entry("failed")] } as unknown as TrialLedger;
  const check = assessSkillTrials(ledger).scenarios[0]!.measures.find((measure) => measure.name === "check:unit")!;
  assert.equal(check.result, "better");
  assert.equal(check.arms.with.contributors, 1);
  assert.equal(check.arms.with.unmeasured, 1);
  assert.equal(check.arms.without.median, 0);
});

test("a check that did not run is unmeasured and says why", () => {
  const scenario = { id: "fit", title: "Fit", kind: "fits", checks: { unit: {} } };
  // A record from before the field has no reason.
  const entry = (more: object) => ({ trial: { status: "complete", measurements: {
    checks: [{ name: "unit", verdict: "unknown", ...more }], run: { price: { unpriced: "missing" } } } }, review: null });
  const ledger = { plan: { trials: [{ scenario, arm: "with", review: false }, { scenario, arm: "without", review: false }] },
    entries: [entry({ reason: "install failed" }), entry({})] } as unknown as TrialLedger;
  const assessment = assessSkillTrials(ledger);
  const check = assessment.scenarios[0]!.measures.find((measure) => measure.name === "check:unit")!;
  assert.deepEqual(check.arms.with.observations, [{ unknown: "install failed", notRun: true }]);
  assert.deepEqual(check.arms.without.observations, [{ unknown: "check verdict unavailable" }]);
  assert.equal(check.arms.with.unmeasured, 1);
  const text = renderSkillAssessmentText(assessment);
  assert.match(text, /with observations: not run: install failed/);
  assert.match(text, /without observations: unknown: check verdict unavailable/);
});

test("assessment views are saved beside the recorded ledger", () => {
  const state = mkdtempSync(join(tmpdir(), "assessment-state-"));
  try {
    const ledgerPath = join(state, "trial.json");
    const ledger = { version: 1, plan: { trials: [{ scenario: { id: "fit", title: "Fit", kind: "fits" },
      arm: "with", review: false }] }, entries: [{ trial: { status: "interrupted" }, review: null }] } as unknown as TrialLedger;
    writeFileSync(ledgerPath, JSON.stringify(ledger));
    const paths = saveSkillAssessment(ledgerPath);
    const assessment = assessSkillTrials(ledger);
    assert.equal(dirname(paths.textPath), state);
    assert.equal(dirname(paths.jsonPath), state);
    assert.notEqual(paths.textPath, paths.jsonPath);
    assert.equal(readFileSync(paths.textPath, "utf8"), renderSkillAssessmentText(assessment));
    assert.equal(readFileSync(paths.jsonPath, "utf8"), renderSkillAssessmentJson(assessment));
    assert.deepEqual(JSON.parse(readFileSync(ledgerPath, "utf8")), ledger);
  } finally {
    rmSync(state, { recursive: true, force: true });
  }
});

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

test("text and JSON render the same recorded assessment and its limitations", () => {
  const scenario = { id: "fit", title: "Recorded fit", kind: "fits" };
  const trials = [{ scenario, arm: "with", review: true }, { scenario, arm: "without", review: false }];
  const run = (elapsedMs: number, price: unknown, outcome: string) => ({ elapsedMs, changedLines: 4, usage: null, price, outcome });
  const ledger = { plan: { trials }, entries: [
    { trial: { status: "complete", measurements: { run: run(2, { unpriced: "no model" }, "done"), skillUse: "used" } },
      review: { status: "complete", measurements: { run: run(3, { usd: { input: 1, output: 2 } }, "done"), findings: { total: 0, required: 0 } } } },
    { trial: { status: "complete", measurements: { run: run(5, { usd: { input: 4, output: 0 } }, "failed"), skillUse: "not_used" } }, review: null },
  ] } as unknown as TrialLedger;
  const assessment = assessSkillTrials(ledger);
  assert.deepEqual(JSON.parse(renderSkillAssessmentJson(assessment)), assessment);
  const text = renderSkillAssessmentText(assessment);
  assert.match(text, /Recorded fit \(fit; fits\)/);
  assert.match(text, /No control measured carrying cost/);
  assert.match(text, /not a bill; there is no overall score/);
  assert.match(text, /done: 1\/1 \(rate 1\)/);
  assert.match(text, /skill use: used 1, not used 0, unknown 0, inapplicable 0/);
  assert.match(text, /elapsedMs \(direction: lower\)/);
  assert.match(text, /with: planned 1, ran 1, unmeasured 0, contributors 1; min 2, median 2, max 2/);
  assert.match(text, /median difference \(with minus without\): -3; better: Observed ranges are strictly disjoint/);
  assert.match(text, /trialListPriceUsd/);
  assert.match(text, /unpriced: no model/);
  assert.match(text, /reviewerListPriceUsd/);
  assert.match(text, /without observations: inapplicable/);
  assert.match(text, /unknown: usage not fully recorded/);
  assert.match(text, /no measurable difference: Observed bounds are missing/);
});

test("categorical outcomes and skill evidence retain missing and inapplicable observations", () => {
  const fits = { id: "fits", title: "Fit", kind: "fits" };
  const control = { id: "control", title: "Control", kind: "control" };
  const trials = [
    { scenario: fits, arm: "with" }, { scenario: fits, arm: "with" },
    { scenario: fits, arm: "with" }, { scenario: fits, arm: "with" },
    { scenario: fits, arm: "without" }, { scenario: control, arm: "with" },
    { scenario: control, arm: "without" },
  ];
  const entry = (outcome: string | null, skillUse: string, elapsedMs: number | null) => ({
    trial: { status: "complete", measurements: { run: { outcome, elapsedMs, changedLines: null, usage: null,
      price: { unpriced: "missing" } }, skillUse } }, review: null,
  });
  const ledger = { plan: { trials }, entries: [entry("done", "used", 1), entry("failed", "not_used", 2),
    entry("needs_input", "unknown", 3), { trial: { status: "interrupted" }, review: null },
    entry(null, "not_used", 4), entry("done", "used", 5), entry("done", "not_used", null)] } as unknown as TrialLedger;
  const assessment = assessSkillTrials(ledger);
  const fit = assessment.scenarios[0]!;
  assert.equal(fit.kind, "fits");
  assert.deepEqual(fit.categories.with.outcomes, { planned: 4, missing: 1, rates: {
    done: { count: 1, denominator: 3, rate: 1 / 3 }, failed: { count: 1, denominator: 3, rate: 1 / 3 },
    needs_input: { count: 1, denominator: 3, rate: 1 / 3 },
  } });
  assert.deepEqual([fit.categories.with.skillUse.used, fit.categories.with.skillUse.notUsed,
    fit.categories.with.skillUse.unavailable, fit.categories.with.skillUse.inapplicable], [1, 1, 2, 0]);
  assert.equal(fit.categories.without.skillUse.inapplicable, 1);
  assert.equal(fit.categories.without.outcomes.rates.done.rate, null);
  assert.match(assessment.carryingCost, /No control measured/);
  assert.equal(assessment.scenarios[1]!.kind, "control");
  ledger.entries[6] = entry("done", "not_used", 6) as unknown as TrialLedger["entries"][number];
  assert.match(assessSkillTrials(ledger).carryingCost, /A control has/);
});
