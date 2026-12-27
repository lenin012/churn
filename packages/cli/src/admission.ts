import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { UserConfig } from "@churn/contracts";
import { type AccountProblem, checkAccount, factoryAccount, loadUserConfig } from "@churn/definition";

/** Why an installation with a side does not admit a repository (ADR 0068). */
export interface Refusal {
  kind: AccountProblem["kind"] | "config" | "unregistered" | "no_account";
  repo: string;
  reason: string;
  remedy: string;
}

export class AdmissionError extends Error {
  readonly refusal: Refusal;
  constructor(refusal: Refusal) {
    super(`${refusal.reason}. ${refusal.remedy}`);
    this.refusal = refusal;
  }
}

const canonical = (path: string) => {
  try {
    return realpathSync.native(path);
  } catch {
    return resolve(path);
  }
};

/** `repo` is the main checkout. Never throws; without a side everything is admitted. */
export async function admission(repo: string, config?: UserConfig): Promise<Refusal | undefined> {
  const target = canonical(repo);
  const refusal = (kind: Refusal["kind"], reason: string, remedy: string): Refusal => ({ kind, repo: target, reason, remedy });
  const dir = resolve(process.env.CHURN_CONFIG_DIR || join(homedir(), ".config/churn"));
  const file = join(dir, "config.yaml");
  // The cause is never quoted: it may hold a line of the file, and so a secret.
  const unreadable = refusal("config", `${file} does not load`, "`churn factories --json` shows why");
  try {
    config ??= await loadUserConfig(dir);
    if (config.side === undefined) return undefined;
    if (!config.factories.some(({ path }) => canonical(path) === target)) {
      return refusal(
        "unregistered",
        `${target} is not registered on this ${config.side} installation`,
        existsSync(join(target, ".factory/factory.yaml"))
          ? `Add "- path: ${target}" under factories: in ${file}`
          : `Run \`churn onboard\` for ${target}`,
      );
    }
    const account = await factoryAccount(target).catch(() => undefined);
    if (account === undefined) {
      return refusal("no_account", `${target} names no account that can be read`, "Set x-churn.account in .factory/factory.yaml");
    }
    const problem = checkAccount(config, account, target);
    return problem && refusal(problem.kind, problem.reason, problem.remedy);
  } catch {
    return unreadable;
  }
}

export async function assertAdmitted(repo: string, config?: UserConfig): Promise<void> {
  const refusal = await admission(repo, config);
  if (refusal) throw new AdmissionError(refusal);
}
