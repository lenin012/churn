// `churn wake` starts a background `churn wake-run`, unless a wake or a merge is at work on the order. `churn wake-run` handles
// the events of the order, then exits (ADR 0026).
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { HcDriver, HcTerminal } from "@churn/contracts";
import { LaneError } from "@churn/definition";
import { createHcDriver } from "@churn/hc";
import { lastRunDir, type StatePaths } from "@churn/journal";
import { assertRecordAdmitted } from "./admission.ts";
import { excerpt } from "./check-log.ts";
import {
  addForemanRun, addMerge, blockIfIdle, blockOrder, blockRejected, claimTask, type Db, type Event, failRun, HELD,
  heldForLead, homePatchOf, isLanding, lock, locked, mergeDecided, type MergeFailure, newestCheckFailure, nextEvent, oneOrderFeature,
  openDb, type Order, orderById, orderHistory, originEvent, ownerHold, pendingStops, queuedStart, recheckClaim,
  removeForemanRun,
  repairStep, setNotStarted, setStarter, setTerminal, settleUnlessHeld, unstartedAttempt, waitsFor, wasDecided,
} from "./db.ts";
import { currentAuthority, spendOn } from "./delegated-spend.ts";
import { DelegationError } from "./delegation.ts";
import { mergeDetached, superviseDelegated, wakeDetached, wakeQueued } from "./detach.ts";
import { dropPatchWorktree } from "./home-patch.ts";
import { askLeadAgain } from "./lead-run.ts";
import { landingDefinition, OwnerStepError, refuseRemovedLane } from "./merge.ts";
import { piAccess, runPi } from "./pi.ts";
import { eventPrompt } from "./prompt.ts";
import { finishStop, reconcile } from "./reconcile.ts";
import { reviewRole, verifyRole } from "./review.ts";
import { type Factory, launchAttempt, loadFactory, ofAnotherProject, terminalName, testForemanPi } from "./start.ts";
import { pathsOfOrder } from "./state.ts";
import { startAllowances, workerRoles } from "./worker-allowance.ts";

const CLOSING_MS = 30_000;
const LOG_LINES = 40;
const LOG_CHARS = 32_000;

function log(text: string) {
  for (const line of text.split("\n")) console.log(`${new Date().toISOString()} ${line}`);
}

/** Asks the model about one event. Returns the last line it said. */
async function ask(db: Db, paths: StatePaths, order: Order, event: Event): Promise<string> {
  const factory = await loadFactory(order.repo, order.homeCommit, { lane: order.lane });
  const { definition } = factory;
  const access = piAccess(factory.config, definition.account, definition.roles[definition.foreman]!);
  const roles = Object.fromEntries(
    workerRoles(definition).map((role) => {
      const checks = Object.values(definition.stages).flatMap((stage) => (stage.role === role.name ? stage.checks : []));
      return [role.name, { minutes: role.limits.minutes, checks: [...new Set(checks)] }];
    }),
  );
  const { attempts, workers } = definition.limits;
  // An order that returns a patch is only planned and implemented, and nothing of it is reviewed or merged.
  const patch = homePatchOf(db, order.orderId);
  if (patch) {
    for (const { name, kind } of workerRoles(definition)) {
      if (kind !== "spec" && kind !== "implement") delete roles[name];
    }
    for (const role of Object.values(roles)) role.checks = [];
  }
  const context = {
    state: paths.root,
    order: order.orderId,
    slug: order.slug,
    event: event.eventId,
    wakePid: process.pid,
    lane: order.lane,
    roles,
    attempts,
    workers,
    merge: !patch && definition.merge.policy === "auto",
    review: patch ? undefined : reviewRole(definition),
    verify: patch ? undefined : verifyRole(definition),
    allowance: await startAllowances(factory, order.repo, paths.top, Object.keys(roles)),
  };
  const prompt = eventPrompt(orderHistory(db, order.orderId), event, {
    roles: Object.keys(roles),
    attempts,
    review: Boolean(context.review),
    lane: order.lane === null ? undefined : { id: order.lane, goal: definition.lanes![order.lane]!.goal, definition },
  });
  addForemanRun(db, order.orderId);
  try {
    const spend = spendOn(db, { launchId: randomUUID(), subjectId: order.orderId, kind: "foreman" },
      () => currentAuthority(order.repo, definition));
    // Never `CHURN_PI`: only an isolated test takes pi's place.
    return await runPi(definition.roles[definition.foreman]!, context, paths, prompt, { ...access, spend, command: testForemanPi() });
  } finally {
    removeForemanRun(db, order.orderId);
  }
}

const failedCheck = (what: string, logPath: string, maxChars: number) =>
  `## ${what}. From its log:\n\nWhole log: ${resolve(logPath)}\nThe end of a log may show only the last package, so read the whole log for other failures.\n\n~~~~\n${excerpt(logPath, LOG_LINES, maxChars)}\n~~~~`;

