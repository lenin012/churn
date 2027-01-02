import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { HcDriver } from "@churn/contracts";
import type { StatePaths } from "@churn/journal";
import { admission } from "./admission.ts";
import {
  alive, type Db, deadMerges, endLeadRun, foremanOrder, fullCheckRepos, leadRuns, type Merger, mergeUnderWay,
  pendingLandings, pendingRuntimeWaits,
  pendingStops, putBack, recoverRun, releasedOrders, restartMerge, runningFullRun, runtimeWait, settleLost,
  runtimeWaits, setLateSession, settleStopped, settleUnbegun, unfinishedAttempts, type Usage,
} from "./db.ts";
import {
  admittedOrders, fullCheckDetached, mergeDetached, superviseDelegated, wakeDetached, waking, wakeQueued, wakeUnhandled,
  wakeWork,
} from "./detach.ts";
import { askLeadAgain } from "./lead-run.ts";
import { clearRuntimeWaits, settleRuntimeWait } from "./pending-runtime-update.ts";
import { afterLanding, scheduleDue, settleLandings } from "./periodic-full-checks.ts";
import { loadFactory } from "./start.ts";
import { lostReading, settleRejection } from "./rejection.ts";
import { keepCodexMeter } from "./codex-meter.ts";
import { endGroup, sweepLines } from "./test-line.ts";
import { recoverIsolatedReservations } from "./worker-allowance.ts";

/**
 * Ends the attempts that no terminal runs any more and wakes their orders, wakes the orders whose wake after a merge
 * was lost, and releases those held for a run of the lead that has ended. A merge that was killed is started once more,
 * and its order is blocked if that one was killed too. Once all is settled, it fills the free workers from the queue,
 * unless `fill` is false: a wake handles its own order first, and then fills them. With `unhandled`, it also wakes the
 * other open orders with an unhandled event. Only the owner's commands pass it: orders whose wakes keep failing could
 * otherwise wake each other without end. Says whether it freed a worker's place.
 */
export async function reconcile(
  db: Db,
  hc: HcDriver,
  paths: StatePaths,
  { unhandled = false, fill = true } = {},
): Promise<boolean> {
  const led: { orderId: string; slug: string }[] = [];
  // What a refused repository holds, waits for or has in line to merge stays, for when it is admitted again.
  for (const { repo, pid } of leadRuns(db)) {
    if (!alive(pid) && !(await admission(repo))) led.push(...endLeadRun(db, repo, pid, { failed: true }));
  }
  // First, so that the check of a dead merge is stopped before the merge is started again.
  await sweepLines(db, paths);
  for (const { orderId, slug, repo } of deadMerges(db)) {
    if (await admission(repo)) continue;
    let layered = false;
    try {
      layered = Boolean((await loadFactory(repo, undefined, { wt: false })).definition.layeredChecks?.enabled);
    } catch {
      // The merge is still started again, and reports the problem itself.
    }
    const start = (by: Merger) => mergeDetached(paths, { orderId, slug }, by);
    if (restartMerge(db, orderId, start, { layered })) await askLeadAgain(db, paths, repo);
  }
  // A wait whose merge is gone unconfirmed, such as one killed before its push and then given up.
  let dropped = false;
  for (const repo of pendingRuntimeWaits(db)) {
    if (await admission(repo)) continue;
    try {
      if ((await settleRuntimeWait(db, repo)) === "dropped") dropped = true;
    } catch (error) {
      console.error(`runtime wait of ${repo}: ${(error as Error).message}`);
    }
  }
  // Only here, because what follows with `unhandled` wakes all that a cleared wait held back.
  if (unhandled) await resume(db, paths);
  await reconcileFullChecks(db, paths);
  let freed = await recoverIsolatedReservations(db, paths);
  for (const { attemptId } of pendingStops(db)) {
    if (await finishStop(db, hc, paths, attemptId, { fill: false })) freed = true;
  }
  const gone = await settleGone(db, hc, paths);
  const lost = gone.lost;
  freed ||= gone.freed;
  // Skipping locked orders keeps wakes from piling up while a foreman decides, and a wake from waking its own order.
  // A freed place is filled from locked ones too: the wake at work may be past its own start.
  const released = releasedOrders(db).filter((order) => !waking(paths, order));
  const woken = await wakeWork(db, paths, [...released, ...led], { fill, skipLocked: !freed });
  // Locked ones too: an attempt is settled only once, and the wake at work may already have read its last event.
  for (const order of await admittedOrders(db, lost)) {
    if (!woken.some(({ orderId }) => orderId === order.orderId)) wakeDetached(paths, order);
  }
  // A dropped wait held events back too. It is dropped only once, so this wakes nothing without end.
  if (unhandled || dropped) await wakeUnhandled(db, paths, [...woken, ...lost]);
  superviseDelegated(db, paths);
  return freed;
}

