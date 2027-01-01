// The tasks of work orders, and why one may not be added.
import type { SQLOutputValue } from "node:sqlite";
import { TOO_LARGE } from "../review.ts";
import { refuseCancelled } from "./attempt-claims.ts";
import { latestReview, reviewState, shownSummary } from "./attempts.ts";
import { type Db, now, transaction } from "./connection.ts";
import { isQualifyingReply, settleEvent } from "./events.ts";
import { featureOf, isLanding, oneOrderFeature } from "./features.ts";
import { block, isOwnerInput, replyStep } from "./orders.ts";
import { isRevision, openRevision } from "./owner-gates.ts";
import { isSettled, queueResume, retirementTarget, writeRetirement } from "./owner-stops.ts";

type Replacement = { replaces?: number[]; eventId: string; reviewRoles: string[] };

function replacementKey(db: Db, orderId: string, { replaces, eventId }: Replacement) {
  if (replaces === undefined) return undefined;
  if (!isQualifyingReply(db, orderId, eventId)) throw new Error("replacement needs a qualifying reply on this order");
  if (!Array.isArray(replaces) || !replaces.length || replaces.some((n) => !Number.isSafeInteger(n) || n <= 0) ||
      new Set(replaces).size !== replaces.length) throw new Error("replaces needs distinct positive task numbers");
  return JSON.stringify([...replaces].sort((a, b) => a - b));
}

function replacementTargets(db: Db, orderId: string, options: Replacement) {
  return (options.replaces ?? []).map((n) => ({ n, task: retirementTarget(db, orderId, n, options.reviewRoles) }));
}

function replay(db: Db, orderId: string, eventId: string, key: string | undefined) {
  if (key === undefined) return undefined;
  const row = db.prepare(`SELECT tasks.n, tasks.role FROM task_replacements
    JOIN tasks ON tasks.task_id = task_replacements.result_task_id
    WHERE task_replacements.order_id = ? AND task_replacements.event_id = ? AND task_replacements.targets = ?`)
    .get(orderId, eventId, key);
  return row && { n: row.n as number, role: row.role as string, added: false };
}

function recordReplacement(db: Db, orderId: string, eventId: string, key: string | undefined, n: number) {
  if (key !== undefined) db.prepare(`INSERT INTO task_replacements (order_id, event_id, targets, result_task_id)
    VALUES (?, ?, ?, ?)`).run(orderId, eventId, key, `${orderId}#${n}`);
}

function replaceTasks(db: Db, orderId: string, n: number, targets: ReturnType<typeof replacementTargets>) {
  let dropped = false;
  for (const target of targets) {
    const { changes } = writeRetirement(db, orderId, target.n, target.task.task_id as string, "foreman", `Replaced by task ${n}.`);
    dropped ||= Boolean(changes);
  }
  if (dropped) queueResume(db, orderId);
}

export function addUnreviewedTask(db: Db, orderId: string,
  task: { role: string; brief: string; checks: string[]; stage?: string }, options: Replacement): { n: number; role: string; added: boolean } {
  return transaction(db, () => {
    const key = replacementKey(db, orderId, options);
    const prior = replay(db, orderId, options.eventId, key);
    if (prior) return prior;
    refuseCancelled(db, orderId);
    const targets = replacementTargets(db, orderId, options);
    const n = addTask(db, orderId, task);
    replaceTasks(db, orderId, n, targets);
    recordReplacement(db, orderId, options.eventId, key, n);
    return { n, role: task.role, added: true };
  });
}

export function taskRows(db: Db, orderId: string): { role: string; state: string }[] {
  return db.prepare("SELECT role, state FROM tasks WHERE order_id = ? ORDER BY n").all(orderId)
    .map((row) => ({ ...row }) as { role: string; state: string });
}

/** Adds a waiting task and returns its number. */
export function addTask(
  db: Db,
  orderId: string,
  task: { role: string; brief: string; checks: string[]; stage?: string },
): number {
  return transaction(db, () => {
    refuseCancelled(db, orderId);
    const n = Number(db.prepare("SELECT COALESCE(MAX(n), 0) + 1 AS n FROM tasks WHERE order_id = ?").get(orderId)!.n);
    const at = now();
    db.prepare(
      `INSERT INTO tasks (task_id, order_id, n, role, brief, state, checks, stage, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'waiting', ?, ?, ?, ?)`,
    ).run(`${orderId}#${n}`, orderId, n, task.role, task.brief, JSON.stringify(task.checks), task.stage ?? null, at, at);
    return n;
  });
}

/**
 * `addTask` for the foreman of a factory with a review stage (ADR 0049), where one event may be asked again. A request
 * that was already met gives the task that met it. `verifyRole` is the tester-fixer's: it works on the order that lands
 * a feature, and elsewhere only fixes a check that a merge failed.
 */
