// `churn wake` starts a background `churn wake-run`, unless a wake or a merge is at work on the order. `churn wake-run` handles
// the events of the order, then exits (ADR 0026).
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { FactoryDefinition, HcDriver, HcTerminal } from "@churn/contracts";
import { LaneError } from "@churn/definition";
import { createHcDriver } from "@churn/hc";
import { type BriefSections, lastRunDir, type StatePaths, writeFileAtomic } from "@churn/journal";
import { wtDriver } from "@churn/wt";
import { assertRecordAdmitted } from "./admission.ts";
import { type BriefFiles, briefFiles } from "./brief-files.ts";
import { excerpt } from "./check-log.ts";
import { evidenceDir, ownChecks } from "./checks.ts";
import {
  addForemanRun, addMerge, addPiRun, blockFacts, blockIfIdle, blockOrder,blockRejected, claimTask, type Db, endedReview, type Event, failRun,
  HELD, heldForLead, openOwnerGate, ownerDirections, settleEvent, homePatchOf, isLanding, lock, locked, mergeDecided, type MergeFailure, newestCheckFailure, nextEvent, oneOrderFeature,
  openDb, type Order, orderById, orderHistory, originEvent, ownerHold, pendingStops, putBack, queuedStart, recheckClaim,
  removeForemanRun,
  referencedOrderLandings, repairStep, reviewReport, runtimeWait, setNotStarted, setStarter, settleNotStarted, settleUnlessHeld, stageReports,
  unstartedAttempt, waitsFor, wasDecided, workerHarness, isStopped,
} from "./db.ts";
import { currentAuthority, spendOn } from "./delegated-spend.ts";
import { DelegationError } from "./delegation.ts";
import { mergeDetached, superviseDelegated, wakeDetached, wakeQueued } from "./detach.ts";
import { dropPatchWorktree } from "./home-patch.ts";
import { askLeadAgain } from "./lead-run.ts";
import { landingDefinition, OwnerStepError, ownerMerge, refuseRemovedLane } from "./merge.ts";
import { gateCode, gateReason, hasOwnerGate, ownerGate, readEvidence } from "./owner-gate.ts";
import { waitMessage } from "./pending-runtime-update.ts";
import { piAccess, runPi } from "./pi.ts";
import { eventPrompt } from "./prompt.ts";
import { finishStop, reconcile } from "./reconcile.ts";
import { changeId, reviewRole, verifyRole } from "./review.ts";
import { findingLines } from "./review-findings.ts";
import {
  compactBrief, type Factory, launchAttempt, loadFactory, newestPlan, ofAnotherProject, previousReview, terminalName,
  testForemanPi, recordTerminal,
} from "./start.ts";
import { pathsOfOrder } from "./state.ts";
import { startAllowances, workerRoles } from "./worker-allowance.ts";
import { onChosenHarness } from "./worker-harness.ts";
import { type Clock, StartLocked, type StartRetry, startRetries, systemClock } from "./attempt.ts";

const CLOSING_MS = 30_000;
const LOG_LINES = 40;
const LOG_CHARS = 32_000;

function log(text: string) {
  for (const line of text.split("\n")) console.log(`${new Date().toISOString()} ${line}`);
}