/** Clears the waits that this release no longer needs, and does what a waiting project's merge skipped. */
async function resume(db: Db, paths: StatePaths) {
  const commits = new Map(runtimeWaits(db).map(({ repo, commit }) => [repo, commit]));
  for (const repo of await clearRuntimeWaits(db)) {
    for (const step of [() => askLeadAgain(db, paths, repo), () => afterLanding(db, paths, repo, commits.get(repo)!)]) {
      try {
        await step();
      } catch (error) {
        console.error(`resuming ${repo}: ${(error as Error).message}`);
      }
    }
  }
}

/**
 * Settles the landings that a dead merge left, starts a dead periodic run once more, and starts a run that is due. With
 * nothing to do, it only reads the database: a polled roster comes here.
 */
async function reconcileFullChecks(db: Db, paths: StatePaths) {
  for (const repo of fullCheckRepos(db)) {
    if (runtimeWait(db, repo) || (await admission(repo))) continue;
    try {
      // Those of a merge at work are its own.
      if (pendingLandings(db, repo).some(({ orderId }) => !mergeUnderWay(db, orderId))) {
        const { definition } = await loadFactory(repo, undefined, { wt: false });
        await settleLandings(db, repo, `refs/heads/${definition.merge.target}`);
      }
      const run = runningFullRun(db, repo);
      if (run && !run.lives) {
        // The check of a dead run is stopped before the run is started again.
        if (!(await endGroup(() => runningFullRun(db, repo)))) continue;
        recoverRun(db, repo, run.runId, () => fullCheckDetached(paths, run.runId));
      }
      await scheduleDue(db, paths, repo);
    } catch (error) {
      // Left for the next reconcile. Written to stderr, because a caller may print JSON.
      console.error(`full checks of ${repo}: ${(error as Error).message}`);
    }
  }
}

/**
 * Ends what runs for a stopped attempt, and settles it once nothing does. Says whether it settled it. `gaveUp` is for
 * the starter, which will make no terminal any more. It writes only to stderr, because a caller may print JSON.
 */
export async function finishStop(
  db: Db,
  hc: HcDriver,
  paths: StatePaths,
  attemptId: string,
  { gaveUp = false, fill = true } = {},
): Promise<boolean> {
  const pending = () => pendingStops(db).find((stop) => stop.attemptId === attemptId);
  const stop = pending();
  if (!stop) return false;
  // Asked before hc, as in settleGone.
  const mayAppear = !gaveUp && stop.terminal === null && alive(stop.starterPid);
  try {
    // By labels, never by name, which another project's terminal may hold.
    for (const terminal of await hc.list({ "churn.state": paths.root, "churn.attempt": attemptId })) {
      if (terminal.state !== "finished") await hc.kill(terminal.address);
    }
  } catch (error) {
    console.error(`could not stop ${attemptId}: ${(error as Error).message}`);
    return false;
  }
  if (mayAppear) return false;

  if (!(await endGroup(pending))) return false;
  const settled = settleStopped(db, attemptId);
  if (settled && fill) await wakeQueued(db, paths);
  return settled;
}

/** Why a locked database stopped the start, if the wrapper left that in the run directory. */
function lockedStart(runDir: string): string | undefined {
  try {
    const { result, startCause, summary } = JSON.parse(readFileSync(join(runDir, "attempt-result.json"), "utf8"));
    if (result === "not_started" && startCause === "database_locked" && typeof summary === "string") return summary;
  } catch {
    // No file, or an unreadable one: the attempt is settled by what the database holds.
  }
  return undefined;
}

