import { parseArgs } from "node:util";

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
