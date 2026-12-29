// The owner's holds of work orders, and the starts that a release resumes.
import { randomUUID } from "node:crypto";
import { markStopped, unfinished } from "./attempts.ts";
import { type Db, now, transaction } from "./connection.ts";
import { assertNoCycle, heldForLead } from "./lead.ts";
import { orderById, waitsFor } from "./orders.ts";

/** Whether the row `h` of `holds` holds its order: the owner has not released it, and its `until` has not merged. */
const isEffective = `h.released_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM orders target WHERE target.order_id = h.until AND target.state = 'merged')`;
/** Whether the owner holds the order in the row of `orders`. */
export const isHeld = `EXISTS (SELECT 1 FROM holds h WHERE h.order_id = orders.order_id AND ${isEffective})`;
/** Starts the refusal of what the owner's hold of an order does not allow. */
export const HELD = "the owner holds the work order";
export const heldRefusal = (orderId: string) => `${HELD}: run \`churn release ${orderId}\` to lift the hold`;

/** The owner's hold that is in effect on the order. */
export function ownerHold(db: Db, orderId: string): { by: string; at: string; until: string | null } | undefined {
  const row = db
    .prepare(`SELECT held_by AS "by", at, until FROM holds h WHERE order_id = ? AND ${isEffective}`)
    .get(orderId);
  return row && { by: row.by as string, at: row.at as string, until: row.until as string | null };
}

/** What it takes to queue a stopped attempt's task again. */
interface Resume {
  attemptId: string;
  n: number;
  note: string | null;
  /** The attempt's own event, or a settled one made for it if it has none. */
  eventId: string;
}

/**
 * Holds an unfinished order, until `until` merges if it is given, and stops its attempts; the caller ends what runs for
 * them. A new hold replaces the old one. An `until` that has merged already changes nothing.
 */
export function holdOrder(
  db: Db,
  orderId: string,
  by: string,
  until?: string,
): { held: false } | { held: true; stopped: string[] } {
  return transaction(db, () => {
    const { repo, state } = orderById(db, orderId);
    if (state === "merged" || state === "cancelled") throw new Error(`work order ${orderId} is ${state}`);
    // A dead merge too, because a reconcile starts it again.
    if (db.prepare("SELECT 1 FROM merges WHERE order_id = ?").get(orderId)) {
      throw new Error(`work order ${orderId} has a merge that has not ended`);
    }
    if (until !== undefined) {
      if (until === orderId) throw new Error(`work order ${orderId} cannot be held until itself`);
      const target = orderById(db, until);
      if (target.repo !== repo) throw new Error(`work order ${until} is of another project`);
      if (target.state === "cancelled") throw new Error(`work order ${until} is cancelled`);
      if (target.state === "merged") return { held: false };
    }

    const at = now();
    const old = db.prepare("SELECT resume FROM holds WHERE order_id = ?").get(orderId);
    // By task, so that the newest attempt of one is what resumes it.
    const resume = new Map((JSON.parse((old?.resume as string | undefined) ?? "[]") as Resume[]).map((r) => [r.n, r]));
    const running = db
      .prepare(
        `SELECT attempt_id, n, note, event_id FROM attempts JOIN tasks USING (task_id, order_id)
         WHERE order_id = ? AND ${unfinished} ORDER BY attempts.rowid`,
      )
      .all(orderId);
    const stopped = running.map((attempt) => {
      const attemptId = attempt.attempt_id as string;
      markStopped(db, attemptId, "hold");
      let eventId = attempt.event_id as string | null;
      if (eventId === null || !db.prepare("SELECT 1 FROM events WHERE event_id = ? AND order_id = ?").get(eventId, orderId)) {
        // Not an input, which would hand a manual order to the foreman.
        eventId = `resume:${randomUUID()}`;
        db.prepare(
          "INSERT INTO events (event_id, order_id, kind, payload, created_at, settled_at) VALUES (?, ?, 'attempt_ended', ?, ?, ?)",
        ).run(eventId, orderId, JSON.stringify({ result: "stopped", proofs: [] }), at, at);
      }
      const n = attempt.n as number;
      resume.set(n, { attemptId, n, note: attempt.note as string | null, eventId });
      return attemptId;
    });

    db.prepare(
      `INSERT OR REPLACE INTO holds (order_id, held_by, at, until, released_at, resume) VALUES (?, ?, ?, ?, NULL, ?)`,
    ).run(orderId, by, at, until ?? null, JSON.stringify([...resume.values()]));
    assertNoCycle(db, repo);
    db.prepare("UPDATE orders SET updated_at = ? WHERE order_id = ?").run(at, orderId);
    return { held: true, stopped };
  });
}

