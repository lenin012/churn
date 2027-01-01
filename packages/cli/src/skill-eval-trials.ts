import type { Role } from "@churn/contracts";
import type { Scenario, SkillPlacement } from "./skill-eval-input.ts";
import { randomUUID } from "node:crypto";
import { linkSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { savedScenariosPath } from "./skill-eval-input.ts";
import type { observeChecks, observeRun, observeReviewFindings, SkillUse } from "./skill-eval-observations.ts";

export interface PlannedTrial {
  scenario: Scenario;
  repeat: number;
  arm: "with" | "without";
  role: Role;
  review: boolean;
}

export interface TrialPlan {
  trials: PlannedTrial[];
  reviewOpportunities: number;
}

/** Snapshot the validated inputs before any trial can change the live definition. */
export function planSkillTrials(scenarios: Scenario[], placement: SkillPlacement, repeats: number): TrialPlan {
  if (!Number.isSafeInteger(repeats) || repeats < 1) throw new Error("repeats must be a positive integer");
  if (!placement.recipients.includes(placement.role.name)) throw new Error("selected role cannot receive the candidate skill");
  const role = structuredClone(placement.role);
  const candidate = structuredClone(placement.candidate);
  const index = role.skills.findIndex((skill) => skill.name === candidate.name);
  if (index < 0) throw new Error("candidate skill is absent from the selected role");
  role.skills[index] = candidate;
  const trials: PlannedTrial[] = [];
  for (const scenario of scenarios) {
    for (let repeat = 1; repeat <= repeats; repeat++) {
      for (const arm of ["with", "without"] as const) {
        const trialRole = structuredClone(role);
        if (arm === "without") trialRole.skills.splice(index, 1);
        trials.push({ scenario: structuredClone(scenario), repeat, arm, role: trialRole,
          review: role.permissions.access === "write" });
      }
    }
  }
  return { trials, reviewOpportunities: trials.filter((trial) => trial.review).length };
}

type RunMeasurement = ReturnType<typeof observeRun>;
export interface TrialMeasurements {
  run: RunMeasurement;
  skillUse: SkillUse;
  checks: Awaited<ReturnType<typeof observeChecks>>;
}
export interface ReviewMeasurements {
  run: RunMeasurement;
  findings: ReturnType<typeof observeReviewFindings>;
}
type Entry<T> = { status: "pending" } | { status: "complete"; measurements: T } |
  { status: "refused" | "interrupted" | "incomplete" };
export interface TrialLedger {
  version: 1;
  plan: TrialPlan;
  entries: { trial: Entry<TrialMeasurements>; review: Entry<ReviewMeasurements> | null }[];
}

/** A separate immutable identity for each evaluation, scoped to the project and candidate source. */
export function createTrialLedger(state: string, repo: string, skill: string, plan: TrialPlan): string {
  const scope = savedScenariosPath(state, repo, skill);
  const path = join(dirname(dirname(scope)), "trials", basename(scope, ".json"), `${randomUUID()}.json`);
  const ledger: TrialLedger = { version: 1, plan: structuredClone(plan), entries: plan.trials.map((trial) => ({
    trial: { status: "pending" }, review: trial.review ? { status: "pending" } : null,
  })) };
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, JSON.stringify(ledger, null, 2) + "\n", { flag: "wx", mode: 0o600 });
    linkSync(temporary, path);
  } finally {
    try { unlinkSync(temporary); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  }
  return path;
}

export function readTrialLedger(path: string): TrialLedger {
  return JSON.parse(readFileSync(path, "utf8")) as TrialLedger;
}

function copyRun(run: RunMeasurement): RunMeasurement {
  const price = "usd" in run.price ? { usd: {
    input: run.price.usd.input, cacheRead: run.price.usd.cacheRead,
    cacheCreation: run.price.usd.cacheCreation, output: run.price.usd.output,
  }, fiveMinuteRate: run.price.fiveMinuteRate, oneHourRate: run.price.oneHourRate } : { unpriced: run.price.unpriced };
  return { result: run.result, outcome: run.outcome, elapsedMs: run.elapsedMs, changedLines: run.changedLines,
    usage: run.usage && { provenance: run.usage.provenance, models: run.usage.models.map((model) => ({
      model: model.model, input: model.input, cacheRead: model.cacheRead,
      cacheCreation: model.cacheCreation, output: model.output,
    })) }, price };
}

/** Replace one pending entry under a per-ledger lock, publishing the whole record atomically. */
export function settleTrialEntry(path: string, index: number, kind: "trial", entry: Entry<TrialMeasurements>): void;
export function settleTrialEntry(path: string, index: number, kind: "review", entry: Entry<ReviewMeasurements>): void;
export function settleTrialEntry(path: string, index: number, kind: "trial" | "review",
  entry: Entry<TrialMeasurements> | Entry<ReviewMeasurements>): void {
  const lock = `${path}.lock`;
  writeFileSync(lock, "", { flag: "wx", mode: 0o600 });
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    const ledger = readTrialLedger(path);
    const row = ledger.entries[index];
    if (!Number.isSafeInteger(index) || !row || !row[kind] || row[kind].status !== "pending")
      throw new Error("ledger entry is not pending");
    if (entry.status === "pending") throw new Error("cannot settle an entry as pending");
    if (!["complete", "refused", "interrupted", "incomplete"].includes(entry.status)) throw new Error("invalid entry status");
    if (entry.status !== "complete") row[kind] = { status: entry.status };
    else if (kind === "trial") {
      const value = entry.measurements as TrialMeasurements;
      row.trial = { status: "complete", measurements: { run: copyRun(value.run), skillUse: value.skillUse,
        checks: value.checks.map((check) => ({ name: check.name, verdict: check.verdict,
          ...(check.timedOut === undefined ? {} : { timedOut: check.timedOut }) })) } };
    } else {
      const value = entry.measurements as ReviewMeasurements;
      row.review = { status: "complete", measurements: { run: copyRun(value.run), findings: value.findings &&
        { total: value.findings.total, required: value.findings.required } } };
    }
    writeFileSync(temporary, JSON.stringify(ledger, null, 2) + "\n", { flag: "wx", mode: 0o600 });
    renameSync(temporary, path);
  } finally {
    try { unlinkSync(temporary); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    unlinkSync(lock);
  }
}
