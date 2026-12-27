// The Claude allowance verdict of each worker role, which every start of a worker asks for (ADR 0059).
import type { AccountAllowance, AllowanceVerdict, FactoryDefinition } from "@sf/contracts";
import { evaluateAllowance, readAllowance, refreshAllowance } from "./allowance.ts";
import type { StartAllowance } from "./db.ts";
import type { Factory } from "./start.ts";

export const workerRoles = ({ roles, foreman }: FactoryDefinition) =>
  Object.values(roles).filter((role) => role.name !== foreman && !["curator", "lead", "driver"].includes(role.kind));

function reasonOf(verdict: AllowanceVerdict): string {
  if (verdict.level === "open") return "the Claude allowance is open";
  const slow = verdict.level === "slow" ? ", so only one task of the factory runs at a time" : "";
  if (!("window" in verdict)) return `the Claude allowance is on slow: there is no fresh, complete reading of it${slow}`;
  const { level, window, model, until } = verdict;
  const reset = until === null ? "whose reset time is unknown" : `which resets at ${until}`;
  return `the Claude allowance is on ${level}: the ${window}${model === null ? "" : ` ${model}`} window, ${reset}${slow}`;
}

/**
 * The verdicts of those of `roles` that are workers on Claude; the others have none, and nothing is asked for them. It
 * may ask the provider, so it is called outside any transaction. A verdict holds nothing secret.
 */
export async function startAllowances(
  { definition, config }: Factory,
  repo: string,
  top: string,
  roles: string[],
): Promise<Record<string, StartAllowance>> {
  const claude = workerRoles(definition).filter((role) => roles.includes(role.name) && role.harness.type === "claude-code");
  if (!claude.length) return {};
  const { account } = definition;
  let entry: AccountAllowance | undefined;
  try {
    entry = await refreshAllowance(top, config, account, repo);
  } catch {
    // The cause is dropped, because it may hold a secret. The cache keeps the holds.
    try {
      entry = readAllowance(top, account);
    } catch {
      entry = undefined;
    }
  }
  const at = new Date();
  return Object.fromEntries(
    claude.map((role) => {
      const { model } = role.harness;
      const verdict = evaluateAllowance(entry, config.allowance.claude, model, at);
      const key = JSON.stringify(["claude", account, model]);
      return [role.name, { key, level: verdict.level, reason: reasonOf(verdict) }];
    }),
  );
}