/**
 * Queues the start of one task that a hold stopped, if the order is open, no longer held, and has no task running or
 * queued. A task whose stop is not settled still runs. Each is queued once. Call inside a transaction.
 */
export function queueResume(db: Db, orderId: string) {
  const row = db
    .prepare(
      `SELECT resume FROM holds JOIN orders USING (order_id) WHERE order_id = ? AND orders.state = 'open' AND NOT ${isHeld}
       AND NOT EXISTS (SELECT 1 FROM tasks WHERE order_id = orders.order_id AND tasks.state = 'running')
       AND NOT EXISTS (SELECT 1 FROM queued_starts WHERE order_id = orders.order_id)`,
    )
    .get(orderId);
  if (!row) return;
  const resume = JSON.parse(row.resume as string) as Resume[];
  for (let next; (next = resume.shift()); ) {
    const task = db.prepare("SELECT state, retired_at FROM tasks WHERE order_id = ? AND n = ?").get(orderId, next.n);
    if (task?.state !== "waiting" && task?.state !== "failed" || task.retired_at !== null) continue;
    // An event starts one attempt, so the stopped one gives it up.
    db.prepare("UPDATE attempts SET event_id = NULL WHERE attempt_id = ? AND event_id = ?").run(next.attemptId, next.eventId);
    db.prepare("INSERT INTO queued_starts (order_id, n, note, event_id, queued_at) VALUES (?, ?, ?, ?, ?)").run(
      orderId, next.n, next.note, next.eventId, now());
    break;
  }
  db.prepare("UPDATE holds SET resume = ? WHERE order_id = ?").run(JSON.stringify(resume), orderId);
}

/** A task that is started or queued some other way is not resumed again. Call inside a transaction. */
export function dropResume(db: Db, taskId: string) {
  const row = db
    .prepare("SELECT order_id, n, resume FROM tasks JOIN holds USING (order_id) WHERE task_id = ?")
    .get(taskId);
  if (!row) return;
  const resume = (JSON.parse(row.resume as string) as Resume[]).filter((next) => next.n !== row.n);
  db.prepare("UPDATE holds SET resume = ? WHERE order_id = ?").run(JSON.stringify(resume), row.order_id!);
}

/**
 * Ends the owner's hold of a work order, drops the lead's waits, and keeps the lead from making it wait again. A block
 * and the required waits stay. `wake` says whether it can start now. An order held for the lead stays so until the
 * lead's run ends, which wakes it.
 */
export function releaseOrder(db: Db, orderId: string): { slug: string; wake: boolean } {
  return transaction(db, () => {
    const { slug, state } = orderById(db, orderId);
    if (state === "merged" || state === "cancelled") throw new Error(`work order ${orderId} is ${state}`);
    db.prepare("DELETE FROM order_dependencies WHERE order_id = ? AND reason IS NOT NULL").run(orderId);
    // The roster counts how long the foreman has been deciding from updated_at, which must not include the wait.
    db.prepare("UPDATE orders SET owner_released = 1, updated_at = ? WHERE order_id = ?").run(now(), orderId);
    db.prepare("UPDATE holds SET released_at = ? WHERE order_id = ? AND released_at IS NULL").run(now(), orderId);
    queueResume(db, orderId);
    return { slug, wake: state === "open" && !waitsFor(db, orderId).length && !heldForLead(db, orderId) };
  });
}