/**
 * Settles the attempts that no terminal runs. A claim whose starter ended before it made a terminal is put back in the
 * queue. One that the allowance ended is settled as such (ADR 0060). The others are settled as not started where no turn
 * had begun and else as lost, and it returns the orders of the lost ones that the foreman has to hear of, and whether it
 * settled any.
 */
async function settleGone(db: Db, hc: HcDriver, paths: StatePaths) {
  // An attempt has no terminal while `churn start` is still making it. Ask about the starter before asking hc,
  // so that a terminal made by a starter that has ended is in hc's answer.
  // A claimed start that a locked database stopped has had its tries, so it is not left to the next wake.
  const stopped = unfinishedAttempts(db, { claimed: true }).filter(({ runDir }) => lockedStart(runDir) !== undefined);
  const gone = [...unfinishedAttempts(db), ...stopped]
    .filter(({ terminal, starterPid }) => terminal !== null || !alive(starterPid));
  let freed = false;
  if (gone.length === 0) return { lost: [], freed };
  const live = new Set((await hc.list({ "churn.state": paths.root })).map((terminal) => terminal.labels["churn.attempt"]));
  const blocked = new Set<string>();
  const lost: string[] = [];
  for (const { attemptId, terminal, runDir } of gone) {
    if (live.has(attemptId)) continue;
    const locked = lockedStart(runDir);
    // A finished terminal too would mean that the worker was launched. A start that a locked database stopped is not
    // queued again: it has had its tries, and waits for the owner.
    if (terminal === null && locked === undefined &&
      !(await hc.list({ "churn.state": paths.root, "churn.attempt": attemptId }, { all: true })).length) {
      if (putBack(db, attemptId, "its starter ended before it made a terminal", null)) {
        freed = true;
        continue;
      }
    }
    let usage: Usage | undefined;
    try {
      const first = await lostReading(runDir);
      // A wrapper that ended between its two writes left the session only here (ADR 0119). The row is completed before
      // it is settled, which would end the chance.
      const { sessionId, transcriptPath } = first?.record ?? {};
      if (sessionId && transcriptPath) setLateSession(db, attemptId, { sessionId, transcriptPath });
      if (first) await keepCodexMeter(paths.top, first.record);
      usage = first?.direction;
      if (first?.rejection) {
        // The agent may outlive its wrapper, and is stopped before what it wrote is taken as final.
        const current = () => unfinishedAttempts(db).find((attempt) => attempt.attemptId === attemptId);
        if (!(await endGroup(current))) continue;
        const ended = await lostReading(runDir);
        usage = ended?.direction;
        if (ended?.rejection) {
          const { record, rejection, direction } = ended;
          const summary = "The session ended on an API error.";
          const ending = { result: "lost" as const, summary, denied: direction!.denied, endedAt: new Date().toISOString() };
          const rejected = await settleRejection(db, paths.top, record, runDir, rejection, ending, direction);
          if (rejected) {
            freed = true;
            if (rejected.newlyBlocked) blocked.add(rejected.newlyBlocked);
            continue;
          }
        }
      }
    } catch (error) {
      // Left for the next reconcile. Written to stderr, because a caller may print JSON.
      console.error(`could not settle ${attemptId}: ${(error as Error).message}`);
      continue;
    }
    const settled = settleUnbegun(db, attemptId, locked);
    if (!settled) {
      if (settleLost(db, attemptId, usage)) {
        lost.push(attemptId);
        freed = true;
      }
      continue;
    }
    freed = true;
    // Its order is blocked, so only the queue and the lead are woken for it.
    if (settled.newlyBlocked) blocked.add(settled.newlyBlocked);
  }
  for (const repo of blocked) await askLeadAgain(db, paths, repo);
  const orders = new Map(lost.flatMap((attemptId) => foremanOrder(db, attemptId) ?? []).map((o) => [o.orderId, o]));
  return { lost: [...orders.values()], freed };
}
