// Publishes a prepared release as the installation's own, with a copy of every database from before it.
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync,rmSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import { statePaths } from "@churn/journal";
import { migrations, openAsIs, schemaVersion } from "./db.ts";
import { withSwitch } from "./release-guard.ts";
import {
  inventoryOf, mainOf, readSelection, releasesDir, type RuntimeRelease, runtimeDir, schemaOf, type Selection, writeSelection,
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

/** The schema version of a database that passes its integrity check. */
function checkedVersion(file: string): number {
  // Not read-only: closing then leaves no `-wal` beside a copy.
  const db = new DatabaseSync(file);
  try {
    const found = db.prepare("PRAGMA integrity_check").all().map((row) => row.integrity_check);
    if (!isDeepStrictEqual(found, ["ok"])) throw new Error(found.join("; "));
    return schemaVersion(db);
  } finally {
    db.close();
  }
}

interface BackupSet {
  takenAt: string;
  databases: { path: string; file: string; version: number; sha256: string }[];
}

const digest = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");

/** Copies every database, with what is committed in its WAL, and returns the id of the set. */
export async function backUp(top: string): Promise<string> {
  const id = `${new Date().toISOString().replace(/[:.]/g, "-")}-${randomBytes(4).toString("hex")}`;
  const dir = backupDir(top, id);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    const takenAt = new Date().toISOString();
    const databases: BackupSet["databases"] = [];
    for (const [n, { db: path }] of dbDirs().entries()) {
      const name = `${n}.sqlite`;
      const file = join(dir, name);
      let version: number;
      try {
        const db = openAsIs(path);
        try {
          await backup(db, file);
        } finally {
          db.close();
        }
        version = checkedVersion(file);
      } catch (error) {
        throw new Error(`cannot back up ${path}: ${(error as Error).message}`);
      }
      databases.push({ path: relative(top, path), file: name, version, sha256: digest(file) });
    }
    const set: BackupSet = { takenAt, databases };
    writeFileSync(join(dir, "backup.json"), `${JSON.stringify(set, null, 2)}\n`, { mode: 0o600 });
    return id;
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}

/** Called under the guard, for a command that read `expected` before it held it. */
function assertUnchanged(top: string, expected: Selection | undefined) {
  if (!isDeepStrictEqual(readSelection(top), expected)) {
    throw new Error("another update ran meanwhile, so nothing was changed; run it again");
  }
}

export function recordVersion(top: string, expected: Selection, version: string): Promise<void> {
  return withSwitch(top, async () => {
    assertUnchanged(top, expected);
    if (expected.current.version !== undefined) return;
    const current = { ...expected.current, version };
    await writeSelection(top, {
      ...expected,
      current,
      ...(expected.inventory === undefined ? {} : {
        inventory: expected.inventory.map((entry) => entry.id === current.id && entry.version === undefined
          ? { ...entry, version } : entry),
      }),
    });
  });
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
    assertUnchanged(top, expected);
    if (expected?.restoring) {
      throw new Error("a rollback has not finished; run `churn update --rollback --restore-backup` first");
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
    const current = { ...candidate, takenAt: new Date().toISOString() };
    const selection: Selection = {
      version: 1,
      source,
      current,
      previous: expected?.current ?? null,
      backup: await backUp(top),
      inventory: [...inventoryOf(expected).filter(({ id }) => id !== current.id), current],
    };
    return publish(top, selection);
  });
}

async function publish(top: string, selection: Selection): Promise<Selection> {
  await writeSelection(top, selection);
  writeShim(statePaths(process.env).churn, mainOf(runtimeDir(top, selection.current.id)));
  return selection;
}

/**
 * The files of the set that hold the databases `names`, each unaltered and of a version that `release` opens. A database
 * without one, such as one made since the set, refuses: none is ever deleted.
 */
function restorable(top: string, id: string | null, release: RuntimeRelease, names: string[]) {
  if (id === null) throw new Error(`there is no backup of ${names.join(", ")}, so nothing was restored`);
  const dir = backupDir(top, id);
  const set: BackupSet = JSON.parse(readFileSync(join(dir, "backup.json"), "utf8"));
  const files = names.map((name) => {
    const entry = set.databases.find(({ path }) => path === name);
    if (!entry) throw new Error(`the backup ${dir} has no copy of ${name}, so nothing was restored`);
    const file = join(dir, entry.file);
    if (!existsSync(file) || digest(file) !== entry.sha256) {
      throw new Error(`the copy of ${name}, ${file}, is missing or altered, so nothing was restored`);
    }
    if (entry.version > release.schema.length) {
      throw new Error(`commit ${release.commit} cannot open the copy of ${name} either, so nothing was restored`);
    }
    return { path: join(top, name), file, version: entry.version };
  });
  return { takenAt: set.takenAt, files };
}

/** Through SQLite and not by replacing the file, which may have a WAL beside it. */
export async function restoreDatabase(from: string, to: string): Promise<void> {
  const db = new DatabaseSync(from);
  try {
    await backup(db, to);
  } finally {
    db.close();
  }
}

/**
 * Selects the previous release of `selection`, unless that is no longer the selection. With `restore`, the databases that
 * it cannot open are first put back from the backup of the last switch. `restoreOne` stands in for tests.
 */
export function rollBack(
  top: string,
  selection: Selection | undefined,
  { restore = false, restoreOne = restoreDatabase }: { restore?: boolean; restoreOne?: typeof restoreDatabase } = {},
): Promise<Selection> {
  return withSwitch(top, async () => {
    assertUnchanged(top, selection);
    if (!selection?.previous) throw new Error("there is no previous release to roll back to");
    const { source, current, previous } = selection;
    // Once selected, a missing release would stop every command, `update` too.
    const runtime = runtimeDir(top, previous.id);
    if (!existsSync(mainOf(runtime))) {
      throw new Error(`the previous Churn release, commit ${previous.commit}, is missing from ${runtime}`);
    }
    let { restoring } = selection;
    if (restoring && !restore) {
      throw new Error("a rollback has not finished; run `churn update --rollback --restore-backup`");
    }
    if (!restoring) {
      const databases = dbDirs()
        .filter(({ db }) => !opens(previous.schema, current.schema, versionOf(db)))
        .map(({ db }) => relative(top, db));
      if (databases.length) {
        const { takenAt } = restorable(top, selection.backup, previous, databases);
        if (!restore) {
          throw new Error(`commit ${previous.commit} cannot open ${databases.join(", ")}. \
\`churn update --rollback --restore-backup\` puts them back as they were at ${takenAt}, and everything written to them \
since is lost`);
        }
      }
      restoring = { saved: await backUp(top), databases };
      if (databases.length) await writeSelection(top, { ...selection, restoring });
    }
    if (restoring.databases.length) {
      console.log(`Restoring ${restoring.databases.join(", ")} will discard newer records in those databases.`);
      for (const { path, file, version } of restorable(top, selection.backup, previous, restoring.databases).files) {
        await restoreOne(file, path);
        const restored = checkedVersion(path);
        if (restored !== version) throw new Error(`${path} has schema version ${restored} after its restore, not ${version}`);
      }
    }
    const selected = { ...previous, takenAt: new Date().toISOString() };
    return publish(top, {
      version: 1,
      source,
      current: selected,
      previous: current,
      backup: restoring.saved,
      inventory: [...inventoryOf(selection).filter(({ id }) => id !== selected.id), selected],
    });
  });
}
