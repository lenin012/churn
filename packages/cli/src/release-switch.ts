// Publishes a prepared release as the installation's own, with a copy of every database from before it.
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import { statePaths } from "@churn/journal";
import { migrations, openAsIs, schemaVersion } from "./db.ts";
import { withSwitch } from "./release-guard.ts";
import {
  mainOf, readSelection, releasesDir, type RuntimeRelease, runtimeDir, schemaOf, type Selection, writeSelection,
} from "./release-state.ts";
import { writeShim } from "./start.ts";
import { dbDirs } from "./state.ts";

export const backupDir = (top: string, id: string) => join(releasesDir(top), "backups", id);

/** Whether a release with the schema `target` can open a database of `version` that one with the schema `by` wrote. */
export const opens = (target: string[], by: string[], version: number) =>
  version <= target.length && isDeepStrictEqual(target.slice(0, version), by.slice(0, version));

function versionOf(path: string): number {
  const db = openAsIs(path);
  try {
    return schemaVersion(db);
  } finally {
    db.close();
  }
}

function assertIntact(file: string) {
  // Not read-only: closing then leaves no `-wal` beside the copy.
  const db = new DatabaseSync(file);
  try {
    const found = db.prepare("PRAGMA integrity_check").all().map((row) => row.integrity_check);
    if (!isDeepStrictEqual(found, ["ok"])) throw new Error(found.join("; "));
  } finally {
    db.close();
  }
}

/** Copies every database, with what is committed in its WAL, and returns the id of the set. */
export async function backUp(top: string): Promise<string> {
  const id = `${new Date().toISOString().replace(/[:.]/g, "-")}-${randomBytes(4).toString("hex")}`;
  const dir = backupDir(top, id);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    const databases = [];
    for (const [n, { db: path }] of dbDirs().entries()) {
      const name = `${n}.sqlite`;
      const file = join(dir, name);
      try {
        const db = openAsIs(path);
        try {
          await backup(db, file);
        } finally {
          db.close();
        }
        assertIntact(file);
      } catch (error) {
        throw new Error(`cannot back up ${path}: ${(error as Error).message}`);
      }
      const sha256 = createHash("sha256").update(readFileSync(file)).digest("hex");
      databases.push({ path: relative(top, path), file: name, version: versionOf(file), sha256 });
    }
    writeFileSync(join(dir, "backup.json"), `${JSON.stringify({ databases }, null, 2)}\n`, { mode: 0o600 });
    return id;
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}

/**
 * Selects `candidate`, unless the selection is no longer `expected`. Old release folders stay, because a client that
 * started earlier may still use files in one.
 */
export function take(
  top: string,
  candidate: Omit<RuntimeRelease, "takenAt">,
  source: string,
  expected: Selection | undefined,
): Promise<Selection> {
  return withSwitch(top, async () => {
    if (!isDeepStrictEqual(readSelection(top), expected)) {
      throw new Error("another update ran meanwhile, so nothing was changed; run it again");
    }
    // Without a selection, the databases are those of the code that runs.
    const by = expected?.current.schema ?? schemaOf(migrations);
    for (const { db } of dbDirs()) {
      const version = versionOf(db);
      if (!opens(candidate.schema, by, version)) {
        throw new Error(`commit ${candidate.commit} cannot open ${db}, which has schema version ${version}. \
To return to an earlier release, run \`churn update --rollback\``);
      }
    }
    const selection: Selection = {
      version: 1,
      source,
      current: { ...candidate, takenAt: new Date().toISOString() },
      previous: expected?.current ?? null,
      backup: await backUp(top),
    };
    await writeSelection(top, selection);
    writeShim(statePaths(process.env).churn, mainOf(runtimeDir(top, candidate.id)));
    return selection;
  });
}