export function addReviewedTask(
  db: Db,
  orderId: string,
  task: { role: string; brief: string; checks: string[]; stage?: string },
  { reviewRole, verifyRole, eventId, replaces, reviewRoles = [reviewRole] }: {
    reviewRole: string; verifyRole?: string; eventId: string; replaces?: number[]; reviewRoles?: string[];
  },
): { n: number; role: string; added: boolean } | { refused: string } {
  return transaction(db, () => {
    const key = replacementKey(db, orderId, { replaces, eventId, reviewRoles });
    const prior = replay(db, orderId, eventId, key);
    if (prior) return prior;
    refuseCancelled(db, orderId);
    const targets = replacementTargets(db, orderId, { replaces, eventId, reviewRoles });
    const found = (row: Record<string, SQLOutputValue>) => replaces === undefined
      ? { n: row.n as number, role: row.role as string, added: false }
      : { refused: "an existing task already meets this request" };
    const add = () => {
      const n = addTask(db, orderId, task);
      replaceTasks(db, orderId, n, targets);
      recordReplacement(db, orderId, eventId, key, n);
      return { n, role: task.role, added: true };
    };
    const landing = isLanding(db, orderId);
    const whole = oneOrderFeature(db, orderId);
    if (whole) {
      const refused = endingRefusal(db, orderId, task.role, whole, eventId);
      if (refused) return { refused };
      const unfinished = db
        .prepare(`SELECT n, role, state FROM tasks WHERE order_id = ? AND role = ? AND state != 'passed' AND NOT ${isSettled}`)
        .all(orderId, task.role);
      if (unfinished.length && [whole.reviewer, whole.verifier].includes(task.role)) {
        if (task.role !== whole.verifier || replaces === undefined) return found(unfinished[0]!);
        if (unfinished.some((row) => row.state !== "failed" || !replaces.includes(row.n as number))) {
          return { refused: `every unfinished ${whole.verifier} must be failed and named in replaces` };
        }
      }
      return add();
    }

    if (task.role === verifyRole) {
      const unfinished = db
        .prepare(`SELECT n, role, state FROM tasks WHERE order_id = ? AND role = ? AND NOT ${isSettled} ORDER BY n`)
        .all(orderId, task.role);
      if (unfinished.length) {
        if (replaces === undefined || landing || featureOf(db, orderId)) return found(unfinished[0]!);
        if (unfinished.some((row) => row.state !== "failed" || !replaces.includes(row.n as number))) {
          return { refused: `every unfinished ${task.role} must be failed and named in replaces` };
        }
      }
      const kind = eventKind(db, eventId);
      if (landing) {
        if (kind === "merge_failed" || kind === "input" || kind === "revision") return add();
        return { refused: `another ${task.role} task needs a failed merge or the owner's word` };
      }
      const failure = db
        .prepare(
          `SELECT event_id, json_extract(payload, '$.cause') AS cause FROM events
           WHERE order_id = ? AND kind = 'merge_failed' ORDER BY rowid DESC LIMIT 1`,
        )
        .get(orderId);
      const eligible = replaces === undefined || featureOf(db, orderId)
        ? kind === "input" || failure?.event_id === eventId
        : isQualifyingReply(db, orderId, eventId) && !isRevision(db, eventId);
      if (failure?.cause === "check" && eligible) return add();
      return { refused: `the ${task.role} only fixes a check that the newest merge failed` };
    }
    if (landing) return { refused: `only the ${verifyRole ?? "verifier"} works on the order that lands a feature` };

    if (task.role !== reviewRole) {
      // Only a revision's event has `revisesAfter`, so for any other this finds nothing.
      const revised = db
        .prepare(
          `SELECT n, role FROM tasks WHERE order_id = ? AND role != ?
           AND n > (SELECT json_extract(payload, '$.revisesAfter') FROM events WHERE event_id = ?) ORDER BY n LIMIT 1`,
        )
        .get(orderId, reviewRole, eventId);
      if (revised) return found(revised);
      const fix = db
        .prepare(
          `SELECT later.n, later.role FROM attempts JOIN tasks reviewed USING (task_id, order_id)
           JOIN tasks later ON later.order_id = reviewed.order_id AND later.n > reviewed.n
           WHERE attempts.order_id = ? AND 'ended:' || attempt_id = ? AND reviewed_change IS NOT NULL
           AND outcome = 'changes_requested' AND later.role != ? ORDER BY later.n LIMIT 1`,
        )
        .get(orderId, eventId, reviewRole);
      return fix ? found(fix) : add();
    }

    if (openRevision(db, orderId)?.missing === "work") {
      return { refused: "the owner sent the change back, and a review needs a task that revised it" };
    }
    const tasks = db
      .prepare(`SELECT n, role, state, ${isSettled} AS settled FROM tasks WHERE order_id = ? ORDER BY n`)
      .all(orderId);
    const unfinishedReview = tasks.find((t) => t.role === reviewRole && t.state !== "passed");
    if (unfinishedReview) return found(unfinishedReview);
    if (!tasks.length) return { refused: "the work order has no task to review" };
    const unpassed = tasks.find((t) => !t.settled);
    if (unpassed) return { refused: `task ${unpassed.n} is ${unpassed.state}, and a review needs every task to have passed` };

    const covered = db
      .prepare(
        `SELECT 1 FROM attempts JOIN tasks USING (task_id, order_id)
         WHERE order_id = ? AND reviewed_change IS NOT NULL AND n = ?`,
      )
      .get(orderId, tasks.at(-1)!.n!);
    // The owner may want another reading, and a failed merge may have found the approval stale.
    const asksAgain = db
      .prepare(
        `SELECT 1 FROM events WHERE event_id = ?
         AND (${isOwnerInput} AND json_extract(payload, '$.answer') IS NULL
           OR kind = 'merge_failed' AND json_extract(payload, '$.cause') = 'review')`,
      )
      .get(eventId);
    if (covered && !asksAgain) {
      return { refused: "the latest review already read the newest task; add another review after another task" };
    }
    return add();
  });
}