/** Asks the model about one event. Returns the last line it said. */
async function ask(db: Db, paths: StatePaths, order: Order, event: Event): Promise<string> {
  const factory = onChosenHarness(
    await loadFactory(order.repo, order.homeCommit, { lane: order.lane }), workerHarness(db, order.repo)?.harness,
  );
  const { definition } = factory;
  const access = piAccess(factory.config, definition.account, definition.roles[definition.foreman]!);
  const roles = Object.fromEntries(
    workerRoles(definition).map((role) => {
      const checks = Object.values(definition.stages).flatMap((stage) => (stage.role === role.name ? stage.checks : []));
      return [role.name, { minutes: role.limits.minutes, checks: [...new Set(checks)] }];
    }),
  );
  const { attempts, workers } = definition.limits;
  const stages = order.lane === null ? undefined : Object.fromEntries(
    Object.values(definition.stages)
      .filter((stage) => stage.action === "work")
      .map(({ name, role, checks }) => [name, { role, checks }]),
  );
  // An order that returns a patch is only planned and implemented, and reviewed if the patch is to be. Nothing of it is
  // merged.
  const patch = homePatchOf(db, order.orderId);
  const unreviewed = patch && !patch.reviewed;
  if (patch) {
    for (const { name, kind } of workerRoles(definition)) {
      if (kind !== "spec" && kind !== "implement" && !(patch.reviewed && kind === "review")) delete roles[name];
    }
    for (const role of Object.values(roles)) role.checks = [];
    for (const stage of Object.values(stages ?? {})) stage.checks = [];
  }
  const runId = randomUUID();
  const context = {
    state: paths.root,
    repo: order.repo,
    run: runId,
    order: order.orderId,
    slug: order.slug,
    event: event.eventId,
    wakePid: process.pid,
    lane: order.lane,
    roles,
    stages,
    start: stages && definition.start,
    attempts,
    workers,
    merge: !patch && definition.merge.policy === "auto",
    review: unreviewed ? undefined : reviewRole(definition),
    reviewRoles: workerRoles(definition).filter((role) => role.kind === "review").map((role) => role.name),
    verify: patch ? undefined : verifyRole(definition),
    gate: !patch && hasOwnerGate(order, definition),
    allowance: await startAllowances(factory, order.repo, paths.top, Object.keys(roles)),
  };
  const prompt = eventPrompt(orderHistory(db, order.orderId, { gate: context.gate }), event, {
    roles: Object.keys(roles),
    attempts,
    review: Boolean(context.review),
    referencedOrders: referencedOrderLandings(db, order, definition.id, newestPlan(db, order.orderId, definition)?.summary),
    lane: order.lane === null ? undefined : { id: order.lane, goal: definition.lanes![order.lane]!.goal, definition },
  });
  addForemanRun(db, order.orderId);
  try {
    const spend = spendOn(db, { launchId: runId, subjectId: order.orderId, kind: "foreman" },
      () => currentAuthority(order.repo, definition));
    // Never `CHURN_PI`: only an isolated test takes pi's place.
    return await runPi(definition.roles[definition.foreman]!, context, paths, prompt, {
      ...access,
      spend,
      record: (use) => addPiRun(db, { ...use, runId, kind: "foreman", orderId: order.orderId }),
      command: testForemanPi(),
    });
  } finally {
    removeForemanRun(db, order.orderId);
  }
}

/** With `files`, the log is named as a copy of the run folder, and one that is gone is said to be. */
function failedCheck(what: string, logPath: string, maxChars: number, files?: BriefFiles) {
  if (files && !existsSync(logPath)) return `### ${what}. Its log no longer exists.`;
  const log = files ? `\`${files.add("log", "check", readFileSync(logPath))}\`` : resolve(logPath);
  return `### ${what}. From its log:\n\nWhole log: ${log}\nThe end of a log may show only the last package, so read the whole log for other failures.\n\n~~~~\n${excerpt(logPath, LOG_LINES, maxChars)}\n~~~~`;
}

/**
 * If the event ended a review whose outcome opens the lane's owner gate, blocks the order at it and settles the event.
 * The code decides this, and no model. Without readable evidence the order is blocked and no gate is opened. Returns why
 * it blocked.
 */
