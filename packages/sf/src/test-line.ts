// The test line of a project (ADR 0050): runs of a repository's checks take turns, first in, first out.
import { createHash } from "node:crypto";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { StatePaths } from "@sf/journal";
import {
  type Db, groupState, joinLine, lineRepos, lineTickets, lock, removeTicket, runnerLives, setTicketGroup, type Ticket,
} from "./db.ts";

const POLL_MS = 200;

/** The lock of ADR 0030, which lets one merge of a repository run at a time. */
export function repoLockPath(paths: StatePaths, repo: string): string {
  return join(paths.root, "merge", `${createHash("sha256").update(repo).digest("hex").slice(0, 16)}.lock`);
}

const ticketOf = (db: Db, repo: string, seq: number) => lineTickets(db, repo).find((ticket) => ticket.seq === seq);

/** Whether the ticket's group may still run (EPERM too). It is signalled only while its leader is the recorded one. */
export function groupRuns(ticket: Pick<Ticket, "group" | "groupStarted">): boolean {
  const state = groupState(ticket);
  if (state === "ended") return false;
  if (state === "led") {
    try {
      process.kill(-ticket.group!, "SIGKILL");
    } catch (error) {
      if (!["ESRCH", "EPERM"].includes((error as NodeJS.ErrnoException).code!)) throw error;
    }
  }
  return true;
}

const lingering = ({ group, orderId }: Ticket) => `waiting for the process group ${group} of ${orderId} to end`;

/** Removes the tickets of runners that are gone, once nothing of their checks runs. */
function sweep(db: Db, repo: string, logged: Set<number>, log: (text: string) => void) {
  for (const { seq } of lineTickets(db, repo).filter((ticket) => !runnerLives(ticket))) {
    // Read again: the runner may have recorded a group before it died. Now its row cannot change.
    const ticket = ticketOf(db, repo, seq);
    if (!ticket) continue;
    if (!groupRuns(ticket)) removeTicket(db, seq);
    else if (!logged.has(seq)) {
      logged.add(seq);
      log(lingering(ticket));
    }
  }
}

/** Sweeps every line without waiting. It logs nothing, because a command's output may be read by a program. */
export function sweepLines(db: Db) {
  for (const repo of lineRepos(db)) sweep(db, repo, new Set(), () => {});
}

function tryLock(path: string): (() => void) | undefined {
  try {
    return lock(path, 0);
  } catch (error) {
    if ((error as { errcode?: number }).errcode !== 5) throw error;
    return undefined;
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
      sweep(db, repo, logged, log);
      // Others may hold the lock too, such as a merge that does not use the line.
      if (lineTickets(db, repo)[0]?.seq === seq && (unlock = tryLock(repoLockPath(paths, repo)))) break;
    }
  } catch (error) {
    removeTicket(db, seq);
    throw error;
  }

  /** Waits until nothing of the newest check runs. */
  async function groupEnded() {
    for (let polls = 0; ; polls++) {
      const ticket = ticketOf(db, repo, seq);
      if (!ticket || !groupRuns(ticket)) return;
      // A group that was just killed is often still there at first.
      if (polls === 1) log(lingering(ticket));
      await sleep(POLL_MS);
    }
  }

  let released: Promise<void> | undefined;
  return {
    async onStart(group: number) {
      // The ticket keeps one group, so the one before must have ended.
      await groupEnded();
      if (released) throw new Error("the turn in the test line was released");
      setTicketGroup(db, seq, group);
    },
    release(): Promise<void> {
      return (released ??= groupEnded().then(() => {
        removeTicket(db, seq);
        unlock!();
      }));
    },
  };
}