/** The kind of an event, where a revision, and an input that is not the owner's word, are each a kind of their own. */
function eventKind(db: Db, eventId: string): string | undefined {
  const row = db.prepare("SELECT kind, json_extract(payload, '$.delegated') AS delegated FROM events WHERE event_id = ?")
    .get(eventId);
  if (!row) return undefined;
  if (row.delegated !== null) return "delegated";
  return isRevision(db, eventId) ? "revision" : (row.kind as string);
}

/** The rejection of an order, counted since the owner's last input, that blocks it (ADR 0049). */
export const REJECTIONS = 3;

/**
 * If the event ended a review that asked for changes once too often, blocks the order with its findings and settles the
 * event, and returns the reason. It is one step, so that a killed wake never asks the model about that event.
 */
export function blockRejected(db: Db, orderId: string, eventId: string): string | undefined {
  return transaction(db, () => {
    const review = db
      .prepare(
        `SELECT summary, findings, outcome FROM attempts WHERE order_id = ? AND 'ended:' || attempt_id = ?
         AND reviewed_change IS NOT NULL AND outcome != 'approve'`,
      )
      .get(orderId, eventId);
    const tooLarge = review?.outcome === TOO_LARGE;
    if (!review || (!tooLarge && reviewState(db, orderId).rejections < REJECTIONS)) return undefined;
    const why = tooLarge
      ? "the review says that its findings do not fit one task. Its findings"
      : `the review asked for changes ${REJECTIONS} times. Its latest findings`;
    const reason = `${why}:\n\n${shownSummary(review)}`;
    block(db, orderId, reason, replyStep(orderId));
    settleEvent(db, eventId);
    return reason;
  });
}

/** Why the foreman may not add this task to a one-order feature now, or nothing if it may. */
function endingRefusal(
  db: Db,
  orderId: string,
  role: string,
  { reviewer, verifier }: { reviewer: string; verifier: string },
  eventId: string,
): string | undefined {
  const reviewed = Boolean(latestReview(db, orderId));
  const kind = eventKind(db, eventId);
  const asked = kind === "input";
  const unpassed = () => db.prepare(`SELECT n, state FROM tasks WHERE order_id = ? AND role NOT IN (?, ?) AND NOT ${isSettled}`)
    .get(orderId, reviewer, verifier);
  if (role === reviewer) {
    if (reviewed && !asked) return `a feature gets one review, and its report goes to one ${verifier} task`;
    const task = unpassed();
    return task && `task ${task.n} is ${task.state}, and a review needs every task to have passed`;
  }
  if (role === verifier) {
    if (!reviewed) return `the ${verifier} works after the review of the whole change`;
    const newest = db.prepare("SELECT role, state FROM tasks WHERE order_id = ? ORDER BY n DESC LIMIT 1").get(orderId)!;
    if (newest.role === verifier && newest.state === "passed" && !asked && kind !== "revision" && kind !== "merge_failed") {
      return `another ${verifier} task needs a failed merge or the owner's word`;
    }
    return undefined;
  }
  if (reviewed && !asked) return `after the review, only the ${verifier} works on this order: its findings go there`;
  return undefined;
}
