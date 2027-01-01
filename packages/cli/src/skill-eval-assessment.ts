import { writeFileSync } from "node:fs";
import { readTrialLedger, type TrialLedger, type TrialMeasurements, type ReviewMeasurements } from "./skill-eval-trials.ts";

/** `notRun` says that `unknown` holds why the check did not run. */
type Value = { value: number } | { unknown: string; notRun?: true } | { unpriced: string } | { inapplicable: true };
type Entry<T> = { status: string; measurements?: T } | null | undefined;
type Measure = {
  name: string; direction: "lower" | "higher" | "descriptive"; explanation: string;
  review?: boolean; read: (trial: TrialMeasurements | undefined, review: ReviewMeasurements | undefined) => Value;
};
const number = (value: number | null | undefined): Value =>
  typeof value === "number" && Number.isFinite(value) ? { value } : { unknown: "not recorded" };
const price = (run: TrialMeasurements["run"] | undefined): Value => {
  if (!run) return { unknown: "run not recorded" };
  if ("unpriced" in run.price) return { unpriced: run.price.unpriced };
  return number(Object.values(run.price.usd).reduce((sum, value) => sum + value, 0));
};
const measures: Measure[] = [
  { name: "elapsedMs", direction: "lower", explanation: "Less elapsed time is preferable.", read: (t) => number(t?.run.elapsedMs) },
  { name: "changedLines", direction: "descriptive", explanation: "Changed lines describe the result; neither direction is inherently better.", read: (t) => number(t?.run.changedLines) },
  ...(["input", "cacheRead", "cacheCreation", "output"] as const).map((field): Measure => ({
    name: `${field}Tokens`, direction: "descriptive", explanation: "Token counts describe usage; their direction alone does not establish quality.",
    read: (t) => {
      const models = t?.run.usage?.models;
      if (!models?.length || models.some((model) => model[field] == null)) return { unknown: "usage not fully recorded" };
      return number(models.reduce((sum, model) => sum + model[field]!, 0));
    },
  })),
  { name: "trialListPriceUsd", direction: "lower", explanation: "A lower trial API list-price equivalent is preferable; it is not a bill.", read: (t) => price(t?.run) },
  { name: "reviewerListPriceUsd", direction: "lower", explanation: "A lower reviewer API list-price equivalent is preferable; it is not a bill.", review: true, read: (_t, r) => price(r?.run) },
  { name: "reviewFindings", direction: "lower", explanation: "Fewer validated review findings are preferable.", review: true, read: (_t, r) => number(r?.findings?.total) },
  { name: "requiredReviewFindings", direction: "lower", explanation: "Fewer required review findings are preferable.", review: true, read: (_t, r) => number(r?.findings?.required) },
];

function measurements<T>(entry: Entry<T>): T | undefined {
  return entry && "measurements" in entry ? entry.measurements : undefined;
}

function summarize(values: Value[], ran: number) {
  const numbers = values.flatMap((value) => "value" in value ? [value.value] : []).sort((a, b) => a - b);
  const middle = Math.floor(numbers.length / 2);
  return {
    planned: values.length, ran, unmeasured: values.length - numbers.length, contributors: numbers.length,
    min: numbers[0] ?? null,
    median: numbers.length ? numbers.length % 2 ? numbers[middle]! : (numbers[middle - 1]! + numbers[middle]!) / 2 : null,
    max: numbers.at(-1) ?? null, observations: values,
  };
}

function categorical(ledger: TrialLedger, indices: number[], arm: "with" | "without") {
  const outcomes = indices.map((index) => measurements(ledger.entries[index]?.trial)?.run.outcome);
  const recorded = outcomes.filter((value) => value === "done" || value === "failed" || value === "needs_input");
  const rates = Object.fromEntries((["done", "failed", "needs_input"] as const).map((outcome) => {
    const count = recorded.filter((value) => value === outcome).length;
    return [outcome, { count, denominator: recorded.length, rate: recorded.length ? count / recorded.length : null }];
  })) as Record<"done" | "failed" | "needs_input", { count: number; denominator: number; rate: number | null }>;
  const evidence = indices.map((index) => arm === "without" ? "inapplicable" :
    measurements(ledger.entries[index]?.trial)?.skillUse ?? "unknown");
  return {
    outcomes: { planned: indices.length, missing: indices.length - recorded.length, rates },
    skillUse: { used: evidence.filter((value) => value === "used").length,
      notUsed: evidence.filter((value) => value === "not_used").length,
      unavailable: evidence.filter((value) => value === "unknown").length,
      inapplicable: evidence.filter((value) => value === "inapplicable").length,
      explanation: "Observed skill use is descriptive and does not establish quality." },
  };
}

