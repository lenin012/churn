// The claims of tasks for events, and the starts that wait in the queue.
import { waitMessage } from "../wait-message.ts";
import { allowanceRefusal, insertAttempt, type StartAllowance } from "./attempt-claims.ts";
import { budgetUsed, findingsOf, isCharged, isPendingStop, setNotStarted, shownSummary } from "./attempts.ts";
import { type Db, now, transaction } from "./connection.ts";
import type { Event } from "./events.ts";
import { isWaiting, orderById, waitsFor } from "./orders.ts";
import { dropResume, isHeld, ownerHold } from "./owner-stops.ts";
import { runtimeWait } from "./runtime-waits.ts";

/**
 * Ends an attempt that was claimed but not launched, without spending a retry, and queues its start again for its event
 * in its old place, if the order is open and has no start queued. Says whether it ended it.
 */
export function putBack(db: Db, attemptId: string, reason: string, key: string | null, terminal: string | null = null): boolean {
  return transaction(db, () => {
    const row = db
      .prepare(
        `SELECT attempts.order_id, n, note, attempts.event_id, COALESCE(queued_at, started_at) AS queued_at, orders.state
         FROM attempts JOIN tasks USING (task_id) JOIN orders ON orders.order_id = attempts.order_id
         JOIN events ON events.event_id = attempts.event_id
         WHERE attempt_id = ? AND result = 'running' AND terminal IS ? AND group_pid IS NULL`,
      )
      .get(attemptId, terminal);
    if (!row) return false;
    setNotStarted(db, attemptId, reason);
    // An event starts one attempt, so this one gives it up.
    db.prepare("UPDATE attempts SET event_id = NULL WHERE attempt_id = ?").run(attemptId);
    if (row.state === "open") {
      db.prepare(
        `INSERT INTO queued_starts (order_id, n, note, event_id, queued_at, allowance_key) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (order_id) DO NOTHING`,
      ).run(row.order_id!, row.n!, row.note!, row.event_id!, row.queued_at!, key);
    }
    return true;
  });
}

/**
 * Checks the allowance again before a claimed attempt is launched, and puts it back if it refuses. The attempt itself
 * does not count against slow. Returns why it refuses, also for an attempt that cannot be put back.
 */
export function recheckClaim(db: Db, attemptId: string, allowance: StartAllowance, terminal: string | null = null): string | undefined {
  return transaction(db, () => {
    const { order_id, task_id } = db.prepare("SELECT order_id, task_id FROM attempts WHERE attempt_id = ?").get(attemptId)!;
    const reason = allowanceRefusal(db, order_id as string, allowance, task_id as string);
    if (reason && !putBack(db, attemptId, reason, allowance.key, terminal) && terminal !== null) {
      const direct = db.prepare(`SELECT 1 FROM attempts WHERE attempt_id = ? AND result = 'running'
        AND terminal = ? AND group_pid IS NULL AND event_id IS NULL AND direct = 1`).get(attemptId, terminal);
      if (direct) setNotStarted(db, attemptId, reason);
    }
    return reason;
  });
}

/**
 * Claims an attempt of a task for an event, queues the start while every worker is busy, the order waits or is held, the
 * project waits for a release or the allowance refuses it, or says why not.
 */
