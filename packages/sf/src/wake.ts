// `sf wake` starts a background `sf wake-run`, unless a wake or a merge is at work on the order. `sf wake-run` handles
// the events of the order, then exits (ADR 0026).
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { HcDriver, HcTerminal } from "@sf/contracts";
import { createHcDriver } from "@sf/hc";
import { lastRunDir, type StatePaths } from "@sf/journal";
import { excerpt } from "./check-log.ts";
import {
  addForemanRun, addMerge, blockIfIdle, blockOrder, blockRejected, claimTask, type Db, type Event, failRun, heldForLead,
  isLanding, lock, locked, mergeDecided, type MergeFailure, newestCheckFailure, nextEvent, openDb, type Order, orderById,
  orderHistory, queuedStart, removeForemanRun, repairStep, setNotStarted, setStarter, setTerminal, settleEvent,
  unstartedAttempt, waitsFor, wasDecided,
} from "./db.ts";
import { mergeDetached, wakeDetached, wakeQueued } from "./detach.ts";
import { askLeadAgain } from "./lead-run.ts";
import { runPi } from "./pi.ts";
import { eventPrompt } from "./prompt.ts";
import { reconcile } from "./reconcile.ts";
import { reviewRole, verifyRole } from "./review.ts";
import { type Factory, launchAttempt, loadFactory, ofAnotherProject, terminalName } from "./start.ts";
import { pathsOfOrder } from "./state.ts";

const CLOSING_MS = 30_000;
const LOG_LINES = 40;
const LOG_CHARS = 32_000;

function log(text: string) {
  for (const line of text.split("\n")) console.log(`${new Date().toISOString()} ${line}`);
}

const workerRoles = ({ roles, foreman }: Factory["definition"]) =>
  Object.values(roles).filter((role) => role.name !== foreman && !["curator", "lead", "driver"].includes(role.kind));

/** Asks the model about one event. Returns the last line it said. */
async function ask(db: Db, paths: StatePaths, order: Order, event: Event): Promise<string> {
  const { definition } = await loadFactory(order.repo);
  const roles = Object.fromEntries(
    workerRoles(definition).map((role) => {
      const checks = Object.values(definition.stages).flatMap((stage) => (stage.role === role.name ? stage.checks : []));
      return [role.name, { minutes: role.limits.minutes, checks: [...new Set(checks)] }];
    }),
  );
  const { attempts, workers } = definition.limits;
  const context = {
    state: paths.root,
    order: order.orderId,
    slug: order.slug,
    event: event.eventId,
    wakePid: process.pid,
    roles,
    attempts,
    workers,
    merge: definition.merge.policy === "auto",
    review: reviewRole(definition),
    verify: verifyRole(definition),
  };
  const prompt = eventPrompt(orderHistory(db, order.orderId), event, {
    roles: Object.keys(roles),
    attempts,
    review: Boolean(context.review),
  });
  addForemanRun(db, order.orderId);
  try {
    return await runPi(definition.roles[definition.foreman]!, context, paths, prompt);
  } finally {
    removeForemanRun(db, order.orderId);
  }
}

const failedCheck = (what: string, logPath: string, maxChars: number) =>
  `## ${what}. From its log:\n\nWhole log: ${resolve(logPath)}\nThe end of a log may show only the last package, so read the whole log for other failures.\n\n~~~~\n${excerpt(logPath, LOG_LINES, maxChars)}\n~~~~`;

/** Whether the event ended a landing order's work with every task passed, which leaves nothing to decide. */
const landingDone = (db: Db, orderId: string, { kind, payload }: Event) =>
  kind === "attempt_ended" &&
  payload.outcome === "done" &&
  isLanding(db, orderId) &&
  orderHistory(db, orderId).tasks.every((task) => task.state === "passed");

/** The terminal of an earlier attempt may still be closing, and holds the plain or the suffixed name. */
async function freeName(hc: HcDriver, order: string, role: string, state: string) {
  const names = [terminalName(order, role), terminalName(order, role, state)];
  const closing = (t: HcTerminal) => t.state !== "finished" && names.includes(t.name!) && !ofAnotherProject(t, state);
  for (const deadline = Date.now() + CLOSING_MS; Date.now() < deadline; await sleep(100)) {
    if (!(await hc.list({})).some(closing)) return;
  }
}

