// The registered project that a driver session is for (ADR 0072). Runs neither `wt` nor `hc`, and writes nothing.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { DriverResources, ProjectHome, UserConfig } from "@churn/contracts";
import { checkAccount, factoryAccount, factoryId, loadUserConfig } from "@churn/definition";
import { AdmissionError, assertAdmitted, configDir } from "./admission.ts";
import { canonical, homeOf, sourceFor } from "./project-home.ts";

/** Not `mainCheckout`, whose Git error would print a second line. */
export function mainCheckoutOf(dir: string): string {
  let listed: string;
  try {
    listed = execFileSync("git", ["-C", dir, "worktree", "list", "--porcelain"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    throw new Error(`${dir} is in no Git repository`);
  }
  return canonical(listed.split("\n", 1)[0]!.slice("worktree ".length));
}

/** Throws unless `dir` is in the main checkout `repo` itself, and not in a linked worktree of it. */
export function assertInCheckout(dir: string, repo: string): void {
  let top: string | undefined;
  try {
    top = execFileSync("git", ["-C", dir, "rev-parse", "--show-toplevel"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).replace(/\n$/, "");
  } catch {
    // Such as inside a Git directory.
    top = undefined;
  }
  if (top === undefined || canonical(top) !== repo) {
    throw new Error(`${dir} is not in the main checkout: run it in ${repo}`);
  }
}

export async function driverProject(dir: string) {
  const repo = mainCheckoutOf(dir);
  await assertAdmitted(repo);
  const config: UserConfig = await loadUserConfig(configDir());
  // Only an installation without a side gets here unregistered.
  const entries = config.factories.filter(({ path }) => canonical(path) === repo);
  if (entries.length === 0) {
    const remedy = existsSync(join(repo, ".factory/factory.yaml"))
      ? `Add "- path: ${repo}" under factories: in ${join(configDir(), "config.yaml")}`
      : `Run \`churn onboard\` for ${repo}`;
    throw new AdmissionError({ kind: "unregistered", repo, reason: `${repo} is not registered`, remedy });
  }
  if (entries.length > 1 && entries.some(({ driver }) => driver)) {
    throw new Error(`Two entries of factories: name the checkout ${repo}. Keep one entry for it in ${join(configDir(), "config.yaml")}`);
  }
  const resources: DriverResources = entries[0]!.driver ?? {};
  const { source, homeCommit } = sourceFor(config, repo);
  const id = await factoryId(source).catch(() => undefined);
  const account = await factoryAccount(source).catch(() => undefined);
  if (id === undefined || account === undefined) {
    throw new Error(`${repo} names no x-churn.id and x-churn.account that can be read in .factory/factory.yaml`);
  }
  // Admission checks this only with a side; a tree binds without one too.
  const problem = checkAccount(config, account, repo);
  if (problem) throw new AdmissionError({ kind: problem.kind, repo, reason: problem.reason, remedy: problem.remedy });
  const home: ProjectHome | undefined = homeCommit === null ? undefined : homeOf(config, repo);
  return { repo, config, id, account, resources, ...(home ? { home } : {}) };
}
