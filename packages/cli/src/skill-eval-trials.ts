import type { Role } from "@churn/contracts";
import type { Scenario, SkillPlacement } from "./skill-eval-input.ts";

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
