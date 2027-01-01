// `churn update`: the owner moves this installation to another commit of Churn, or back.
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { statePaths } from "@churn/journal";
import { resumeAfterUpdate } from "./pending-runtime-update.ts";
import { assertQuiet } from "./release-guard.ts";
import { prepareRelease, sourceOf } from "./release-prepare.ts";
import { updateCandidate } from "./release-tags.ts";
import { readSelection, releasesDir, runtimeDir, selectionFile } from "./release-state.ts";
import { restoreDatabase, rollBack, take } from "./release-switch.ts";

/** Set for what a worker, a check, a driver session or the owner console runs. */
const MARKS = ["CHURN_WORKER", "CHURN_CHECK", "CHURN_DRIVER", "CHURN_CONSOLE"];

export interface UpdateOptions {
  commit?: string;
  rollback?: boolean;
  restoreBackup?: boolean;
  preview?: boolean;
}

/** As it is on disk, to tell whether a failed command changed it. */
const selectionText = (top: string) =>
  existsSync(selectionFile(top)) ? readFileSync(selectionFile(top), "utf8") : undefined;

async function back(top: string, restore: boolean) {
  const selection = readSelection(top);
  const restored: string[] = [];
  const { current } = await rollBack(top, selection, {
    restore,
    restoreOne: async (from, to) => {
      await restoreDatabase(from, to);
      restored.push(to);
    },
  });
  console.log(`left ${selection?.current.commit}, took ${current.commit}`);
  for (const path of restored) console.log(`restored ${path}`);
  console.log("Git history and work stay in place.");
}

export async function forward(top: string, rev?: string, preview = false, ops = { prepareRelease, take, assertQuiet }, candidateOf = updateCandidate) {
  const selection = readSelection(top);
  if (selection?.restoring) {
    throw new Error("a rollback has not finished; run `churn update --rollback --restore-backup` first");
  }
  const source = sourceOf(selection);
  const candidateInfo = await candidateOf(source, rev);
  const { commit, name, annotation } = candidateInfo;
  console.log(`candidate ${name} ${commit}`);
  if (annotation) console.log(annotation);
  if (preview) return;
  if (commit === selection?.current.commit) return console.log(`already on ${commit}`);
  // Before the checks, which take a while.
  ops.assertQuiet();
  // From here on, new commands share the guard.
  mkdirSync(releasesDir(top), { recursive: true, mode: 0o700 });
  const candidate = await ops.prepareRelease(top, source, commit);
  try {
    await ops.take(top, { ...candidate, ...(name === "unversioned" ? {} : { version: name }) }, source, selection);
  } catch (error) {
    // It may be selected already, if only the shim could not be written.
    if (readSelection(top)?.current.id !== candidate.id) {
      rmSync(runtimeDir(top, candidate.id), { recursive: true, force: true });
    }
    throw error;
  }
  console.log(`left ${selection?.current.commit ?? "the source checkout"}, took ${commit}`);
}

export async function update({ commit, rollback = false, restoreBackup = false, preview = false }: UpdateOptions, candidateOf = updateCandidate) {
  const top = resolve(statePaths(process.env).top);
  const before = selectionText(top);
  try {
    const mark = MARKS.find((name) => process.env[name] !== undefined);
    if (mark) throw new Error(`\`churn update\` is the owner's: run it in a terminal of your own (${mark} is set)`);
    if (preview && (rollback || restoreBackup)) throw new Error("--preview cannot be used with --rollback or --restore-backup");
    await (rollback ? back(top, restoreBackup) : forward(top, commit, preview, undefined, candidateOf));
  } catch (error) {
    if (selectionText(top) !== before) throw error;
    throw new Error(`${(error as Error).message}\nThe runtime release is unchanged`);
  }
  if (!preview) resumeAfterUpdate(top);
}