async function openGate(db: Db, paths: StatePaths, { orderId, slug, repo, branch, lane, homeCommit }: Order, eventId: string) {
  const review = lane === null ? undefined : endedReview(db, orderId, eventId);
  if (!review || homePatchOf(db, orderId)) return undefined;
  try {
    // What lands is governed by the current definition, and the work by the pinned one: either may declare the gate.
    const current = await loadFactory(repo, undefined, { lane }).catch((error) => {
      if (!(error instanceof LaneError)) throw error;
      return undefined;
    });
    const definition = current && ownerGate(current.definition)
      ? current.definition
      : (await loadFactory(repo, homeCommit, { lane })).definition;
    const gate = ownerGate(definition);
    if (!gate || !definition.stages[gate.stage]!.gate!.openOn.includes(review.outcome)) return undefined;
    const worktree = await wtDriver.find(repo, branch);
    if (!worktree) throw new Error(`no worktree for ${branch}`);
    const change = changeId(worktree.path, (current?.definition ?? definition).merge.target);
    const { items, digest } = readEvidence(join(paths.order(slug), "evidence"), worktree.path);
    const code = gateCode({ order: orderId, attempt: review.attemptId, change, digest });
    const reason = gateReason({ ...gate, items, order: orderId, code });
    openOwnerGate(db, {
      attemptId: review.attemptId, orderId, change, digest, code, answers: gate.answers, reason, eventId,
    });
    return reason;
  } catch (error) {
    const reason = `owner gate: ${(error as Error).message}`;
    blockOrder(db, orderId, reason, repairStep(orderId, "what the owner gate reads"));
    settleEvent(db, eventId);
    return reason;
  }
}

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

/**
 * The task's stage as the order's pinned lane declares it, and what the other stages reported. `held` gives, by run
 * directory, the section of the brief that has the report's body. `evidence` is the order's evidence directory, if its
 * lane has a use for one. `shown` are the run directories of the reports whose body the brief then has. With `files`,
 * a report that no section has is a file of the run folder, and no earlier attempt's path is given.
 */
function stageSections(
  db: Db,
  orderId: string,
  { stages }: FactoryDefinition,
  name: string,
  held: Map<string, string>,
  evidence?: string,
  files?: BriefFiles,
) {
  const { prompt, inputs, outputs } = stages[name]!;
  const reports = stageReports(db, orderId);
  const shown: string[] = [];
  const earlier = Object.keys(stages).flatMap((other) => {
    const report = other === name ? undefined : reports.get(other);
    if (!report) return [];
    shown.push(report.runDir);
    const section = held.get(report.runDir);
    if (files) {
      const body = !report.summary.trim()
        ? "Its report is blank."
        : section
          ? `Its report is in the section \`${section}\`.`
          : `Its report is in the file \`${files.add("report", `stage-${other}`, report.summary)}\`.`;
      return [`### ${other}\n\n${body}`];
    }
    const path = `Full result: ${resolve(report.runDir, "attempt-result.json")}`;
    return [[`### ${other}`, path, ...(section ? [] : [report.summary.trim()])].join("\n\n")];
  });
  const sections: BriefSections = {
    stage: [
      `Stage: ${name}`,
      prompt.trim(),
      ...(inputs ? [`Inputs: ${inputs}`] : []),
      ...(outputs ? [`Outputs: ${outputs}`] : []),
      ...(evidence ? [`Evidence directory: ${evidence}`] : []),
    ].join("\n\n"),
    earlierReports: earlier.join("\n\n"),
  };
  return { sections, shown };
}

/**
 * Settles a start that a locked database stopped before its terminal was made. The diagnosis is written first, so that a
 * reconcile settles it the same way if the database stays locked.
 */
async function settleLockedStart(
  db: Db,
  paths: StatePaths,
  { orderId }: Order,
  { attemptId: id, runDir, startedAt }: { attemptId: string; runDir: string; startedAt: string },
  reason: string,
) {
  const diagnosis = { result: "not_started", summary: reason, startCause: "database_locked", startedAt };
  try {
    mkdirSync(runDir, { recursive: true, mode: 0o700 });
    const text = `${JSON.stringify({ ...diagnosis, endedAt: new Date().toISOString() }, null, 2)}\n`;
    await writeFileAtomic(join(runDir, "attempt-result.json"), text);
  } catch (error) {
    log((error as Error).message);
  }
  if (!settleNotStarted(db, id, reason, "not_started", "database_locked")) return;
  log(`could not start ${id}: ${reason}`);
  await wakeQueued(db, paths, { except: [orderId] });
}

