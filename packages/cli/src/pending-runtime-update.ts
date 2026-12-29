// A project waits for a newer Churn release after a landing that the selected one cannot read (ADR 0106).
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FactoryDefinition } from "@churn/contracts";
import { commitSource } from "@churn/definition";
import { wtDriver } from "@churn/wt";
import { admission } from "./admission.ts";
import { DefinitionRejected, definitionAt, runCheck, shortEnvironment } from "./checks.ts";
import {
  type Db, dropRuntimeWait, mergeUnderWay, openAsIs, type RuntimeWait, runtimeWait, runtimeWaits, runtimeWaitsAsIs,
  setRuntimeWaitLanded, setRuntimeWaitReason,
} from "./db.ts";
import { canonical } from "./project-home.ts";
import { candidateEnvironment, copyAt, INSTALL_MINUTES, ownDefinition, SCRATCH_VARIABLES } from "./release-prepare.ts";
import { mainOf, readSelection, runtimeDir } from "./release-state.ts";
import { dbDirs } from "./state.ts";
import { UPDATE_STEP, waitMessage } from "./wait-message.ts";

export { UPDATE_STEP, waitMessage };

const RECONCILE_LIMIT_MS = 5 * 60_000;

/** What the owner is told once the commit has landed. */
export const landedNotice = ({ target, commit, reason }: Pick<RuntimeWait, "target" | "commit" | "reason">) =>
  `${target} is at ${commit}, which the selected Churn release cannot read: ${reason.replace(/\s*\n\s*/g, " ")}. ` +
  `Nothing starts in this project until you run \`${UPDATE_STEP}\``;

/** Whether `repo` is the source checkout of the selected release of the state folder `top`. */
export function isReleaseSource(top: string, repo: string): boolean {
  const source = readSelection(top)?.source;
  return source !== undefined && canonical(source) === canonical(repo);
}

export class RuntimeUpdatePending extends Error {}

/**
 * The definition that `commit` holds, as its own code reads it: a copy is installed and asked. It gets a short
 * environment with a scratch home, state and configuration, so that nothing of this installation reaches it. The
 * operating system does not sandbox it. The copy cannot know the default branch of `repo`, so the rule that it is the
 * merge target is applied here. `rejection` is why this release rejects the commit. `onStart` gets the process group of
 * the install.
 */
export async function readWithOwnLoader(
  repo: string,
  commit: string,
  { logs, rejection, onStart }: {
    logs: string;
    rejection?: string;
    onStart?: (pid: number) => void | Promise<void>;
  },
): Promise<FactoryDefinition> {
  const folder = mkdtempSync(join(tmpdir(), "churn-definition-"));
  const copy = join(folder, "copy");
  const scratch = join(folder, "scratch");
  const home = join(scratch, "home");
  const clean = () => rmSync(folder, { recursive: true, force: true });
  // A signal during the install ends the process without the `finally` below.
  process.on("exit", clean);
  try {
    mkdirSync(home, { recursive: true });
    mkdirSync(logs, { recursive: true, mode: 0o700 });
    copyAt(repo, commit, copy);
    const env = { ...shortEnvironment(candidateEnvironment(scratch), SCRATCH_VARIABLES), HOME: home };
    const log = join(logs, "npm-ci.definition.log");
    const install = { name: "npm ci", run: "npm ci", timeoutMinutes: INSTALL_MINUTES, required: true };
    const options = { quiet: true, onStart, set: SCRATCH_VARIABLES };
    const { passed, timedOut } = await runCheck(install, copy, log, env, options);
    if (!passed) throw new Error(`npm ci of commit ${commit} ${timedOut ? "timed out" : "failed"}, log ${log}`);
    const definition = ownDefinition(copy, commit, join(logs, "definition-info.log"), env, { rejection });
    const { target } = definition.merge;
    const branch = await commitSource(repo, commit).defaultBranch!();
    if (branch !== undefined && target !== branch) {
      throw new DefinitionRejected(`invalid factory definition at ${commit.slice(0, 7)}: the merge target is ` +
        `"${target}", not the default branch "${branch}"`);
    }
    return definition;
  } finally {
    process.off("exit", clean);
    clean();
  }
}

const waitsAsIs = () =>
  dbDirs().flatMap(({ db: path }) => {
    const db = openAsIs(path);
    try {
      return runtimeWaitsAsIs(db);
    } finally {
      db.close();
    }
  });

/**
 * After a `churn update`, has the selected release reconcile if a project waits, and says what became of each wait. The
 * switch is done, so nothing here fails the update. Call it once the guard of the switch is released.
 */
export function resumeAfterUpdate(top: string): void {
  try {
    const waiting = waitsAsIs().map(({ repo }) => repo);
    const selection = readSelection(top);
    if (!waiting.length || !selection) return;
    const main = mainOf(runtimeDir(top, selection.current.id));
    const { status } = spawnSync(process.execPath, [main, "reconcile"], {
      stdio: ["ignore", "ignore", "inherit"],
      timeout: RECONCILE_LIMIT_MS,
      killSignal: "SIGKILL",
    });
    if (status !== 0) console.log("the selected release did not reconcile; run `churn reconcile`");
    const left = waitsAsIs();
    for (const repo of new Set(waiting)) {
      const wait = left.find((found) => found.repo === repo);
      console.log(wait ? `${repo} still waits: ${waitMessage(wait)}` : `${repo} no longer waits for a newer release`);
    }
  } catch (error) {
    console.log(`cannot resume a waiting project: ${(error as Error).message}; run \`churn reconcile\``);
  }
}

/**
 * Drops each landed wait whose commit this process's loader reads, and returns those repositories. This process is the
 * selected release. A wait that stays keeps the newest reason that the commit is rejected for. A refused repository's
 * wait stays until it is admitted again. It writes only to stderr, because a caller may print JSON.
 */
export async function clearRuntimeWaits(db: Db): Promise<string[]> {
  const cleared: string[] = [];
  for (const { repo, commit } of runtimeWaits(db)) {
    if (await admission(repo)) continue;
    try {
      await definitionAt(repo, commit, { wt: false });
      if (dropRuntimeWait(db, repo, commit)) cleared.push(repo);
    } catch (error) {
      if (error instanceof DefinitionRejected) setRuntimeWaitReason(db, repo, commit, error.message);
      else console.error(`runtime wait of ${repo}: ${(error as Error).message}`);
    }
  }
  return cleared;
}

/**
 * Decides a wait that a killed or failed merge left unconfirmed: it has landed if its target holds the commit, and
 * never did if not, unless its merge still lives.
 */
export async function settleRuntimeWait(db: Db, repo: string): Promise<"landed" | "dropped" | undefined> {
  const wait = runtimeWait(db, repo);
  if (!wait || wait.landedAt !== null) return undefined;
  // Before the ancestry: a merge that was dead by then has moved the target or never will.
  const lives = mergeUnderWay(db, wait.orderId);
  if (await wtDriver.isAncestor(repo, wait.commit, `refs/heads/${wait.target}`)) {
    setRuntimeWaitLanded(db, repo, wait.commit);
    return "landed";
  }
  if (lives) return undefined;
  return dropRuntimeWait(db, repo, wait.commit) ? "dropped" : undefined;
}