export function claimTask(
  db: Db,
  claim: {
    orderId: string;
    n: number;
    note?: string;
    eventId: string;
    starterPid: number;
    attempts: number;
    workers: number;
    /** By role. */
    minutes: Record<string, number>;
    lastRunDir: (role: string) => number;
    runDir: (attemptId: string) => string;
    /** The claim is for the order's queued start, which therefore does not refuse it. */
    fromQueue?: boolean;
    /** By role. A role that is left out is unresolved. */
    allowance?: Record<string, StartAllowance>;
  },
): { attemptId: string } | { refused: string } | { queued: true; why?: string } {
  return transaction(db, () => {
    const order = orderById(db, claim.orderId);
    const refused = (reason: string) => ({ refused: reason });
    if (order.state !== "open") return refused(`the work order is ${order.state}`);
    if (db.prepare("SELECT 1 FROM attempts WHERE event_id = ?").get(claim.eventId))
      return refused("this event has already started an attempt");
    const running = db.prepare("SELECT n FROM tasks WHERE order_id = ? AND state = 'running'").get(claim.orderId);
    if (running) return refused(`task ${running.n} is running, and only one task of a work order runs at a time`);
    const task = db
      .prepare("SELECT task_id, role, state, retired_at FROM tasks WHERE order_id = ? AND n = ?")
      .get(claim.orderId, claim.n);
    if (!task) return refused(`there is no task ${claim.n}`);
    if (task.state !== "waiting" && task.state !== "failed") return refused(`task ${claim.n} is ${task.state}`);
    if (task.retired_at !== null) return refused(`task ${claim.n} is retired`);
    const role = task.role as string;
    if (!Object.hasOwn(claim.minutes, role)) return refused(`the factory has no role "${role}" any more`);
    const used = budgetUsed(db, claim.orderId, task.task_id as string);
    if (used >= claim.attempts) return refused(`task ${claim.n} has no attempts left`);
    const queued = db.prepare("SELECT n, queued_at FROM queued_starts WHERE order_id = ?").get(claim.orderId);
    // The foreman does what a refusal allows, so this one tells it to stop rather than block the order.
    if (queued && !claim.fromQueue) return refused(`task ${queued.n} already waits for a free worker and starts by itself. Stop now.`);
    const busy = db.prepare("SELECT (SELECT COUNT(*) FROM tasks WHERE state = 'running') + (SELECT COUNT(*) FROM isolated_runs WHERE state != 'released') AS n").get()!;
    const allowance = claim.allowance?.[role];
    const wait = runtimeWait(db, order.repo);
    const why = wait ? waitMessage(wait) : allowanceRefusal(db, claim.orderId, allowance);
    if (why || Number(busy.n) >= claim.workers || waitsFor(db, claim.orderId).length || ownerHold(db, claim.orderId)) {
      db.prepare(
        `INSERT INTO queued_starts (order_id, n, note, event_id, queued_at, allowance_key) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (order_id) DO UPDATE SET allowance_key = excluded.allowance_key`,
      ).run(claim.orderId, claim.n, claim.note ?? null, claim.eventId, now(), allowance?.key ?? null);
      dropResume(db, task.task_id as string);
      return why ? { queued: true, why } : { queued: true };
    }

    const { attemptId } = insertAttempt(db, {
      orderId: claim.orderId,
      taskId: task.task_id as string,
      slug: order.slug,
      role,
      eventId: claim.eventId,
      note: claim.note,
      minutes: claim.minutes[role]!,
      lastRunDir: claim.lastRunDir(role),
      runDir: claim.runDir,
      starterPid: claim.starterPid,
      at: now(),
      queuedAt: queued?.queued_at as string | undefined,
    });
    db.prepare("DELETE FROM queued_starts WHERE order_id = ?").run(claim.orderId);
    return { attemptId };
  });
}

export const queuedTasks = `queued_starts JOIN orders USING (order_id) JOIN tasks USING (order_id, n)`;
export const startable = `orders.state = 'open' AND tasks.state IN ('waiting', 'failed') AND tasks.retired_at IS NULL`;

/** The order's queued start, with the event that asked. One that can no longer start is dropped. */
export function queuedStart(db: Db, orderId: string): { n: number; note: string | undefined; event: Event } | undefined {
  return transaction(db, () => {
    const row = db
      .prepare(
        `SELECT n, note, event_id, events.kind, events.payload FROM ${queuedTasks} JOIN events USING (order_id, event_id)
         WHERE order_id = ? AND ${startable}`,
      )
      .get(orderId);
    if (!row) {
      // Its task runs until the stop is settled, and can start after that.
      if (db.prepare(`SELECT 1 FROM attempts WHERE order_id = ? AND ${isPendingStop}`).get(orderId)) return undefined;
      db.prepare("DELETE FROM queued_starts WHERE order_id = ?").run(orderId);
      return undefined;
    }
    return {
      n: row.n as number,
      note: (row.note as string | null) ?? undefined,
      event: { eventId: row.event_id as string, kind: row.kind as Event["kind"], payload: JSON.parse(row.payload as string) },
    };
  });
}

