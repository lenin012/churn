// Which copy of Churn an installation runs: `<state>/releases/current.json` and the folders beside it.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { replaceProcess } from "@churn/agents";
import { writeFileAtomic } from "@churn/journal";

export interface RuntimeRelease {
  id: string;
  commit: string;
  takenAt: string;
  schema: string[];
}

export interface Selection {
  version: 1;
  source: string;
  current: RuntimeRelease;
  previous: RuntimeRelease | null;
  /** Like a release's `id`, a name under `releases/`. */
  backup: string | null;
}

export const releasesDir = (top: string) => join(top, "releases");
/** The release's clone of the source. Beside it are its logs. */
export const runtimeDir = (top: string, id: string) => join(releasesDir(top), id, "runtime");
export const mainOf = (runtime: string) => join(runtime, "packages/cli/src/main.ts");

/** A short digest of each migration, by which the schemas of two releases are compared. */
export const schemaOf = (migrations: string[]) =>
  migrations.map((migration) => createHash("sha256").update(migration).digest("hex").slice(0, 12));

const selectionFile =(top: string) => join(releasesDir(top), "current.json");

const isRelease = (value: unknown) => {
  const { id, commit, takenAt, schema } = (value ?? {}) as Partial<RuntimeRelease>;
  return [id, commit, takenAt].every((field) => typeof field === "string" && field !== "") &&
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
  const { version, source, current, previous, backup } = selection;
  if (version !== 1) throw new Error(`${file} has version ${JSON.stringify(version)}, and this Churn reads only 1`);
  if (
    typeof source !== "string" || !isRelease(current) || !(previous === null || isRelease(previous)) ||
    !(backup === null || typeof backup === "string")
  ) {
    throw new Error(`${file} has a missing or wrong field`);
  }
  return selection as Selection;
}

export function writeSelection(top: string, selection: Selection) {
  return writeFileAtomic(selectionFile(top), `${JSON.stringify(selection, null, 2)}\n`);
}

/** Replaces this process with the selected release's `churn`, unless there is none or this is it. */
export function dispatch(top: string): void {
  const selection = readSelection(top);
  if (!selection) return;
  const { id, commit } = selection.current;
  const runtime = runtimeDir(top, id);
  const main = mainOf(runtime);
  if (!existsSync(main)) {
    throw new Error(`the selected Churn release, commit ${commit}, is missing from ${runtime}`);
  }
  if (realpathSync(main) === fileURLToPath(new URL("./main.ts", import.meta.url))) return;
  replaceProcess([process.execPath, main, ...process.argv.slice(2)], process.env);
}
