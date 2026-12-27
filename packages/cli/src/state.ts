// Which state directory holds what: the top one, or a project's under `<top>/projects/` (ADR 0035).
import { existsSync, readdirSync } from "node:fs";
import { basename, join, sep } from "node:path";
import { type StatePaths, statePaths } from "@churn/journal";
import {
  type Db, hasOrder, hasRecords, hasRequest, locked, migrations, openDb, openDbForReading, openDbToResolve,
  readSnapshot, recordsOf, SchemaMismatch,
} from "./db.ts";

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

export interface Unread {
  path: string;
  kind: "older" | "newer" | "unreadable";
  message: string;
}

/** `read` on a snapshot of each database, writing nothing. One that cannot be read is named, and the others still are. */
export function readDbs<T>(read: (db: Db) => T): { found: T[]; unread: Unread[] } {
  const found: T[] = [];
  const unread: Unread[] = [];
  for (const { db: path } of dbDirs()) {
    try {
      const db = openDbForReading(path);
      try {
        found.push(readSnapshot(db, () => read(db)));
      } finally {
        db.close();
      }
    } catch (error) {
      const kind = !(error instanceof SchemaMismatch) ? "unreadable" : error.version < migrations.length ? "older" : "newer";
      unread.push({ path, kind, message: (error as Error).message });
    }
  }
  return { found, unread };
}

/** Which wake, merge, or curator of the repository's records in `db` holds its lock, or nothing. */
export function heldLock(db: Db, repo: string, paths: StatePaths): string | undefined {
  // `locked` creates a missing file.
  const held = (path: string) => existsSync(path) && locked(path);
  const { orders, requests } = recordsOf(db, repo);
  const order = orders.find(({ slug }) => ["wake.lock", "merge.lock"].some((name) => held(join(paths.order(slug), name))));
  if (order) return `work order ${order.orderId} has a wake or a merge at work`;
  const request = requests.find((id) => held(join(paths.request(id), "curate.lock")));
  return request && `the curator is running on request ${request}`;
}

/**
 * The first row of each key. A killed move leaves records in two databases, and `dbDirs` lists the shared one, which
 * stays in use, first.
 */
export function firstOfEach<T>(rows: T[], key: (row: T) => unknown): T[] {
  const seen = new Map<unknown, T>();
  for (const row of rows) if (!seen.has(key(row))) seen.set(key(row), row);
  return [...seen.values()];
}

function firstHolding(dirs: StatePaths[], holds: (db: Db) => boolean): StatePaths | undefined {
  for (const paths of dirs) {
    let db = openDbToResolve(paths.db);
    try {
      let found: boolean;
      try {
        found = holds(db);
      } catch {
        // Too old to be asked as it is.
        db.close();
        db = openDb(paths.db);
        found = holds(db);
      }
      if (found) return paths;
    } finally {
      db.close();
    }
  }
}

/** Where new records of a repository go: the top directory if it has some already, else its project's. */
export function pathsForNew(repo: string, factory: string): StatePaths {
  const top = statePaths(process.env);
  const shared = existsSync(top.db) ? firstHolding([top], (db) => hasRecords(db, repo)) : undefined;
  return shared ?? statePaths(process.env, factory);
}

/** `otherwise` is for an order that no directory holds. */
export function pathsOfOrder(orderId: string, otherwise?: StatePaths): StatePaths {
  const factory = orderId.split("/")[0];
  // Only its own project's, so that one project's database is never opened for another's order.
  const dirs = dbDirs().filter((paths) => paths.root === paths.top || basename(paths.root) === factory);
  const found = firstHolding(dirs, (db) => hasOrder(db, orderId)) ?? otherwise;
  if (found) return found;
  throw new Error(`no work order ${orderId}`);
}

/** A request id names no factory. `otherwise` is for a request that no directory holds. */
export function pathsOfRequest(requestId: string, otherwise?: StatePaths): StatePaths {
  const found = firstHolding(dbDirs(), (db) => hasRequest(db, requestId)) ?? otherwise;
  if (found) return found;
  throw new Error(`no request ${requestId}`);
}

export function pathsOfRepo(repo: string): StatePaths {
  const found = firstHolding(dbDirs(), (db) => hasRecords(db, repo));
  if (found) return found;
  throw new Error(`no records of ${repo}`);
}

export function pathsOfRun(runDir: string): StatePaths {
  const [top, ...projects] = stateDirs();
  return projects.find((paths) => runDir.startsWith(paths.root + sep)) ?? top!;
}
