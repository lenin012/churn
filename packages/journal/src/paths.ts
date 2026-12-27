import { readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export type StatePaths = ReturnType<typeof statePaths>;

/** With a factory id the paths are that project's; `top` and `churn` are shared by all projects. */
export function statePaths(env: NodeJS.ProcessEnv, project?: string) {
  const top = env.CHURN_STATE_DIR || join(env.HOME || homedir(), ".local/state/churn");
  const root = project === undefined ? top : join(top, "projects", project);
  const order = (slug: string) => join(root, "orders", slug);
  const attempts = (slug: string) => join(order(slug), "attempts");
  return {
    top,
    root,
    db: join(root, "churn.sqlite"),
    churn: join(top, "bin", "churn"),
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