/** Whether the event ended a landing order's work with every task passed or retired, which leaves nothing to decide. */
const landingDone = (db: Db, orderId: string, { kind, payload }: Event) =>
  kind === "attempt_ended" &&
  payload.outcome === "done" &&
  isLanding(db, orderId) &&
  orderHistory(db, orderId).tasks.every((task) => task.state === "passed" || task.retired);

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
  const [made] = await hc.list({ "churn.state": paths.root, "churn.attempt": id }, { all: true });
  if (made) return setTerminal(db, id, made.address);

  setStarter(db, id);
  try {
    const factory = await loadFactory(order.repo, order.homeCommit, { lane: order.lane });
    // A verifier's retry has another event, and must still be told what the merge found.
    // So must a retry after an attempt that the allowance ended.
    const origin = originEvent(db, event);
    const merge: MergeFailure | undefined = factory.definition.roles[role]?.kind === "verify"
      ? newestCheckFailure(db, order.orderId)
      : origin.kind === "merge_failed" ? origin.payload : undefined;
    const { target } = factory.definition.merge;
    const mergeChecks = merge?.cause === "check" ? merge.checks : [];
    // Shared by every log excerpt of the brief.
    const logChars = Math.floor(LOG_CHARS / (attempt.failedChecks.length + mergeChecks.length));
    const brief = [
      attempt.brief.trim(),
      ...(attempt.note ? [`## Note\n\n${attempt.note}`] : []),
      // The reviewer that reads the fix judges it anew.
      // The tester-fixer of a one-order feature has the whole review in its own section.
      ...(attempt.findings && role !== reviewRole(factory.definition) && !oneOrderFeature(db, order.orderId)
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
    // Read again, because the claim may be old by now.
    const allowance = (await startAllowances(factory, order.repo, paths.top, [role]))[role];
    const refusal = allowance && recheckClaim(db, id, allowance);
    if (refusal) {
      // One that could not be put back must not stay running. One that the owner stopped is left to the stop.
      if (unstartedAttempt(db, event.eventId)?.attemptId === id) setNotStarted(db, id, refusal);
      log(`did not start ${id}: ${refusal}`);
      // Not this order, whose wake would only be refused again. A locked one too: its wake may be past its own start.
      await wakeQueued(db, paths, { except: [order.orderId] });
      return;
    }
    const claimed = { id, order: order.slug, role, repo: order.repo, title: order.title, brief, checks, runDir, startedAt };
    const terminal = await launchAttempt({ db, hc, paths, factory }, claimed);
    if (terminal !== null) log(`started ${id} on terminal ${terminal}`);
  } catch (error) {
    const reason = (error as Error).message;
    // launchAttempt has marked it, unless the failure came before it. One that the owner stopped is no failure.
    if (!setNotStarted(db, id, reason)) return log(`${id} was stopped by the owner before it started: ${reason}`);
    const step = error instanceof DelegationError
      ? error.step
      : repairStep(order.orderId, "the factory, the worktree or the launcher");
    blockOrder(db, order.orderId, reason, step, error instanceof DelegationError ? "grant" : "not_started");
    log(`could not start ${id}: ${reason}`);
    // The claimed place is free again, and no attempt end will say so.
    await wakeQueued(db, paths, { except: [order.orderId] });
  }
}

/**
 * Settles the stopped attempts that this process claimed and made no terminal for. No other process may, while this one
 * lives.
 */
async function giveUpStopped(db: Db, hc: HcDriver, paths: StatePaths) {
  for (const { attemptId, terminal, starterPid } of pendingStops(db)) {
    if (terminal === null && starterPid === process.pid) await finishStop(db, hc, paths, attemptId, { gaveUp: true });
  }
}

/** Claims and starts the order's queued start, if a worker is free for it. */
async function startQueued(db: Db, hc: HcDriver, paths: StatePaths, orderId: string) {
  const queued = queuedStart(db, orderId);
  if (!queued) return;
  const order = orderById(db, orderId);
  // The rest of the queue is woken after this, so that one order that cannot start does not hold it up.
  const giveUp = (reason: string) => {
    blockOrder(db, orderId, reason, repairStep(orderId, "the factory, the worktree or the launcher"));
    log(`could not start the queued task ${queued.n}: ${reason}`);
  };

  let factory: Factory;
  try {
    factory = await loadFactory(order.repo, order.homeCommit, { lane: order.lane });
  } catch (error) {
    return giveUp((error as Error).message);
  }
  const { limits } = factory.definition;
  mkdirSync(paths.attempts(order.slug), { recursive: true, mode: 0o700 });
  const task = orderHistory(db, orderId).tasks.find((t) => t.n === queued.n);
  const allowance = await startAllowances(factory, order.repo, paths.top, task ? [task.role] : []);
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
    allowance,
  });
  if ("refused" in claim) return giveUp(claim.refused);
  if ("queued" in claim) return log(`task ${queued.n} still waits for ${claim.why ? `the allowance: ${claim.why}` : "a free worker"}`);
  await startClaimed(db, hc, paths, order, queued.event);
}

