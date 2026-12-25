import { readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export type StatePaths = ReturnType<typeof statePaths>;

export function statePaths(env: NodeJS.ProcessEnv) {
  const root = env.SF_STATE_DIR || join(env.HOME || homedir(), ".local/state/software-factories");
  const order = (slug: string) => join(root, "orders", slug);
  const attempts = (slug: string) => join(order(slug), "attempts");
  return {
    root,
    db: join(root, "sf.sqlite"),
    sf: join(root, "bin", "sf"),
    order,
    attempts,
    request: (id: string) => join(root, "requests", id),
    /**The run directory of `<order>/<role>/<n>`. */
    attempt: (id: string) => {
      const [order, role, n] = id.split("/");
      return join(attempts(order!), `${role}-${n}`);
    },
  };
}

/** The highest attempt number of the role that has a run directory, or 0. */
export function lastRunDir(attempts: string, role: string): number {
  const taken = readdirSync(attempts).flatMap((name) =>
    name.slice(0, name.lastIndexOf("-")) === role ? [Number(name.slice(role.length + 1))] : [],
  );
  return Math.max(0, ...taken);
}
