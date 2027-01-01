import { parseArgs } from "node:util";
import { join } from "node:path";
import { statePaths } from "@churn/journal";
import { loadScenarios, previewSkillDelivery, resolveSkillEvalInput } from "./skill-eval-input.ts";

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
  return { input, delivery, scenarios, trials, reviews };
}

export function renderSkillEvalPreview(preview: Awaited<ReturnType<typeof previewSkillEval>>): string {
  const lines = [`Skill: ${preview.input.candidate.name} (${preview.input.placement})`,
    `Recipients: ${preview.input.recipients.join(", ") || "none"}`];
  for (const item of preview.delivery) {
    lines.push(`${item.recipient}: ${item.harness}, ${item.delivery}`,
      ...item.paths.map((path) => `  ${path}`),
      `  Estimated tokens: ${item.estimate.alwaysCarried} always carried; ${item.estimate.onRead} on read`,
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
