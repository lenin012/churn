import { realpathSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";
import type { Problem, UserConfig } from "@churn/contracts";

/** The path with symlinks resolved and the case as stored; unchanged when it does not exist. */
function real(path: string): string {
  try {
    return realpathSync.native(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return resolve(path);
    throw error;
  }
}

export interface AccountProblem extends Problem {
  kind: "unknown_account" | "outside_trees" | "account_excluded";
  reason: string;
  remedy: string;
}

/** ADR 0022 and 0068: a problem when `account` is unknown or may not run in `dir`. */
export function checkAccount(config: UserConfig, account: string, dir: string): AccountProblem | undefined {
  const problem = (kind: AccountProblem["kind"], reason: string, remedy: string): AccountProblem => ({
    level: "error",
    file: "factory.yaml",
    path: "/x-churn/account",
    // One line: the herdr-app panels show only the last line of stderr.
    message: config.side === undefined ? reason : `${reason}. ${remedy}`,
    kind,
    reason,
    remedy,
  });
  if (!Object.hasOwn(config.accounts, account)) {
    return problem("unknown_account", `account "${account}" is not in the user config`, `Add "${account}" under accounts: in config.yaml`);
  }

  const target = real(dir);
  const [tree] = config.trees
    .map((t) => ({ ...t, path: real(t.path) }))
    .filter((t) => {
      const inside = relative(t.path, target);
      return inside !== ".." && !inside.startsWith(`..${sep}`);
    })
    .sort((a, b) => b.path.length - a.path.length);
  if (tree === undefined) {
    if (config.side === undefined) return undefined;
    return problem(
      "outside_trees",
      `account "${account}" may not run in ${target}, which is outside every tree of this ${config.side} installation`,
      // The parent, because worktrees are made beside the checkout.
      `Add a trees: entry in config.yaml for ${dirname(target)} that allows "${account}"`,
    );
  }
  if (tree.accounts.includes(account)) return undefined;
  return problem(
    "account_excluded",
    `account "${account}" may not run in ${target}; ${tree.path} allows: ${tree.accounts.join(", ")}`,
    `Name an allowed account in factory.yaml, or add "${account}" to the trees: entry for ${tree.path}`,
  );
}
