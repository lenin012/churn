import { realpathSync } from "node:fs";
import { relative, resolve, sep } from "node:path";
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

/** ADR 0020: a Problem when `account` is unknown or may not run in `dir`. */
export function checkAccount(config: UserConfig, account: string, dir: string): Problem | undefined {
  const problem = (message: string): Problem => ({ level: "error", file: "factory.yaml", path: "/x-churn/account", message });
  if (!Object.hasOwn(config.accounts, account)) return problem(`account "${account}" is not in the user config`);

  const target = real(dir);
  const [tree] = config.trees
    .map((t) => ({ ...t, path: real(t.path) }))
    .filter((t) => {
      const inside = relative(t.path, target);
      return inside !== ".." && !inside.startsWith(`..${sep}`);
    })
    .sort((a, b) => b.path.length - a.path.length);
  if (tree === undefined || tree.accounts.includes(account)) return undefined;
  return problem(`account "${account}" may not run in ${target}; ${tree.path} allows: ${tree.accounts.join(", ")}`);
}