/** Starts the worker of the attempt that the event claimed, unless it has been started. */
async function startClaimed(db: Db, hc: HcDriver, paths: StatePaths, order: Order, event: Event) {
  const attempt = unstartedAttempt(db, event.eventId);
  if (!attempt) return;
  const { attemptId: id, role, checks, runDir, startedAt } = attempt;
  // A wake killed after hc made the terminal did not write it down.
  const [made] = await hc.list({ "sf.state": paths.root, "sf.attempt": id }, { all: true });
  if (made) return setTerminal(db, id, made.address);

  setStarter(db, id);
  try {
    const factory = await loadFactory(order.repo);
    // A verifier's retry has another event, and must still be told what the merge found.
    const merge: MergeFailure | undefined = factory.definition.roles[role]?.kind === "verify"
      ? newestCheckFailure(db, order.orderId)
      : event.kind === "merge_failed" ? event.payload : undefined;
    const { target } = factory.definition.merge;
    const mergeChecks = merge?.cause === "check" ? merge.checks : [];
    // Shared by every log excerpt of the brief.
    const logChars = Math.floor(LOG_CHARS / (attempt.failedChecks.length + mergeChecks.length));
    const brief = [
      attempt.brief.trim(),
      ...(attempt.note ? [`## Note\n\n${attempt.note}`] : []),
      // The reviewer that reads the fix judges it anew.
      ...(attempt.findings && role !== reviewRole(factory.definition)
        ? [`## The review asked for changes. Its findings:\n\n${attempt.findings}`]
        : []),
      ...attempt.failedChecks.map((check) =>
        failedCheck(`The last attempt failed the check \`${check.name}\``, check.logPath, logChars),
      ),
      ...(merge?.cause === "check" ? merge.checks.map((check) =>
        failedCheck(
          `The merge failed the check \`${check.name}\` on the commit \`${merge.commit}\` rebased onto ${target} ` +
            `(full log: \`${check.logPath}\`)`,
          check.logPath,
          logChars,
        ),
      ) : []),
    ].join("\n\n");
    await freeName(hc, order.slug, role, paths.root);
    const claimed = { id, order: order.slug, role, repo: order.repo, title: order.title, brief, checks, runDir, startedAt };
    const terminal = await launchAttempt({ db, hc, paths, factory }, claimed);
    log(`started ${id} on terminal ${terminal}`);
  } catch (error) {
    const reason = (error as Error).message;
    // launchAttempt has marked it, unless the failure came before it.
    setNotStarted(db, id, reason);
    blockOrder(db, order.orderId, reason, repairStep(order.orderId, "the factory, the worktree or the launcher"));
    log(`could not start ${id}: ${reason}`);
    // The claimed place is free again, and no attempt end will say so.
    wakeQueued(db, paths);
  }
}

/** Claims and starts the order's queued start, if a worker is free for it. */
async function startQueued(db: Db, hc: HcDriver, paths: StatePaths, orderId: string) {
  const queued = queuedStart(db, orderId);
  if (!queued) return;
  const order = orderById(db, orderId);
  // The next in the queue is woken, so that one order that cannot start does not hold up the rest.
  const giveUp = (reason: string) => {
    blockOrder(db, orderId, reason, repairStep(orderId, "the factory, the worktree or the launcher"));
    log(`could not start the queued task ${queued.n}: ${reason}`);
    wakeQueued(db, paths);
  };

  let factory: Factory;
  try {
    factory = await loadFactory(order.repo);
  } catch (error) {
    return giveUp((error as Error).message);
  }
  const { limits } = factory.definition;
  mkdirSync(paths.attempts(order.slug), { recursive: true, mode: 0o700 });
  const claim = claimTask(db, {
    orderId,
    n: queued.n,
    note: queued.note,
    eventId: queued.event.eventId,
    starterPid: process.pid,
    attempts: limits.attempts,
    workers: limits.workers,
    minutes: Object.fromEntries(
      workerRoles(factory.definition).map((role) => [role.name, role.limits.minutes]),
    ),
    lastRunDir: (role) => lastRunDir(paths.attempts(order.slug), role),
    runDir: paths.attempt,
    fromQueue: true,
  });
  if ("refused" in claim) return giveUp(claim.refused);
  if ("queued" in claim) return log(`task ${queued.n} still waits for a free worker`);
  await startClaimed(db, hc, paths, order, queued.event);
}