export interface QueuedCandidate {
  orderId: string;
  slug: string;
  repo: string;
  factory: string;
  taskId: string;
  role: string;
  /** As the last claim resolved it, so it may be NULL or stale. */
  key: string | null;
  homeCommit: string | null;
}

/**
 * Every queued start that nothing but the allowance and the free workers may keep from starting, the one that has waited
 * longest first.
 */
export function queuedCandidates(db: Db): QueuedCandidate[] {
  return db
    .prepare(
      `SELECT orders.order_id AS orderId, slug, repo, factory, task_id AS taskId, role, allowance_key AS key,
         home_commit AS homeCommit
       FROM ${queuedTasks} WHERE ${startable} AND NOT ${isWaiting} AND NOT ${isHeld} AND lead_pid IS NULL
       AND NOT EXISTS (SELECT 1 FROM tasks other WHERE other.order_id = orders.order_id AND other.state = 'running')
       ORDER BY queued_at, queued_starts.rowid`,
    )
    .all()
    .map((row) => ({ ...row }) as unknown as QueuedCandidate);
}

/** The factory of each running task. */
export function runningFactories(db: Db): string[] {
  return db
    .prepare("SELECT factory FROM tasks JOIN orders USING (order_id) WHERE tasks.state = 'running' UNION ALL SELECT factory FROM isolated_runs WHERE state != 'released'")
    .all()
    .map((row) => row.factory as string);
}

/** The attempt that this event claimed, if no wrapper has been heard from. */
export function unstartedAttempt(db: Db, eventId: string) {
  const row = db
    .prepare(
      `SELECT attempt_id, attempts.order_id, n, role, stage, brief, checks, note, run_dir, started_at, attempts.task_id
       FROM attempts JOIN tasks USING (task_id)
       WHERE event_id = ? AND terminal IS NULL AND result = 'running'`,
    )
    .get(eventId);
  if (!row) return undefined;
  const previous = db
    .prepare(
      `SELECT attempt_id FROM attempts WHERE task_id = ? AND attempt_id != ? AND ${isCharged}
       ORDER BY rowid DESC LIMIT 1`,
    )
    .get(row.task_id!, row.attempt_id!);
  // The files of one run share its log, which the brief shows once.
  const failedChecks = db
    .prepare(
      `SELECT group_concat(name, ', ' ORDER BY rowid) AS name, log_path FROM proofs WHERE attempt_id = ? AND NOT passed
       GROUP BY log_path ORDER BY MIN(rowid)`,
    )
    .all(previous?.attempt_id ?? "")
    .map((proof) => ({ name: proof.name as string, logPath: proof.log_path as string }));
  // The last review before this task, so that a retry after a later review still gets what the task is to fix.
  const review = db
    .prepare(
      `SELECT outcome, summary, findings, run_dir FROM attempts JOIN tasks USING (task_id, order_id)
       WHERE order_id = ? AND reviewed_change IS NOT NULL AND n < ? ORDER BY attempts.rowid DESC LIMIT 1`,
    )
    .get(row.order_id!, row.n!);
  const asked = review?.outcome === "changes_requested" ? review : undefined;
  return {
    findings: (asked && shownSummary(asked)) as string | undefined,
    findingRecords: (asked && findingsOf(asked.findings)) ?? undefined,
    findingsRunDir: asked?.run_dir as string | undefined,
    attemptId: row.attempt_id as string,
    role: row.role as string,
    stage: row.stage as string | null,
    brief: row.brief as string,
    checks: JSON.parse(row.checks as string) as string[],
    note: row.note as string | null,
    runDir: row.run_dir as string,
    startedAt: row.started_at as string,
    failedChecks,
  };
}
