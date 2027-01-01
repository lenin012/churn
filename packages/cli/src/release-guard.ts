// Keeps a switch of the runtime release and work apart: each command holds `releases/guard.lock` shared, and a switch
// holds it alone. Without `releases/` there is nothing to switch, and nothing here writes.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { type StatePaths, statePaths } from "@churn/journal";
import { activeRows, locked, openAsIs, readSnapshot, schemaVersion, startTime } from "./db.ts";
import { dispatch, releasesDir } from "./release-state.ts";
import { dbDirs, stateDirs } from "./state.ts";

const guardFile = (top: string) => join(releasesDir(top), "guard.lock");
const startsDir = (top: string) => join(releasesDir(top), "starts");
const markerFile = (top: string, pid: number) => join(startsDir(top), `${pid}.json`);
const isBusy = (error: unknown) => (error as { errcode?: number }).errcode === 5;

/** Kept here, or garbage collection would close the connection and drop its lock. */
let shared: DatabaseSync | undefined;

/** Holds the shared lock until `leave`, or until the process ends or is replaced. */
export function share(top: string, timeout = 60_000, existingOnly = false): void {
  if (!existsSync(releasesDir(top))) return;
  if (existingOnly && !existsSync(guardFile(top))) return;
  const db = new DatabaseSync(guardFile(top), { timeout });
  try {
    db.exec("BEGIN");
    // The read is what takes SQLite's shared lock.
    db.prepare("SELECT 1 FROM sqlite_schema").all();
  } catch (error) {
    db.close();
    if (!isBusy(error)) throw error;
    throw new Error("an update is switching the runtime release; try again");
  }
  shared = db;
}

export function leave(): void {
  shared?.close();
  shared = undefined;
}

/** The selection is read under the shared lock, so that no process runs the old code after a switch. */
export function enter(top: string): void {
  const args = process.argv.slice(2);
  const preview = args.includes("update") && args.includes("--preview");
  share(top, 60_000, preview);
  dispatch(top);
  if (!preview) rmSync(markerFile(top, process.pid), { force: true });
}

/** Stands for a started process until it holds the shared lock itself. */
export function noteStart(top: string, pid: number, command: string, project: string): void {
  if (!existsSync(releasesDir(top))) return;
  mkdirSync(startsDir(top), { recursive: true, mode: 0o700 });
  const file = markerFile(top, pid);
  writeFileSync(`${file}.tmp`, JSON.stringify({ pid, started: startTime(pid) ?? null, command, project }), { mode: 0o600 });
  renameSync(`${file}.tmp`, file);
}

export interface Activity {
  operation: string;
  project: string;
  id: string;
  /** Its process is gone, and a reconcile has yet to settle it. */
  dead?: true;
}

const projectOf = ({ root, top }: StatePaths) => (root === top ? "shared" : basename(root));

function databaseActivities(paths: StatePaths): Activity[] {
  try {
    const db = openAsIs(paths.db);
    try {
      return readSnapshot(db, () => {
        // Throws for what is no factory database.
        schemaVersion(db);
        return activeRows(db).map(({ factory, ...row }) => ({ ...row, project: factory ?? projectOf(paths) }));
      });
    } finally {
      db.close();
    }
  } catch (error) {
    throw new Error(`cannot read ${paths.db}: ${(error as Error).message}`);
  }
}

const entries = (dir: string) => (existsSync(dir) ? readdirSync(dir) : []);

function lockActivities(paths: StatePaths): Activity[] {
  const project = projectOf(paths);
  const found: Activity[] = [];
  // `locked` creates a missing file.
  const add = (operation: string, id: string, file: string) => {
    if (existsSync(file) && locked(file)) found.push({ operation, project, id });
  };
  for (const slug of entries(join(paths.root, "orders"))) {
    for (const operation of ["wake", "merge"]) add(operation, slug, join(paths.order(slug), `${operation}.lock`));
  }
  for (const id of entries(join(paths.root, "requests"))) add("curator", id, join(paths.request(id), "curate.lock"));
  for (const operation of ["lead", "supervision", "merge"]) {
    for (const name of entries(join(paths.root, operation))) {
      if (name.endsWith(".lock")) add(operation, name.slice(0, -".lock".length), join(paths.root, operation, name));
    }
  }
  return found;
}

/** The started processes that have yet to take their lock. The markers of ended ones are removed. */
function startActivities(top: string): Activity[] {
  return entries(startsDir(top)).filter((name) => name.endsWith(".json")).flatMap((name) => {
    const file = join(startsDir(top), name);
    let marker: { pid: number; started: string | null; command: string; project: string };
    try {
      marker = JSON.parse(readFileSync(file, "utf8"));
    } catch (error) {
      // Its process took the lock and removed it.
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    if (marker.started !== null && startTime(marker.pid) === marker.started) {
      return [{ operation: marker.command, project: marker.project, id: `process ${marker.pid}` }];
    }
    rmSync(file, { force: true });
    return [];
  });
}

/** What works now. It reconciles, migrates and starts nothing. */
export function activities(): Activity[] {
  // The markers first: one that goes away meanwhile has left a lock or a row, which is read afterwards.
  const found = [
    ...startActivities(statePaths(process.env).top),
    ...dbDirs().flatMap(databaseActivities),
    ...stateDirs().flatMap(lockActivities),
  ];
  return [...new Map(found.map((activity) => [`${activity.operation}\0${activity.project}\0${activity.id}`, activity])).values()];
}

export function assertQuiet(): void {
  const lines = activities().map(({ operation, project, id, dead }) =>
    `${operation} ${id} of project ${project} is active${dead ? "; if nothing runs it, `churn reconcile` settles it" : ""}`);
  if (lines.length) throw new Error(lines.join("\n"));
}

/** Runs `run` while no other command holds the guard and nothing is at work. */
export async function withSwitch<T>(top: string, run: () => T | Promise<T>): Promise<T> {
  assertQuiet();
  mkdirSync(releasesDir(top), { recursive: true, mode: 0o700 });
  // Short, but long enough for a command that only reads, such as a polling `churn roster`, to finish.
  const db = new DatabaseSync(guardFile(top), { timeout: 5_000 });
  try {
    try {
      db.exec("BEGIN EXCLUSIVE");
    } catch (error) {
      if (!isBusy(error)) throw error;
      assertQuiet();
      throw new Error("another churn command is running; try again");
    }
    assertQuiet();
    return await run();
  } finally {
    db.close();
  }
}
