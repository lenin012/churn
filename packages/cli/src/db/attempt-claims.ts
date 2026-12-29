// What a claim of an attempt takes and gives, and why one is refused.
import type { Db } from "./connection.ts";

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
  if (allowance?.level === "hold") return allowance.reason;
  if (allowance?.level !== "slow") return;
  const busy = db
    .prepare(
      `SELECT 1 FROM tasks JOIN orders USING (order_id)
       WHERE tasks.state = 'running' AND task_id IS NOT ?
         AND factory = (SELECT factory FROM orders WHERE order_id = ?)`,
    )
    .get(except ?? null, orderId);
  return busy ? allowance.reason : undefined;
}
