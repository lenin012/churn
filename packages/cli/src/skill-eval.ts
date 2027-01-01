import { parseArgs } from "node:util";
import { join } from "node:path";
import { statePaths } from "@churn/journal";
import { declaredChecks } from "@churn/definition";
import { loadScenarios, parseScenarios, previewSkillDelivery, resolveSkillEvalInput, saveScenarios } from "./skill-eval-input.ts";
import { runIsolatedRole } from "./isolated-role-run.ts";
import { resolveCommit } from "./release-prepare.ts";
import { assertOwnerSwitches } from "./worker-harness.ts";
import { reviewRole } from "./review.ts";
import { unswitchedReason } from "./worker-allowance.ts";
import { configuredCard } from "./list-price.ts";
import { createTrialLedger, executeSkillTrials, planSkillTrials, readTrialLedger } from "./skill-eval-trials.ts";
import { assessSkillTrials, renderSkillAssessmentText, saveSkillAssessment } from "./skill-eval-assessment.ts";

export interface SkillEvalArgs {
  skill: string;
  repo: string;
  role: string;
  scenarios: number;
  repeats: number;
  yes: boolean;
  json: boolean;
  writeScenarios: boolean;
}

/** Parse arguments after `skill-eval` without accessing the repository or starting work. */
export function parseSkillEvalArgs(args: string[]): SkillEvalArgs {
  const { values, positionals, tokens } = parseArgs({
    args, allowPositionals: true, tokens: true,
    options: {
      repo: { type: "string" }, role: { type: "string" },
      scenarios: { type: "string" }, repeats: { type: "string" },
      yes: { type: "boolean" }, json: { type: "boolean" },
      "write-scenarios": { type: "boolean" },
    },
  });
  const names = tokens.flatMap((token) => token.kind === "option" ? [token.name] : []);
  if (new Set(names).size !== names.length) throw new Error("duplicate skill-eval option");
  if (positionals.length !== 1 || !positionals[0]?.trim() || !values.repo?.trim() ||
    (values.role !== undefined && !values.role.trim())) throw new Error("usage: churn skill-eval <skill folder> --repo <path>");
  const count = (value: string | undefined, fallback: number, name: string) => {
    if (value === undefined) return fallback;
    const result = Number(value);
    if (!/^[0-9]+$/.test(value) || !Number.isSafeInteger(result) || result < 1)
      throw new Error(`invalid --${name}: expected a positive integer`);
    return result;
  };
  const scenarios = count(values.scenarios, 3, "scenarios");
  const repeats = count(values.repeats, 2, "repeats");
  if (values.yes && values["write-scenarios"]) throw new Error("--yes and --write-scenarios are mutually exclusive");
  if (values["write-scenarios"] && scenarios < 2) throw new Error("--write-scenarios needs at least two scenarios for fits and control");
  return {
    skill: positionals[0], repo: values.repo, role: values.role ?? "implementer", scenarios, repeats,
    yes: values.yes ?? false, json: values.json ?? false, writeScenarios: values["write-scenarios"] ?? false,
  };
}

/** Route one invocation after validating its complete argument shape. */
export async function dispatchSkillEval(argv: string[], boundaries: {
  preview?: typeof previewSkillEval;
  run?: typeof runSkillEval;
  write?: typeof writeSkillEvalScenarios;
  print?: (line: string) => void;
  planOutput?: (line: string) => void;
} = {}): Promise<void> {
  const args = parseSkillEvalArgs(argv);
  const print = boundaries.print ?? console.log;
  if (args.yes) {
    await (boundaries.run ?? runSkillEval)(args, { print, planOutput: boundaries.planOutput });
  } else if (args.writeScenarios) {
    if (args.json) {
      const lines: string[] = [];
      const path = await (boundaries.write ?? writeSkillEvalScenarios)(args, { print: (line) => {
        lines.push(line);
        (boundaries.planOutput ?? console.error)(line);
      } });
      print(JSON.stringify({ preview: lines.at(-1), path }));
    } else await (boundaries.write ?? writeSkillEvalScenarios)(args, { print });
  } else {
    const preview = await (boundaries.preview ?? previewSkillEval)(args);
    const rendered = renderSkillEvalPreview(preview);
    print(args.json ? JSON.stringify({ preview: rendered }) : rendered);
  }
}

