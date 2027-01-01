import type { Role } from "@churn/contracts";
import { renderBrief } from "@churn/journal";
import type { Scenario, SkillPlacement } from "./skill-eval-input.ts";
import { randomUUID } from "node:crypto";
import { linkSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { savedScenariosPath } from "./skill-eval-input.ts";
import type { observeChecks, observeRun, observeReviewFindings, SkillUse } from "./skill-eval-observations.ts";
import { observeChecks as checksFor, observeRun as measurementFor, observeSkillUse, observeReviewFindings as findingsFor, prepareReviewInput } from "./skill-eval-observations.ts";
import { startFailure } from "./attempt.ts";
import { runIsolatedRole } from "./isolated-role-run.ts";
import { reviewRole } from "./review.ts";
import type { Factory } from "./start.ts";
import type { PriceCard } from "./list-price.ts";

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
        if (arm === "without") {
          if (placement.baselineSkill) trialRole.skills[index] = structuredClone(placement.baselineSkill);
          else trialRole.skills.splice(index, 1);
        }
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
  { status: "incomplete"; measurements?: T } | { status: "refused" | "interrupted" };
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
    if (entry.status !== "complete" && !(entry.status === "incomplete" && entry.measurements)) row[kind] = { status: entry.status };
    else if (kind === "trial") {
      const value = (entry as { measurements: TrialMeasurements }).measurements;
      row.trial = { status: entry.status as "complete" | "incomplete", measurements: { run: copyRun(value.run), skillUse: value.skillUse,
        checks: value.checks.map((check) => ({ name: check.name, verdict: check.verdict,
          ...(check.timedOut === undefined ? {} : { timedOut: check.timedOut }),
          ...(check.reason === undefined ? {} : { reason: check.reason }) })) } };
    } else {
      const value = (entry as { measurements: ReviewMeasurements }).measurements;
      row.review = { status: entry.status as "complete" | "incomplete", measurements: { run: copyRun(value.run), findings: value.findings &&
        { total: value.findings.total, required: value.findings.required } } };
    }
    writeFileSync(temporary, JSON.stringify(ledger, null, 2) + "\n", { flag: "wx", mode: 0o600 });
    renameSync(temporary, path);
  } finally {
    try { unlinkSync(temporary); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    unlinkSync(lock);
  }
}

/** A cleanup failure is listed after the failure of the run, which is the one to name. */
const failureReason = (error: unknown) =>
  startFailure((error instanceof AggregateError ? error.errors[0] : error) as Error);

/** Execute the persisted opportunities once, keeping each result scoped to its live checkout. */
export async function executeSkillTrials(options: {
  path: string; factory: Factory; repo: string; candidate: string; card: PriceCard; signal?: AbortSignal;
  run?: typeof runIsolatedRole;
  checks?: typeof checksFor;
  skillUse?: typeof observeSkillUse;
  /** Told why a trial was refused or a review failed. Not stdout, which may hold the JSON result. */
  report?: (line: string) => void;
}): Promise<void> {
  const { path, factory, repo, candidate, card, signal, report = console.error } = options;
  const ledger = readTrialLedger(path);
  // Before any trial, so that no trial's work can change what installs for its checks.
  const install = structuredClone(factory.definition.checks.install);
  for (const [index, trial] of ledger.plan.trials.entries()) {
    if (ledger.entries[index]!.trial.status !== "pending") continue;
    if (signal?.aborted) {
      settleTrialEntry(path, index, "trial", { status: "interrupted" });
      if (trial.review) settleTrialEntry(path, index, "review", { status: "interrupted" });
      continue;
    }
    let consumed = false;
    let launched = false;
    const tell = (what: string, reason: string) => report(
      `skill-eval: scenario ${trial.scenario.id}, arm ${trial.arm}, repeat ${trial.repeat} ${what}: ${reason.replace(/\s*\n\s*/g, " ")}`);
    try {
      await (options.run ?? runIsolatedRole)({ factory, repo, commit: trial.scenario.commit, role: trial.role,
        checks: trial.scenario.checks,
        brief: renderBrief({ attemptId: `${trial.role.name}/${trial.repeat}`, sections: { assignment: trial.scenario.brief } }), signal,
        launched: () => { launched = true; },
        consume: async (settled, checkout) => {
          consumed = true;
          const run = measurementFor(settled, trial.role.harness.type, card);
          // A worker whose process started was not refused, whatever was seen of it.
          const unseen = settled.result === "not_started";
          if (unseen && !launched) {
            tell("refused", settled.notStarted ?? "the agent did not start");
            settleTrialEntry(path, index, "trial", { status: "refused" });
            if (trial.review) settleTrialEntry(path, index, "review", { status: "incomplete" });
            return;
          }
          let incomplete = settled.result !== "reported";
          let skillUse: SkillUse = "unknown";
          let checks: TrialMeasurements["checks"] = [];
          // An unseen turn gets no reviewer: an approval of its diff would read as zero findings.
          const reviewInput = trial.review && !unseen ?
            prepareReviewInput(trial.scenario.brief, checkout.worktree, trial.scenario.commit) : undefined;
          try { skillUse = await (options.skillUse ?? observeSkillUse)(trial.role.harness.type, checkout.transcriptPath,
            { name: candidate, deliveredPath: join(checkout.runDir, "skills", candidate, "SKILL.md") }, checkout.transcriptOffset); }
          catch { incomplete = true; }
          try { checks = await (options.checks ?? checksFor)(trial.scenario, checkout.worktree, checkout.runDir,
            factory.config, { account: factory.definition.account, secrets: trial.role.secrets }, install); }
          catch { incomplete = true; checks = Object.keys(trial.scenario.checks).map((name) => ({ name, verdict: "unknown" })); }
          settleTrialEntry(path, index, "trial", { status: incomplete ? "incomplete" : "complete", measurements: { run, skillUse, checks } });
          if (trial.review) {
            let review: Entry<ReviewMeasurements> = { status: "incomplete" };
            try {
              const input = reviewInput;
              const name = reviewRole(factory.definition);
              const selected = name && factory.definition.roles[name];
              if (input?.available && selected) {
                const role = structuredClone(selected);
                role.permissions.access = "read";
                review = await (options.run ?? runIsolatedRole)({ factory, repo, commit: trial.scenario.commit, role,
                  brief: input.brief, reviewPatch: input.patch, signal, consume: async (result) => {
                    const findings = findingsFor(true, result);
                    return { status: findings ? "complete" : "incomplete",
                      measurements: { run: measurementFor(result, role.harness.type, card), findings } };
                  } });
              }
            } catch (error) {
              review = { status: signal?.aborted ? "interrupted" : "incomplete" };
              if (!signal?.aborted) tell("review incomplete", failureReason(error));
            }
            settleTrialEntry(path, index, "review", review);
          }
        },
      });
    } catch (error) {
      const current = readTrialLedger(path).entries[index]!;
      const interrupted = signal?.aborted || error instanceof Error && error.message === "isolated run cancelled";
      const status = interrupted ? "interrupted" : consumed || launched ? "incomplete" : "refused";
      if (current.trial.status === "pending") {
        if (status === "refused") tell("refused", failureReason(error));
        settleTrialEntry(path, index, "trial", { status });
      }
      if (current.review?.status === "pending") settleTrialEntry(path, index, "review", { status: interrupted ? "interrupted" : "incomplete" });
    }
  }
}