export async function wake(orderId: string): Promise<void> {
  const paths = pathsOfOrder(orderId);
  await assertRecordAdmitted(paths, { order: orderId });
  const db = openDb(paths.db);
  const { slug } = orderById(db, orderId);
  db.close();
  const started = !locked(join(paths.order(slug), "wake.lock"));
  if (started) wakeDetached(paths, { orderId, slug });
  console.log(JSON.stringify({ order: orderId, slug, started }));
}

export async function wakeRun(orderId: string): Promise<void> {
  const paths = pathsOfOrder(orderId);
  await assertRecordAdmitted(paths, { order: orderId });
  const db = openDb(paths.db);
  const hc = createHcDriver();
  let unlock: (() => void) | undefined;
  try {
    const { repo, slug, lane, homeCommit } = orderById(db, orderId);
    unlock = lock(join(paths.order(slug), "wake.lock"));
    log(`wake ${orderId}`);
    const freed = await reconcile(db, hc, paths, { fill: false });
    const { state } = orderById(db, orderId);
    // A held or waiting order keeps its events unsettled, so that the wake after the release or the merge handles them.
    const waits = waitsFor(db, orderId);
    const stays = heldForLead(db, orderId)
      ? `${orderId} waits for the lead`
      : ownerHold(db, orderId)
        ? `the owner holds ${orderId}`
        : waits.length
          ? `${orderId} waits for ${waits.map((w) => `${w.order} (${w.state})`).join(", ")}`
          : undefined;
    if (stays === undefined) await startQueued(db, hc, paths, orderId);
    // After the own start, whose place in the queue is its own to take. A wake that failed fills nothing.
    await wakeQueued(db, paths, { except: [orderId], skipLocked: !freed });
    if (stays !== undefined) return log(stays);

    let said = "";
    const idleReason = () => `foreman took no action: ${said}`;
    // A definition that no longer loads leaves the rule of a factory without a review. The foreman of an order whose lane
    // was removed still works by the pinned one.
    const hasReview = () =>
      loadFactory(repo, undefined, { lane })
        .catch((error) => {
          if (!(error instanceof LaneError)) throw error;
          return loadFactory(repo, homeCommit, { lane });
        })
        .then(({ definition }) => Boolean(reviewRole(definition)), () => false);
    // An order that was never handed to the foreman is worked by hand: a queued start is all that an automatic wake does
    // for it. The owner's `churn wake` handles its events.
    const manual = process.env.CHURN_AUTO_WAKE === "1" && !orderHistory(db, orderId).firstInput;
    for (let event: Event | undefined; !manual && !ownerHold(db, orderId) && (event = nextEvent(db, orderId)); ) {
      const order = orderById(db, orderId);
      const ended = order.state === "merged" || order.state === "cancelled";
      const landing = !ended && landingDone(db, orderId, event);
      // A merged or cancelled order has nothing left to decide.
      if (!ended && !landing && !wasDecided(db, event.eventId)) {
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
          failRun(db, orderId, event.eventId, reason, error instanceof DelegationError ? error.step : undefined);
          log(reason);
          // A claimed place may be free again, with no attempt end to say so.
          await wakeQueued(db, paths, { except: [orderId] });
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
          let refusal: string | undefined;
          try {
            const review = Boolean(reviewRole(landingDefinition(order, definition)));
            refusal = addMerge(db, orderId, "foreman", () => mergeDetached(paths, order, "foreman"), { review });
          } catch (error) {
            if (!(error instanceof OwnerStepError)) throw error;
            // The event is settled as usual: only the owner's step goes on from here.
            ({ refusal } = refuseRemovedLane(db, orderId, "foreman", error));
          }
          if (refusal) log(`no merge: ${refusal}`);
          // The owner's hold defers the merge, so the event stays for the wake after the release.
          if (refusal?.startsWith(HELD)) break;
        }
      }
      const review = await hasReview();
      const settled = settleUnlessHeld(db, orderId, event.eventId, idleReason(), review);
      if (settled.held) break;
      if (settled.blocked) log(idleReason());
    }
    // For a wake that found no event.
    const review = await hasReview();
    if (!manual && blockIfIdle(db, orderId, idleReason(), review)) log(idleReason());
    // Whatever blocked it during this wake, the orders that wait for it need the lead.
    if (state === "open" && orderById(db, orderId).state === "blocked") await askLeadAgain(db, paths, repo);
    // Here and not in the wrapper, which runs in the worktree. A failed order keeps it for the retry.
    const done = orderById(db, orderId);
    if (done.state === "merged" && homePatchOf(db, orderId) && (await dropPatchWorktree(done.repo, done.branch))) {
      log(`removed the worktree of ${orderId}, whose patch is ready`);
    }
  } catch (error) {
    log((error as Error).message);
    process.exitCode = 1;
  } finally {
    // Under wake.lock, so that the wake after a release sees the start that this queues.
    await giveUpStopped(db, hc, paths).catch((error: Error) => log(error.message));
    await hc.close();
    superviseDelegated(db, paths);
    db.close();
    unlock?.();
  }
}