/** Resolve the complete preview before a consented phase starts any work. */
export async function previewSkillEval(args: SkillEvalArgs, boundaries: {
  resolve?: typeof resolveSkillEvalInput;
  scenarios?: typeof loadScenarios;
  state?: string;
} = {}) {
  const input = await (boundaries.resolve ?? resolveSkillEvalInput)(args.repo, args.skill, args.role);
  const state = boundaries.state ?? statePaths(process.env, input.factory.definition.id).root;
  const delivery = previewSkillDelivery(input.factory, input, join(state, "skill-eval", "preview-run"));
  const scenarios = await (boundaries.scenarios ?? loadScenarios)(state, args.skill, input.repo, input.factory.definition);
  const trials = scenarios === undefined ? 0 : scenarios.length * 2 * args.repeats;
  if (!Number.isSafeInteger(trials)) throw new Error("trial count exceeds the safe integer limit");
  const reviews = input.role.permissions.access === "write" ? trials : 0;
  const reviewer = input.factory.definition.stages ? reviewRole(input.factory.definition) : undefined;
  const blocker = input.role.permissions.access !== "write" ? undefined : !reviewer ? "no eligible cold reviewer is defined" :
    input.factory.unswitched?.[reviewer] ? unswitchedReason(reviewer, input.factory.unswitched[reviewer]!) : undefined;
  return { input, delivery, scenarios, trials, reviews, ...(blocker ? { blocker } : {}) };
}

export function renderSkillEvalPreview(preview: Awaited<ReturnType<typeof previewSkillEval>>): string {
  const lines = [`Skill: ${preview.input.candidate.name} (${preview.input.placement})`,
    `Recipients: ${preview.input.recipients.join(", ") || "none"}`];
  if (preview.blocker) lines.push(`Review blocker: ${preview.blocker}`);
  for (const item of preview.delivery) {
    lines.push(`${item.recipient}: ${item.harness}, ${item.delivery}`,
      ...item.paths.map((path) => `  ${path}`),
      `  Estimated tokens with candidate: ${item.estimate.alwaysCarried} always carried; ${item.estimate.onRead} on read`,
      `  Estimated tokens without candidate: ${item.withoutEstimate.alwaysCarried} always carried; ${item.withoutEstimate.onRead} on read`,
      `  ${item.estimate.approximation}`);
  }
  if (preview.scenarios === undefined) {
    lines.push("No scenario set exists. Use --write-scenarios for one read-only generation run.");
  } else {
    lines.push("Scenarios:");
    for (const scenario of preview.scenarios) {
      lines.push(`  ${scenario.id}: ${scenario.title} (${scenario.kind})`,
        `    Commit: ${scenario.commit}; checks: ${Object.keys(scenario.checks).join(", ") || "none"}`,
        `    Brief: ${scenario.brief}`);
    }
    lines.push(`Planned: ${preview.trials} trials; ${preview.reviews} review opportunities.`);
  }
  return lines.join("\n");
}

/** Run exactly the existing scenarios after explicit owner consent. */
export async function runSkillEval(args: SkillEvalArgs, boundaries: {
  preview?: typeof previewSkillEval;
  owner?: typeof assertOwnerSwitches;
  card?: typeof configuredCard;
  create?: typeof createTrialLedger;
  execute?: typeof executeSkillTrials;
  read?: typeof readTrialLedger;
  save?: typeof saveSkillAssessment;
  print?: (line: string) => void;
  planOutput?: (line: string) => void;
  state?: string;
} = {}) {
  (boundaries.owner ?? assertOwnerSwitches)("churn skill-eval");
  if (!args.yes || args.writeScenarios) throw new Error("evaluation requires --yes");
  const preview = await (boundaries.preview ?? previewSkillEval)(args, { state: boundaries.state });
  if (!preview.scenarios?.length) throw new Error("no valid scenario set exists");
  const { input } = preview;
  if (!input.recipients.includes(input.role.name) || !["claude-code", "codex"].includes(input.role.harness.type))
    throw new Error("selected role cannot receive the candidate skill");
  const reviewer = reviewRole(input.factory.definition);
  if (input.role.permissions.access === "write" && !reviewer) throw new Error("no eligible cold reviewer is defined");
  if (input.role.permissions.access === "write" && reviewer && input.factory.unswitched?.[reviewer])
    throw new Error(unswitchedReason(reviewer, input.factory.unswitched[reviewer]!));
  const plan = planSkillTrials(preview.scenarios, input, args.repeats);
  const print = boundaries.print ?? console.log;
  const planOutput = boundaries.planOutput ?? (args.json ? console.error : print);
  planOutput(renderSkillEvalPreview({ ...preview, trials: plan.trials.length, reviews: plan.reviewOpportunities }));
  const card = await (boundaries.card ?? configuredCard)();
  const state = boundaries.state ?? statePaths(process.env, input.factory.definition.id).root;
  const ledgerPath = (boundaries.create ?? createTrialLedger)(state, input.repo, args.skill, plan);
  const controller = new AbortController();
  const cancel = () => controller.abort();
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
  for (const signal of signals) process.on(signal, cancel);
  try {
    await (boundaries.execute ?? executeSkillTrials)({ path: ledgerPath, factory: input.factory, repo: input.repo,
      candidate: input.candidate.name, card, signal: controller.signal });
  } finally {
    for (const signal of signals) process.off(signal, cancel);
  }
  const assessment = assessSkillTrials((boundaries.read ?? readTrialLedger)(ledgerPath));
  const paths = (boundaries.save ?? saveSkillAssessment)(ledgerPath);
  if (args.json) print(JSON.stringify({ assessment, ledgerPath, ...paths }, null, 2));
  else print(`${renderSkillAssessmentText(assessment)}\nTrial records: ${ledgerPath}\nAssessment: ${paths.textPath}\nJSON assessment: ${paths.jsonPath}`);
  return { assessment, ledgerPath, ...paths };
}

