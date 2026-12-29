// The check turn of a project: the declared checks of `churn update` and a periodic full run of one main checkout do
// not run at the same time (ADR 0109). It is a lock of its own, not a turn in the test line, so no landing waits for it.
import { createHash } from "node:crypto";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { groupState, lock, startTime } from "./db.ts";
import { mainCheckoutOf } from "./driver-project.ts";
import { groupRuns, KILL_GRACE_MS } from "./test-line.ts";

const POLL_MS = 200;

interface Group {
  group: number;
  groupStarted: string | null;
}

/** It outlives a killed holder, so that the next one can end the checks that the holder left. */
interface Holder {
  suite: "update" | "periodic";
  commit: string;
  pid: number;
  started: string;
  groups: Group[];
}

function readHolder(path: string): Holder | undefined {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/** Waits until nothing of the groups runs: TERM, and KILL after the grace, to each one whose leader is still there. */
async function groupsEnded(groups: Group[]) {
  const asked = new Map<number, number>();
  for (let polls = 0; ; polls++) {
    groups = groups.filter((group) =>
      groupRuns(
        group,
        () => {
          const at = asked.get(group.group);
          if (at === undefined) return "SIGTERM";
          return Date.now() - at >= KILL_GRACE_MS ? "SIGKILL" : undefined;
        },
        () => asked.set(group.group, Date.now()),
      ));
    if (!groups.length) return;
    // A group that was just signalled is often still there at first.
    if (polls === 1) {
      for (const { group } of groups) console.log(`waiting for the process group ${group} of an earlier check to end`);
    }
    await sleep(POLL_MS);
  }
}

/**
 * Waits for the check turn of the project of `repo`. Give `onStart` to each check that runs in the turn, and call
 * `release` once they have run.
 */
export async function takeCheckTurn(top: string, repo: string, { suite, commit }: Pick<Holder, "suite" | "commit">) {
  const key = createHash("sha256").update(mainCheckoutOf(repo)).digest("hex").slice(0, 16);
  const dir = join(top, "check-turns", key);
  const path = join(dir, "holder.json");
  const record = (holder: Holder) => {
    writeFileSync(`${path}.tmp`, JSON.stringify(holder), { mode: 0o600 });
    renameSync(`${path}.tmp`, path);
  };

  // An exit runs the cleanup of the caller, which a signal alone would skip.
  const abandon = () => process.exit(1);
  const signals = (["SIGHUP", "SIGTERM", "SIGINT"] as const).filter((signal) => process.listenerCount(signal) === 0);
  for (const signal of signals) process.on(signal, abandon);

  let unlock: (() => void) | undefined;
  let holder: Holder;
  try {
    for (let told = false; ; await sleep(POLL_MS)) {
      try {
        unlock = lock(join(dir, "turn.sqlite"), 0);
        break;
      } catch (error) {
        if ((error as { errcode?: number }).errcode !== 5) throw error;
      }
      if (told) continue;
      const other = readHolder(path);
      if (!other || startTime(other.pid) !== other.started) continue;
      told = true;
      const what = other.suite === "periodic" ? "the project's periodic full run of" : "the checks of `churn update` to";
      console.log(`waiting for ${what} ${other.commit} (process ${other.pid}) to end`);
    }
    const left = (readHolder(path)?.groups ?? []).filter((group) => groupState(group) !== "ended");
    // Before the wait, so that the groups stay recorded if this process dies too.
    holder = { suite, commit, pid: process.pid, started: startTime(process.pid)!, groups: left };
    record(holder);
    await groupsEnded(left);
  } catch (error) {
    unlock?.();
    throw error;
  } finally {
    for (const signal of signals) process.off(signal, abandon);
  }

  return {
    /** It does not wait, because the time limit of the check already runs. */
    onStart(group: number) {
      holder.groups = [
        ...holder.groups.filter((earlier) => groupState(earlier) !== "ended"),
        { group, groupStarted: startTime(group) ?? null },
      ];
      record(holder);
    },
    async release() {
      try {
        await groupsEnded(holder.groups);
        rmSync(path, { force: true });
      } finally {
        unlock!();
      }
    },
  };
}