/** Starts the worker of the attempt that the event claimed, unless it has been started. */
async function startClaimed(db: Db, hc: HcDriver, paths: StatePaths, order: Order, event: Event, clock: Clock) {
  const attempt = unstartedAttempt(db, event.eventId);
  if (!attempt) return;
  const { attemptId: id, role, checks, runDir, startedAt } = attempt;
  const budget = startRetries(clock);
  // A wake killed after hc made the terminal did not write it down.
  const [made] = await hc.list({ "churn.state": paths.root, "churn.attempt": id }, { all: true });
  if (made) return void await recordTerminal(db, budget, id, made.address);

  /** One database operation before the terminal is made. The owner may stop the attempt while it waits. */
  const startup: StartRetry = Object.assign(<T>(run: () => T) => {
    let waited = false;
    return budget(() => {
      if (waited && isStopped(db, id)) throw new Error(`attempt ${id} was stopped by the owner`);
      waited = true;
      return run();
    });
  }, { spent: budget.spent });
  /** Puts the start back in the queue if the project waits for a release, which is no failure of the order. */
  const heldBack = async () => {
    const wait = runtimeWait(db, order.repo);
    if (!wait || !(await startup(() => putBack(db, id, waitMessage(wait), null)))) return false;
    log(`did not start ${id}: ${waitMessage(wait)}`);
    return true;
  };
  try {
    // No stop check: a stopped attempt is settled by the process that is its starter.
    await budget(() => setStarter(db, id));
    if (await heldBack()) return;
    const factory = onChosenHarness(
      await loadFactory(order.repo, order.homeCommit, { lane: order.lane }), workerHarness(db, order.repo)?.harness,
    );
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
    const whole = oneOrderFeature(db, order.orderId);
    // The reviewer gets no findings here: `launchAttempt` gives it the previous report.
    // The tester-fixer of a one-order feature has the whole review in its own section.
    const findings = role !== reviewRole(factory.definition) && !whole ? attempt.findings : undefined;
    const directions = role === reviewRole(factory.definition) ? undefined : ownerDirections(db, order.orderId);
    // `launchAttempt` shows these reports in their own sections, so their stage sections only link to them.
    const kind = factory.definition.roles[role]?.kind;
    const reviewing = role === reviewRole(factory.definition);
    const plan = reviewing || (kind === "verify" && !isLanding(db, order.orderId))
      ? newestPlan(db, order.orderId, factory.definition)
      : undefined;
    const [reviewRun, reviewSection] = reviewing
      ? [previousReview(db, order.orderId)?.runDir, "The previous review"]
      : whole && kind === "verify"
        ? [reviewReport(db, order.orderId)?.runDir, "The review of the whole change"]
        : [findings ? attempt.findingsRunDir : undefined, "Findings to fix"];
    const held = new Map<string, string>();
    if (plan) held.set(plan.runDir, "Plan");
    if (reviewRun) held.set(reviewRun, reviewSection);
    const files = kind && compactBrief(kind, reviewing, homePatchOf(db, order.orderId)) ? briefFiles(runDir) : undefined;
    const evidence = ownChecks(factory.shared, factory.definition).length || hasOwnerGate(order, factory.definition)
      ? evidenceDir(paths, order)
      : undefined;
    const staged = attempt.stage === null
      ? undefined
      : stageSections(db, order.orderId, factory.definition, attempt.stage, held, evidence, files);
    let toFix = findings && `The review asked for changes. Its findings:\n\n${findings}`;
    // With records, what is to be fixed stays in the brief, and the whole report is a file.
    if (files && findings && attempt.findingRecords) {
      const open = findingLines(attempt.findingRecords.filter((finding) => finding.state === "open"));
      toFix = `The review asked for changes. Its open findings:\n\n${open.join("\n")}\n\n` +
        `The whole report is in the file \`${files.add("report", "review", findings)}\`.`;
    }
    const failed = [
      ...attempt.failedChecks.map((check) =>
        failedCheck(`The last attempt failed the check \`${check.name}\``, check.logPath, logChars, files),
      ),
      ...(merge?.cause === "check" ? merge.checks.map((check) =>
        failedCheck(
          `The merge failed the check \`${check.name}\` on the commit \`${merge.commit}\` rebased onto ${target}` +
            (files ? "" : ` (full log: \`${check.logPath}\`)`),
          check.logPath,
          logChars,
          files,
        ),
      ) : []),
    ];
    const sections: BriefSections = {
      note: attempt.note ?? undefined,
      ...staged?.sections,
      // The reviewer judges the revision anew.
      directions,
      findings: toFix,
      failedChecks: failed.join("\n\n"),
    };
    await freeName(hc, order.slug, role, paths.root);
    // Read again, because the claim may be old by now.
    const allowance = (await startAllowances(factory, order.repo, paths.top, [role]))[role];
    const refusal = allowance && await startup(() => recheckClaim(db, id, allowance));
    if (refusal) {
      // One that could not be put back must not stay running. One that the owner stopped is left to the stop.
      if (unstartedAttempt(db, event.eventId)?.attemptId === id) await startup(() => setNotStarted(db, id, refusal));
      log(`did not start ${id}: ${refusal}`);
      // Not this order, whose wake would only be refused again. A locked one too: its wake may be past its own start.
      await wakeQueued(db, paths, { except: [order.orderId] });
      return;
    }
    const claimed = {
      id, order: order.slug, role, repo: order.repo, title: order.title, brief: attempt.brief, sections, checks, runDir,
      startedAt, shown: staged?.shown, files,
    };
    const terminal = await launchAttempt({ db, hc, paths, factory, retry: startup }, claimed);
    if (terminal !== null) log(`started ${id} on terminal ${terminal}`);
  } catch (error) {
    if (error instanceof StartLocked) return settleLockedStart(db, paths, order, attempt, error.message);
    try {
      if (await heldBack()) return;
      const reason = (error as Error).message;
      // launchAttempt has marked it, unless the failure came before it. One that the owner stopped is no failure.
      if (!(await startup(() => setNotStarted(db, id, reason)))) {
        return log(`${id} was stopped by the owner before it started: ${reason}`);
      }
      const step = error instanceof DelegationError
        ? error.step
        : repairStep(order.orderId, "the factory, the worktree or the launcher");
      blockOrder(db, order.orderId, reason, step, error instanceof DelegationError ? "grant" : "not_started");
      log(`could not start ${id}: ${reason}`);
      // The claimed place is free again, and no attempt end will say so.
      await wakeQueued(db, paths, { except: [order.orderId] });
    } catch (locked) {
      if (!(locked instanceof StartLocked)) throw locked;
      await settleLockedStart(db, paths, order, attempt, locked.message);
    }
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
async function startQueued(db: Db, hc: HcDriver, paths: StatePaths, orderId: string, clock: Clock) {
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
    factory = onChosenHarness(
      await loadFactory(order.repo, order.homeCommit, { lane: order.lane }), workerHarness(db, order.repo)?.harness,
    );
  } catch (error) {
    // The wait may have begun after the wake looked, and then the factory is not expected to load.
    const wait = runtimeWait(db, order.repo);
    if (wait) return log(waitMessage(wait));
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
  if ("queued" in claim) return log(`task ${queued.n} still waits for ${claim.why ?? "a free worker"}`);
  await startClaimed(db, hc, paths, order, queued.event, clock);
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

export async function wakeRun(orderId: string, { clock = systemClock }: { clock?: Clock } = {}): Promise<void> {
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
    // An order that a failed foreman run blocked keeps them too, for the wake after it is reopened.
    const waits = waitsFor(db, orderId);
    const wait = runtimeWait(db, repo);
    const stays = heldForLead(db, orderId)
      ? `${orderId} waits for the lead`
      : ownerHold(db, orderId)
        ? `the owner holds ${orderId}`
        : waits.length
          ? `${orderId} waits for ${waits.map((w) => `${w.order} (${w.state})`).join(", ")}`
          : state === "blocked" && blockFacts(db, orderId).cause === "foreman_run"
            ? `${orderId} is blocked by a failed foreman run`
            : wait && waitMessage(wait);
    if (stays === undefined) await startQueued(db, hc, paths, orderId, clock);
    // After the own start, whose place in the queue is its own to take. A wake that failed fills nothing.
    await wakeQueued(db, paths, { except: [orderId], skipLocked: !freed });
    if (stays !== undefined) return log(stays);

    let said = "";
    const idleReason = () => `foreman took no action: ${said}`;
    // A definition that no longer loads leaves the rule of a factory without a review. The foreman of an order whose lane
    // was removed still works by the pinned one.
    const approvals = () =>
      loadFactory(repo, undefined, { lane })
        .catch((error) => {
          if (!(error instanceof LaneError)) throw error;
          return loadFactory(repo, homeCommit, { lane });
        })
        .then(
          ({ definition }) => ({ review: Boolean(reviewRole(definition)), gate: hasOwnerGate({ lane }, definition) }),
          () => ({ review: false, gate: false }),
        );
    // An order that was never handed to the foreman is worked by hand: a queued start is all that an automatic wake does
    // for it. The owner's `churn wake` handles its events.
    const manual = process.env.CHURN_AUTO_WAKE === "1" && !orderHistory(db, orderId).firstInput;
    for (let event: Event | undefined; !manual && !ownerHold(db, orderId) && (event = nextEvent(db, orderId)); ) {
      const order = orderById(db, orderId);
      const ended = order.state === "merged" || order.state === "cancelled";
      const landing = !ended && landingDone(db, orderId, event);
      // The owner's affirmative answer at the owner gate leaves only the merge.
      const approved = !ended && event.kind === "input" && event.payload.affirmative === true;
      // A merged or cancelled order has nothing left to decide.
      if (!ended && !landing && !approved && !wasDecided(db, event.eventId)) {
        if (runtimeWait(db, repo)) break;
        const rejected = blockRejected(db, orderId, event.eventId) ?? await openGate(db, paths, order, event.eventId);
        if (rejected) {
          log(rejected);
          continue;
        }
        log(`asking the foreman about ${event.eventId}`);
        try {
          said = await ask(db, paths, order, event);
        } catch (error) {
          const reason = `foreman failed: ${(error as Error).message.replace(/\s*\n\s*/g, " ")}`;
          // The event stays for the wake after the update.
          if (runtimeWait(db, repo)) {
            log(reason);
            break;
          }
          failRun(db, orderId, event.eventId, reason, error instanceof DelegationError ? error.step : undefined);
          log(reason);
          // A claimed place may be free again, with no attempt end to say so.
          await wakeQueued(db, paths, { except: [orderId] });
          break;
        }
        log(`the foreman says: ${said}`);
      }
      await startClaimed(db, hc, paths, order, event, clock);
      // The merge takes the order's lock, so it runs once this wake has ended.
      if (landing || approved || mergeDecided(db, event.eventId)) {
        if (runtimeWait(db, repo)) break;
        const { definition } = await loadFactory(order.repo);
        const manualMerge = definition.merge.policy !== "auto";
        if (approved && manualMerge) {
          const why = "merge: you approved it at its owner gate, and the merge policy is manual; only you merge it";
          const head = (await wtDriver.find(order.repo, order.branch))?.head;
          blockOrder(db, orderId, why, ownerMerge(why, order, definition.merge.target, [], head).step);
          log(why);
        } else if (!landing || !manualMerge) {
          // Under a manual policy the owner merges a landing order.
          let refusal: string | undefined;
          try {
            const routed = landingDefinition(order, definition);
            const layered = Boolean(routed.layeredChecks?.enabled);
            const options = { review: Boolean(reviewRole(routed)), gate: hasOwnerGate(order, routed), layered };
            refusal = addMerge(db, orderId, "foreman", () => mergeDetached(paths, order, "foreman"), options);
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
      const needed = await approvals();
      const settled = settleUnlessHeld(db, orderId, event.eventId, idleReason(), needed);
      if (settled.held) break;
      if (settled.blocked) log(idleReason());
    }
    // An order of a waiting project is not idle.
    const pause = runtimeWait(db, repo);
    if (pause) return log(waitMessage(pause));
    // For a wake that found no event.
    const { review, gate } = await approvals();
    if (!manual && blockIfIdle(db, orderId, idleReason(), review, gate)) log(idleReason());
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
