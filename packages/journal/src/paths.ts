import { homedir } from "node:os";
import { join } from "node:path";

export type StatePaths = ReturnType<typeof statePaths>;

export function statePaths(env: NodeJS.ProcessEnv) {
  const root = env.SF_STATE_DIR || join(env.HOME || homedir(), ".local/state/software-factories");
  const attempts = (order: string) => join(root, "orders", order, "attempts");
  return {
    root,
    db: join(root, "sf.sqlite"),
    sf: join(root, "bin", "sf"),
    attempts,
    /** The run directory of `<order>/<role>/<n>`. */
    attempt: (id: string) => {
      const [order, role, n] = id.split("/");
      return join(attempts(order!), `${role}-${n}`);
    },
  };
}