/** Assess numeric observations in the saved ledger without treating missing values as zero. */
export function assessSkillTrials(ledger: TrialLedger) {
  const scenarios = [...new Map(ledger.plan.trials.map((trial) => [trial.scenario.id, trial.scenario])).values()];
  const controlMeasured = scenarios.some((scenario) => scenario.kind === "control" &&
    ["elapsedMs", "trialListPriceUsd"].some((name) => {
      const measure = measures.find((item) => item.name === name)!;
      return (["with", "without"] as const).every((arm) => ledger.plan.trials.some((trial, index) =>
        trial.scenario.id === scenario.id && trial.arm === arm &&
        "value" in measure.read(measurements(ledger.entries[index]?.trial), undefined)));
    }));
  return { carryingCost: controlMeasured ?
    "A control has elapsed time or trial list-price observations in both arms; these describe carrying cost." :
    "No control measured carrying cost in both arms (elapsed time or trial list-price equivalent).",
  scenarios: scenarios.map((scenario) => ({
    id: scenario.id, title: scenario.title, kind: scenario.kind,
    categories: Object.fromEntries((["with", "without"] as const).map((arm) => [arm, categorical(ledger,
      ledger.plan.trials.flatMap((trial, index) => trial.scenario.id === scenario.id && trial.arm === arm ? [index] : []), arm)])) as
      Record<"with" | "without", ReturnType<typeof categorical>>,
    measures: [...measures, ...Object.keys(scenario.checks ?? {}).map((name): Measure => ({
      name: `check:${name}`, direction: "higher", explanation: "A passing declared check is preferable (pass = 1, fail = 0).",
      read: (trial) => {
        const { verdict, reason } = trial?.checks.find((check) => check.name === name) ?? {};
        if (verdict === "unknown" && reason !== undefined) return { unknown: reason, notRun: true };
        return verdict === "passed" ? { value: 1 } : verdict === "failed" ? { value: 0 } : { unknown: "check verdict unavailable" };
      },
    }))].map((measure) => {
      const arms = Object.fromEntries((["with", "without"] as const).map((arm) => {
        const indices = ledger.plan.trials.flatMap((trial, index) => trial.scenario.id === scenario.id && trial.arm === arm ? [index] : []);
        const values = indices.map((index): Value => {
          const row = ledger.entries[index];
          if (measure.review && !ledger.plan.trials[index]!.review) return { inapplicable: true };
          return measure.read(measurements(row?.trial), measurements(row?.review));
        });
        const ran = indices.filter((index) => {
          const row = ledger.entries[index];
          return measure.review ? !!measurements(row?.review) : !!measurements(row?.trial);
        }).length;
        return [arm, summarize(values, ran)];
      })) as Record<"with" | "without", ReturnType<typeof summarize>>;
      const a = arms.with, b = arms.without;
      const difference = a.median === null || b.median === null ? null : a.median - b.median;
      let result: "better" | "worse" | "no measurable difference" = "no measurable difference";
      let reason: string;
      if (measure.direction === "descriptive") reason = "This measure is descriptive.";
      else if (a.min === null || a.max === null || b.min === null || b.max === null) reason = "Observed bounds are missing.";
      else if (a.min <= b.max && b.min <= a.max) reason = "Observed ranges overlap or touch.";
      else {
        const lower = a.max < b.min;
        result = (measure.direction === "lower" ? lower : !lower) ? "better" : "worse";
        reason = "Observed ranges are strictly disjoint.";
      }
      return { name: measure.name, direction: measure.direction, explanation: measure.explanation, arms, medianDifference: difference, result, reason };
    }),
  })) };
}

export type SkillTrialAssessment = ReturnType<typeof assessSkillTrials>;

/** Render the assessment without recalculating any comparisons. */
export function renderSkillAssessmentJson(assessment: SkillTrialAssessment): string {
  return JSON.stringify(assessment, null, 2) + "\n";
}

/** Render the same assessment for a reader, including unavailable observations. */
export function renderSkillAssessmentText(assessment: SkillTrialAssessment): string {
  const lines = ["Skill evaluation assessment", "Local API list-price equivalents are not a bill; there is no overall score.",
    assessment.carryingCost];
  const display = (value: number | null) => value === null ? "unknown" : String(value);
  for (const scenario of assessment.scenarios) {
    lines.push("", `${scenario.title} (${scenario.id}; ${scenario.kind})`);
    for (const arm of ["with", "without"] as const) {
      const { outcomes, skillUse } = scenario.categories[arm];
      lines.push(`  ${arm} skill: outcomes planned ${outcomes.planned}, missing ${outcomes.missing}`);
      for (const outcome of ["done", "failed", "needs_input"] as const) {
        const rate = outcomes.rates[outcome];
        lines.push(`    ${outcome}: ${rate.count}/${rate.denominator} (rate ${display(rate.rate)})`);
      }
      lines.push(`    skill use: used ${skillUse.used}, not used ${skillUse.notUsed}, unknown ${skillUse.unavailable}, inapplicable ${skillUse.inapplicable}. ${skillUse.explanation}`);
    }
    for (const measure of scenario.measures) {
      lines.push(`  ${measure.name} (direction: ${measure.direction}): ${measure.explanation}`);
      for (const arm of ["with", "without"] as const) {
        const summary = measure.arms[arm];
        const observations = summary.observations.map((value) => "value" in value ? String(value.value) :
          "unknown" in value ? `${value.notRun ? "not run" : "unknown"}: ${value.unknown}` :"unpriced" in value ? `unpriced: ${value.unpriced}` : "inapplicable");
        lines.push(`    ${arm}: planned ${summary.planned}, ran ${summary.ran}, unmeasured ${summary.unmeasured}, contributors ${summary.contributors}; min ${display(summary.min)}, median ${display(summary.median)}, max ${display(summary.max)}`);
        lines.push(`    ${arm} observations: ${observations.length ? observations.join("; ") : "none"}`);
      }
      lines.push(`    median difference (with minus without): ${display(measure.medianDifference)}; ${measure.result}: ${measure.reason}`);
    }
  }
  return lines.join("\n") + "\n";
}

/** Save both views beside their ledger for later reading. */
export function saveSkillAssessment(ledgerPath: string): { textPath: string; jsonPath: string } {
  const assessment = assessSkillTrials(readTrialLedger(ledgerPath));
  const textPath = `${ledgerPath}.assessment.txt`;
  const jsonPath = `${ledgerPath}.assessment.json`;
  writeFileSync(textPath, renderSkillAssessmentText(assessment), { mode: 0o600 });
  writeFileSync(jsonPath, renderSkillAssessmentJson(assessment), { mode: 0o600 });
  return { textPath, jsonPath };
}
