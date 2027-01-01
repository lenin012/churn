// Which copy of Churn an installation runs: `<state>/releases/current.json` and the folders beside it.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { replaceProcess } from "@churn/agents";
import { writeFileAtomic } from "@churn/journal";
import { knownDefaultBranch } from "./onboard-preflight.ts";

export interface RuntimeRelease {
  id: string;
  commit: string;
  takenAt: string;
  schema: string[];
  version?: string;
}

export interface Selection {
  version: 1;
  source: string;
  current: RuntimeRelease;
  previous: RuntimeRelease | null;
  /** A name under `releases/backups/`. */
  backup: string | null;
  inventory?: RuntimeRelease[];
  /**
   * Set while a rollback copies `backup` over databases, named by their paths from the state folder. `saved` is the set
   * made of them just before.
   */
  restoring?: { saved: string; databases: string[] };
}

export const releasesDir = (top: string) => join(top, "releases");
/** The release's clone of the source. Beside it are its logs. */
export const runtimeDir = (top: string, id: string) => join(releasesDir(top), id, "runtime");
export const mainOf = (runtime: string) => join(runtime, "packages/cli/src/main.ts");

/** A short digest of each migration, by which the schemas of two releases are compared. */
export const schemaOf = (migrations: string[]) =>
  migrations.map((migration) => createHash("sha256").update(migration).digest("hex").slice(0, 12));

export const selectionFile = (top: string) => join(releasesDir(top), "current.json");

const isRelease = (value: unknown) => {
  const { id, commit, takenAt, schema, version } = (value ?? {}) as Partial<RuntimeRelease>;
  return [id, commit, takenAt].every((field) => typeof field === "string" && field !== "") &&
    (version === undefined || (typeof version === "string" && version !== "")) &&
    Array.isArray(schema) && schema.every((entry) => typeof entry === "string");
};

/** Undefined only without the file: one that cannot be read never lets another copy of Churn run. */
export function readSelection(top: string): Selection | undefined {
  const file = selectionFile(top);
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  let selection: Partial<Selection>;
  try {
    selection = JSON.parse(text) ?? {};
  } catch (error) {
    throw new Error(`${file} is not valid JSON: ${(error as Error).message}`);
  }
  const { version, source, current, previous, backup, restoring, inventory } = selection;
  if (version !== 1) throw new Error(`${file} has version ${JSON.stringify(version)}, and this Churn reads only 1`);
  if (
    typeof source !== "string" || !isRelease(current) || !(previous === null || isRelease(previous)) ||
    !(backup === null || typeof backup === "string") ||
    !(inventory === undefined || (Array.isArray(inventory) && inventory.every(isRelease))) ||
    !(restoring === undefined || (typeof restoring?.saved === "string" && Array.isArray(restoring.databases) &&
      restoring.databases.every((path) => typeof path === "string")))
  ) {
    throw new Error(`${file} has a missing or wrong field`);
  }
  return selection as Selection;
}

/** Include legacy entries when a selection is next published. */
export function inventoryOf(selection: Selection | undefined): RuntimeRelease[] {
  if (!selection) return [];
  return [...new Map([...(selection.inventory ?? []), selection.previous, selection.current]
    .filter((release): release is RuntimeRelease => release !== null)
    .map((release) => [release.id, release])).values()];
}

export function installedReleases(top: string) {
  const selection = readSelection(top);
  return inventoryOf(selection).filter(({ id }) => existsSync(mainOf(runtimeDir(top, id))))
    .map((release) => ({ ...release, current: release.id === selection?.current.id }));
}

export function writeSelection(top: string, selection: Selection) {
  return writeFileAtomic(selectionFile(top), `${JSON.stringify(selection, null, 2)}\n`);
}

/**
 * The selected release, and how many commits the source's default branch has that it lacks, as far as the source says
 * without a fetch.
 */
export async function releaseStatus(top: string) {
  const selection = readSelection(top);
  if (!selection) return undefined;
  const { source, current: { commit, takenAt } } = selection;
  let ahead: number | null = null;
  try {
    const branch = await knownDefaultBranch(source);
    if (branch !== undefined) {
      const range = `${commit}..refs/heads/${branch}`;
      const args = ["--no-optional-locks", "-C", source, "rev-list", "--count", range];
      ahead = Number((await promisify(execFile)("git", args, { timeout: 20_000 })).stdout);
    }
  } catch {
    // Such as a source that was moved.
  }
  return { commit, takenAt, ahead };
}

/** Replaces this process with the selected release's `churn`, unless there is none or this is it. */
export function dispatch(top: string): void {
  const selection = readSelection(top);
  if (!selection) return;
  // The databases may be of two releases, so only the command that finishes the rollback may run.
  if (selection.restoring && process.argv[2] !== "update") {
    throw new Error("a rollback has not finished restoring the databases; run `churn update --rollback --restore-backup`");
  }
  const { id, commit } = selection.current;
  const runtime = runtimeDir(top, id);
  const main = mainOf(runtime);
  if (!existsSync(main)) {
    throw new Error(`the selected Churn release, commit ${commit}, is missing from ${runtime}`);
  }
  if (realpathSync(main) === fileURLToPath(new URL("./main.ts", import.meta.url))) return;
  replaceProcess([process.execPath, main, ...process.argv.slice(2)], process.env);
}
