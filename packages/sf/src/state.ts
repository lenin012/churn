// Which state directory holds what: the top one, or a project's under `<top>/projects/` (ADR 0035).
import { existsSync, readdirSync } from "node:fs";
import { basename, join, sep } from "node:path";
import { type StatePaths, statePaths } from "@sf/journal";
import { hasOrder, openDb } from "./db.ts";

/** The top directory first, then each project's. */
export function stateDirs(): StatePaths[] {
  const top = statePaths(process.env);
  const projects = join(top.top, "projects");
  const entries = existsSync(projects) ? readdirSync(projects, { withFileTypes: true }) : [];
  return [top, ...entries.filter((entry) => entry.isDirectory()).map((entry) => statePaths(process.env, entry.name))];
}

/** Those of `stateDirs` that have a database. `openDb` would create a missing one. */
export function dbDirs(): StatePaths[] {
  return stateDirs().filter((paths) => existsSync(paths.db));
}

/** `otherwise` is for an order that no directory holds. */
export function pathsOfOrder(orderId: string, otherwise?: StatePaths): StatePaths {
  const factory = orderId.split("/")[0];
  // Only its own project's, so that one project's database is never opened for another's order.
  for (const paths of dbDirs().filter((paths) => paths.root === paths.top || basename(paths.root) === factory)) {
    const db = openDb(paths.db);
    try {
      if (hasOrder(db, orderId)) return paths;
    } finally {
      db.close();
    }
  }
  if (otherwise) return otherwise;
  throw new Error(`no work order ${orderId}`);
}

export function pathsOfRun(runDir: string): StatePaths {
  const [top, ...projects] = stateDirs();
  return projects.find((paths) => runDir.startsWith(paths.root + sep)) ?? top!;
}
