// What a claim of an attempt takes and gives, and why one is refused.
import { waitMessage } from "../wait-message.ts";
import { isPendingStop, setTaskState } from "./attempts.ts";
import { type Db, now, transaction } from "./connection.ts";
import { addAttemptOutbox } from "./outbox.ts";
import { dropResume, heldRefusal, ownerHold } from "./owner-stops.ts";
import { runtimeWait } from "./runtime-waits.ts";

export interface Claim {
  factory: string;
  repo: string;
  slug: string;
  title: string;
  goal: string;
  definitionHash: string;
  role: string;
  checks: string[];
  eventId?: string;
  minutes: number;
  /** The commit of the project home that a new order is pinned to. */
  homeCommit?: string | null;
  /** The lane of a new order. An existing order with another one is refused. */
  lane?: string;
  /** The highest attempt number of this slug and role that has a run directory. */
  lastRunDir: number;
  runDir: (attemptId: string) => string;
}

export interface Claimed {
  attemptId: string;
  runDir: string;
  checks: string[];
  startedAt: string;
}

export function attemptByEvent(db: Db, eventId: string): { terminal: string | null; runDir: string } | undefined {
  const row = db.prepare("SELECT terminal, run_dir FROM attempts WHERE event_id = ?").get(eventId);
  return row && { terminal: row.terminal as string | null, runDir: row.run_dir as string };
}

/** A cancelled order takes no more work. Call inside a transaction. */
export function refuseCancelled(db: Db, orderId: string) {
  const state = db.prepare("SELECT state FROM orders WHERE order_id = ?").get(orderId)?.state;
  if (state === "cancelled") throw new Error(`work order ${orderId} is cancelled`);
}

/** A ready verdict on the allowance of a role: `key` is 'none' for an ungated role. */
export interface StartAllowance {
  key: string;
  level: "open" | "slow" | "hold";
  reason: string;
}

/**
 * Why the allowance refuses a start of the order now, or nothing. Slow lets one task of the factory run at a time;
 * `except` is a task that does not count. Call inside a transaction.
 */
export function allowanceRefusal(db: Db, orderId: string, allowance: StartAllowance | undefined, except?: string): string | undefined {
  const factory = db.prepare("SELECT factory FROM orders WHERE order_id = ?").get(orderId)?.factory as string;
  return factoryAllowanceRefusal(db, factory, allowance, { task: except });
}

export function factoryAllowanceRefusal(db: Db, factory: string, allowance: StartAllowance | undefined, except: { task?: string; run?: string } = {}): string | undefined {
  if (allowance?.level === "hold") return allowance.reason;
  if (allowance?.level !== "slow") return;
  const busy = db
    .prepare(
      `SELECT 1 FROM tasks JOIN orders USING (order_id)
       WHERE tasks.state = 'running' AND task_id IS NOT ?
         AND factory = ?
       UNION ALL SELECT 1 FROM isolated_runs WHERE factory = ? AND state != 'released' AND run_id IS NOT ?`,
    )
    .get(except.task ?? null, factory, factory, except.run ?? null);
  return busy ? allowance.reason : undefined;
}

