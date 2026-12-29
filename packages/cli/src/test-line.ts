// The test line of a project (ADR 0050): runs of a repository's checks take turns. Merges and diagnostics each go in
// the order they joined; `grantOrder` decides between the two.
import { createHash } from "node:crypto";
import { closeSync, mkdirSync, openSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { StatePaths } from "@churn/journal";
import {
  type Db, grantTurn, groupState, joinLine, lineRepos, lineTickets, lock, projectedLine, removeTicket, runnerLives,
  setTicketGroup, type Ticket,
} from "./db.ts";

const POLL_MS = 200;
/** How long a check has to end by itself after TERM. */
export const KILL_GRACE_MS = 5_000;

/** The lock of ADR 0030, which lets one merge of a repository run at a time. */
export function repoLockPath(paths: StatePaths, repo: string): string {
  return join(paths.root, "merge", `${createHash("sha256").update(repo).digest("hex").slice(0, 16)}.lock`);
}

const ticketOf = (db: Db, repo: string, seq: number) => lineTickets(db, repo).find((ticket) => ticket.seq === seq);

/**
 * Whether the ticket's group may still run (EPERM too). It is signalled only while its leader is the recorded one, with
 * what `signalOf` then says, if anything. `termSent` is called once a TERM has gone out.
 */
export function groupRuns(
  ticket: Pick<Ticket, "group" | "groupStarted">,
  signalOf: () => NodeJS.Signals | undefined = () => "SIGKILL",
  termSent: () => void = () => {},
): boolean {
  const state = groupState(ticket);
  if (state === "ended") return false;
  if (state === "led") {
    const signal = signalOf();
    // Asked again, so that no time passes between the proof and the signal.
    if (signal && groupState(ticket) === "led") {
      try {
        process.kill(-ticket.group!, signal);
        if (signal === "SIGTERM") termSent();
      } catch (error) {
        if (!["ESRCH", "EPERM"].includes((error as NodeJS.ErrnoException).code!)) throw error;
      }
    }
  }
  return true;
}

const GROUP_MS = 5_000;

/**
 * Ends the recorded group and waits for it. Says whether nothing of it runs: not after 5s, and not once `current` has no
 * record any more.
 *
 * The group is killed at once, without the grace of the test line: an attempt records the group of its agent or of a
 * check, and its record does not say which. `GROUP_MS` bounds only the wait for it, at 5s.
 */
export async function endGroup(current: () => Pick<Ticket, "group" | "groupStarted"> | undefined): Promise<boolean> {
  for (const deadline = Date.now() + GROUP_MS; ; await sleep(50)) {
    // Read again: the wrapper may have recorded a group before it died.
    const attempt = current();
    if (!attempt) return false;
    if (!groupRuns(attempt)) return true;
    if (Date.now() >= deadline) return false;
  }
}

/** When the ticket's group was first asked to end, as the time of this file, which all processes share. */
const stopPath = (paths: StatePaths, seq: number) => join(paths.root, "merge", `stop-${seq}`);

/** Creates the file from whose time the grace runs, unless it is there. Only for a TERM that has gone out. */
function startGrace(path: string) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  try {
    closeSync(openSync(path, "wx", 0o600));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
}

/**
 * TERM until one is noted as sent, then nothing while the grace runs, and KILL after it. A process that dies between
 * its TERM and the note leaves the next one to send TERM again.
 */
function stopSignal(path: string): NodeJS.Signals | undefined {
  const asked = statSync(path, { throwIfNoEntry: false })?.mtimeMs;
  if (asked === undefined) return "SIGTERM";
  return Date.now() - asked >= KILL_GRACE_MS ? "SIGKILL" : undefined;
}

/** Stops the ticket's group and says whether it may still run. */
function stopRuns(paths: StatePaths, ticket: Ticket): boolean {
  const path = stopPath(paths, ticket.seq);
  return groupRuns(ticket, () => stopSignal(path), () => startGrace(path));
}

/** The stop file of each group that a turn of this process has registered. */
const registered = new Map<number, string>();

/**
 * Notes that TERM has just gone to a group of this process's turn, so that whoever stops it after this process has died
 * joins that grace. Best effort: a file that cannot be written does not stop the caller's cleanup, and a later sweep
 * then begins with TERM again.
 */
export function noteStop(group: number) {
  const path = registered.get(group);
  if (path === undefined) return;
  try {
    startGrace(path);
  } catch (error) {
    console.error(`could not note the stop of the process group ${group}: ${(error as Error).message}`);
  }
}

const forgetStop = (paths: StatePaths, seq: number) => rmSync(stopPath(paths, seq), { force: true });

function leaveLine(db: Db, paths: StatePaths, seq: number) {
  removeTicket(db, seq);
  forgetStop(paths, seq);
}

const lingering = ({ group, orderId }: Ticket) => `waiting for the process group ${group} of ${orderId} to end`;

/**
 * Removes the tickets of runners that are gone, once nothing of their checks runs. Says whether it left a group that it
 * can still signal.
 */
function sweep(db: Db, paths: StatePaths, repo: string, logged: Set<number>, log: (text: string) => void): boolean {
  let stopping = false;
  for (const { seq } of lineTickets(db, repo).filter((ticket) => !runnerLives(ticket))) {
    // Read again: the runner may have recorded a group before it died. Now its row cannot change.
    const ticket = ticketOf(db, repo, seq);
    if (!ticket) continue;
    if (!stopRuns(paths, ticket)) leaveLine(db, paths, seq);
    else {
      stopping ||= groupState(ticket) === "led";
      if (!logged.has(seq)) {
        logged.add(seq);
        log(lingering(ticket));
      }
    }
  }
  return stopping;
}

/**
 * Sweeps every line. It waits only while it stops a group, so that a caller that ends soon does not leave out the KILL.
 * It logs nothing, because a command's output may be read by a program.
 */
export async function sweepLines(db: Db, paths: StatePaths) {
  // A bound for a group that not even KILL ends.
  for (const deadline = Date.now() + 2 * KILL_GRACE_MS; ; await sleep(POLL_MS)) {
    let stopping = false;
    for (const repo of lineRepos(db)) stopping = sweep(db, paths, repo, new Set(), () => {}) || stopping;
    if (!stopping || Date.now() >= deadline) return;
  }
}

function tryLock(path: string): (() => void) | undefined {
  try {
    return lock(path, 0);
  } catch (error) {
    if ((error as { errcode?: number }).errcode !== 5) throw error;
    return undefined;
  }
}

/** Waits for the repository's lock without a place in the line, for work that has no order. */
export async function waitForRepoLock(paths: StatePaths, repo: string, log: (text: string) => void = console.log) {
  for (let polls = 0; ; polls++) {
    const unlock = tryLock(repoLockPath(paths, repo));
    if (unlock) return unlock;
    if (!polls) log(`waiting for the merges of ${repo}`);
    await sleep(POLL_MS);
  }
}

/**
 * Waits for this process's turn, then for the repository's lock. A ticket that another process reserved for this one
 * with `joinLine` keeps its place. The caller must not hold an order's `wake.lock`, because the wait can be long.
 *
 * Give `onStart` to each check that runs in the turn, one check at a time, and call `release` before `db` is closed.
 */
export async function takeTurn(
  db: Db,
  paths: StatePaths,
  { orderId, repo, log = console.log }: { orderId: string; repo: string; log?: (text: string) => void },
) {
  const seq = joinLine(db, { orderId, repo, pid: process.pid });
  let unlock: (() => void) | undefined;
  try {
    for (const logged = new Set<number>(); ; await sleep(POLL_MS)) {
      sweep(db, paths, repo, logged, log);
      if (projectedLine(db, repo)[0]?.seq !== seq) continue;
      // Others may hold the lock too, such as a merge that does not use the line. The lock comes first, so that a wait
      // for them is not a grant.
      if (!(unlock = tryLock(repoLockPath(paths, repo)))) continue;
      if (grantTurn(db, repo, seq)) break;
      unlock();
      unlock = undefined;
    }
  } catch (error) {
    leaveLine(db, paths, seq);
    unlock?.();
    throw error;
  }

  /** Waits until nothing of the newest check runs. */
  async function groupEnded() {
    for (let polls = 0; ; polls++) {
      const ticket = ticketOf(db, repo, seq);
      if (!ticket || !stopRuns(paths, ticket)) return;
      // A group that was just signalled is often still there at first.
      if (polls === 1) log(lingering(ticket));
      await sleep(POLL_MS);
    }
  }

  let released: Promise<void> | undefined;
  let current: number | undefined;
  const unregister = () => current !== undefined && registered.delete(current);
  return {
    async onStart(group: number): Promise<void> {
      // The ticket keeps one group, so the one before must have ended.
      await groupEnded();
      if (released) throw new Error("the turn in the test line was released");
      // The new group has a grace of its own.
      forgetStop(paths, seq);
      setTicketGroup(db, seq, group);
      unregister();
      registered.set((current = group), stopPath(paths, seq));
    },
    release(): Promise<void> {
      return (released ??= groupEnded().then(() => {
        unregister();
        leaveLine(db, paths, seq);
        unlock!();
      }));
    },
  };
}