/** Generate one scenario set after the owner explicitly requests a single planner run. */
export async function writeSkillEvalScenarios(args: SkillEvalArgs, boundaries: {
  preview?: typeof previewSkillEval;
  owner?: typeof assertOwnerSwitches;
  commit?: typeof resolveCommit;
  run?: typeof runIsolatedRole;
  save?: typeof saveScenarios;
  load?: typeof loadScenarios;
  print?: (line: string) => void;
  state?: string;
} = {}): Promise<string> {
  (boundaries.owner ?? assertOwnerSwitches)("churn skill-eval");
  if (!args.writeScenarios || args.yes || args.scenarios < 2 || !Number.isSafeInteger(args.scenarios))
    throw new Error("scenario generation requires --write-scenarios and at least two scenarios");
  const preview = await (boundaries.preview ?? previewSkillEval)(args, { state: boundaries.state });
  if (preview.scenarios !== undefined) throw new Error("a scenario set already exists");
  const { input } = preview;
  const planner = input.factory.definition.roles.planner;
  if (!planner) throw new Error("no planner role is defined");
  const role = structuredClone(planner);
  role.permissions.access = "read";
  const commit = await (boundaries.commit ?? resolveCommit)(input.repo);
  const print = boundaries.print ?? console.log;
  print(`${renderSkillEvalPreview(preview)}\nPlanned: one read-only planner run; no trials or reviews.`);
  const brief = [
    `Create ${args.scenarios} repository-specific evaluation scenarios for this skill.`,
    "Use exactly one control and at least one fits scenario. Examine the repository to make fits tasks specific.",
    "Return a JSON object in your report summary, keyed by slug IDs. Each value has title (one line), brief (string), kind (fits or control), and checks (array of declared check names, possibly empty). Optional startCommit must be a full commit ID. No other fields.",
    `Declared checks: ${Object.keys(declaredChecks(input.factory.definition)).join(", ") || "none"}.`,
    "Candidate SKILL.md:", input.candidate.files["SKILL.md"]!,
    "Finish with OUTCOME: done.",
  ].join("\n\n");
  const data = await (boundaries.run ?? runIsolatedRole)({ factory: input.factory, repo: input.repo, commit, role, brief,
    consume: async (result) => {
      if (result.result !== "reported" || result.summary.outcome !== "done" || !result.summary.summary)
        throw new Error("scenario planner did not report a completed set");
      const value: unknown = JSON.parse(result.summary.summary);
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("invalid generated scenario set");
      return value as Record<string, unknown>;
    },
  });
  const parsed = parseScenarios(data, declaredChecks(input.factory.definition), () => "", (id) => id);
  if (parsed.length !== args.scenarios || parsed.filter((scenario) => scenario.kind === "control").length !== 1)
    throw new Error("generated scenarios must have the requested count and exactly one control");
  const state = boundaries.state ?? statePaths(process.env, input.factory.definition.id).root;
  const path = await (boundaries.save ?? saveScenarios)(state, args.skill, input.repo, input.factory.definition, data);
  const scenarios = await (boundaries.load ?? loadScenarios)(state, args.skill, input.repo, input.factory.definition);
  if (!scenarios) throw new Error("saved scenario set is unavailable");
  const trials = scenarios.length * 2 * args.repeats;
  if (!Number.isSafeInteger(trials)) throw new Error("trial count exceeds the safe integer limit");
  print(`${renderSkillEvalPreview({ ...preview, scenarios, trials, reviews: input.role.permissions.access === "write" ? trials : 0 })}\nEditable scenarios: ${path}`);
  return path;
}