export function wake(orderId: string): void {
  const paths = pathsOfOrder(orderId);
  const db = openDb(paths.db);
  const { slug } = orderById(db, orderId);
  db.close();
  const started = !locked(join(paths.order(slug), "wake.lock"));
  if (started) wakeDetached(paths, { orderId, slug });
  console.log(JSON.stringify({ order: orderId, slug, started }));
}

export async function wakeRun(orderId: string): Promise<void> {
  const paths = pathsOfOrder(orderId);
  const db = openDb(paths.db);
  const hc = createHcDriver();
  let unlock: (() => void) | undefined;
  try {
    const { repo, slug } = orderById(db, orderId);
    unlock = lock(join(paths.order(slug), "wake.lock"));
    log(`wake ${orderId}`);
    await reconcile(db, hc, paths);
    const { state } = orderById(db, orderId);
    if (heldForLead(db, orderId)) return log(`${orderId} waits for the lead`);
    // Its events stay unsettled, so that the wake after the last merge handles them.
    const waits = waitsFor(db, orderId);
    if (waits.length) return log(`${orderId} waits for ${waits.map((w) => `${w.order} (${w.state})`).join(", ")}`);
    await startQueued(db, hc, paths, orderId);

    let said = "";
    for (let event: Event | undefined; (event = nextEvent(db, orderId)); ) {
      const order = orderById(db, orderId);
      const landing = order.state !== "merged" && landingDone(db, orderId, event);
      // A merged order has nothing left to decide.
      if (order.state !== "merged" && !landing && !wasDecided(db, event.eventId)) {
        const rejected = blockRejected(db, orderId, event.eventId);
        if (rejected) {
          log(rejected);
          continue;
        }
        log(`asking the foreman about ${event.eventId}`);
        try {
          said = await ask(db, paths, order, event);
        } catch (error) {
          const reason = `foreman failed: ${(error as Error).message.replace(/\s*\n\s*/g, " ")}`;
          failRun(db, orderId, event.eventId, reason);
          log(reason);
          // A claimed place may be free again, with no attempt end to say so.
          wakeQueued(db, paths);
          break;
        }
        log(`the foreman says: ${said}`);
      }
      await startClaimed(db, hc, paths, order, event);
      // The merge takes the order's lock, so it runs once this wake has ended.
      if (landing || mergeDecided(db, event.eventId)) {
        const { definition } = await loadFactory(order.repo);
        // Under a manual policy the owner merges a landing order.
        if (!landing || definition.merge.policy === "auto") {
          const review = Boolean(reviewRole(definition));
          const refusal = addMerge(db, orderId, "foreman", () => mergeDetached(paths, order, "foreman"), { review });
          if (refusal) log(`no merge: ${refusal}`);
        }
      }
      settleEvent(db, event.eventId);
    }
    const reason = `foreman took no action: ${said}`;
    // A definition that no longer loads leaves the rule of a factory without a review.
    const review = await loadFactory(repo).then(({ definition }) => Boolean(reviewRole(definition)), () => false);
    if (blockIfIdle(db, orderId, reason, review)) log(reason);
    // Whatever blocked it during this wake, the orders that wait for it need the lead.
    if (state === "open" && orderById(db, orderId).state === "blocked") await askLeadAgain(db, paths, repo);
  } catch (error) {
    log((error as Error).message);
    process.exitCode = 1;
  } finally {
    await hc.close();
    db.close();
    unlock?.();
  }
}