/** Inserts the attempt, and its order and task if they are new. */
export function claimAttempt(
  db: Db,
  claim: Claim & { allowance?: StartAllowance },
): Claimed | { existing: { terminal: string | null; runDir: string } } {
  return transaction(db, () => {
    const existing = claim.eventId === undefined ? undefined : attemptByEvent(db, claim.eventId);
    if (existing) return { existing };
    const wait = runtimeWait(db, claim.repo);
    if (wait) throw new Error(`${waitMessage(wait)}. No attempt was started.`);
    const at = now();

    db.prepare(
      `INSERT INTO orders (order_id, factory, repo, slug, title, goal, state, branch, definition_hash, created_at, updated_at,
         home_commit, lane)
       VALUES (?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, ?) ON CONFLICT (repo, slug) DO NOTHING`,
    ).run(`${claim.factory}/${claim.slug}`, claim.factory, claim.repo, claim.slug, claim.title, claim.goal,
      `churn/${claim.slug}`, claim.definitionHash, at, at, claim.homeCommit ?? null, claim.lane ?? null);
    const order = db.prepare("SELECT order_id, lane FROM orders WHERE repo = ? AND slug = ?").get(claim.repo, claim.slug)!;
    const orderId = order.order_id as string;
    refuseCancelled(db, orderId);
    if (claim.lane !== undefined && order.lane !== claim.lane) {
      const stored = order.lane === null ? "no lane" : `lane "${order.lane}"`;
      throw new Error(`work order ${orderId} is in ${stored}, not in lane "${claim.lane}"`);
    }
    if (ownerHold(db, orderId)) throw new Error(heldRefusal(orderId));
    const stopping = db.prepare(`SELECT attempt_id FROM attempts WHERE order_id = ? AND ${isPendingStop}`).get(orderId);
    if (stopping) throw new Error(`attempt ${stopping.attempt_id} of ${orderId} is still being stopped`);
    // The throw also takes back a new order.
    const refusal = allowanceRefusal(db, orderId, claim.allowance);
    if (refusal) throw new Error(refusal);

    let task = db
      .prepare("SELECT task_id, checks FROM tasks WHERE order_id = ? AND role = ? AND state IN ('waiting', 'running') AND retired_at IS NULL")
      .get(orderId, claim.role) as { task_id: string; checks: string } | undefined;
    if (!task) {
      const n = Number(db.prepare("SELECT COALESCE(MAX(n), 0) + 1 AS n FROM tasks WHERE order_id = ?").get(orderId)!.n);
      task = { task_id: `${orderId}#${n}`, checks: JSON.stringify(claim.checks) };
      db.prepare(
        `INSERT INTO tasks (task_id, order_id, n, role, brief, state, checks, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'waiting', ?, ?, ?)`,
      ).run(task.task_id, orderId, n, claim.role, claim.goal, task.checks, at, at);
    }

    const { attemptId, runDir } = insertAttempt(db, {
      ...claim,
      orderId,
      taskId: task.task_id,
      starterPid: process.pid,
      at,
      direct: true,
    });
    return { attemptId, runDir, checks: JSON.parse(task.checks), startedAt: at };
  });
}

/** Inserts the next attempt of the slug and role, and marks its task running. Call inside a transaction. */
export function insertAttempt(
  db: Db,
  attempt: {
    orderId: string;
    taskId: string;
    slug: string;
    role: string;
    eventId?: string;
    note?: string;
    minutes: number;
    lastRunDir: number;
    runDir: (attemptId: string) => string;
    starterPid: number;
    at: string;
    queuedAt?: string;
    direct?: boolean;
  },
) {
  const prefix = `${attempt.slug}/${attempt.role}/`;
  const taken = db
    .prepare("SELECT attempt_id FROM attempts WHERE substr(attempt_id, 1, length(?1)) = ?1")
    .all(prefix)
    .map((row) => Number((row.attempt_id as string).slice(prefix.length)));
  const attemptId = `${prefix}${Math.max(attempt.lastRunDir, ...taken) + 1}`;
  const runDir = attempt.runDir(attemptId);

  db.prepare(
    `INSERT INTO attempts (attempt_id, order_id, task_id, event_id, note, starter_pid, run_dir, result, minutes, started_at,
       queued_at, direct, home_commit)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'running', ?, ?, ?, ?, (SELECT home_commit FROM orders WHERE order_id = ?))`,
  ).run(attemptId, attempt.orderId, attempt.taskId, attempt.eventId ?? null, attempt.note ?? null, attempt.starterPid,
    runDir, attempt.minutes, attempt.at, attempt.queuedAt ?? null, attempt.direct ? 1 : null, attempt.orderId);
  addAttemptOutbox(db, attemptId, "attempt.started");
  setTaskState(db, attempt.taskId, "running");
  dropResume(db, attempt.taskId);
  return { attemptId, runDir };
}
