// The events of work orders, and the decisions that tools made on them.
import { randomUUID } from "node:crypto";
import { type Db, now } from "./connection.ts";
import type { Provenance } from "./orders.ts";

/**
 * The event that a retry goes back to: the ends of attempts that the allowance ended are followed to the event that
 * started them, which says what the worker is to do.
 */
export function originEvent(db: Db, event: Event): Event {
  const earlier = db.prepare(
    `SELECT events.event_id, kind, payload FROM attempts JOIN events ON events.event_id = attempts.event_id
     WHERE 'ended:' || attempt_id = ? AND allowance IS NOT NULL`,
  );
  let found = event;
  for (let row; (row = earlier.get(found.eventId)); ) {
    found = { eventId: row.event_id as string, kind: row.kind as Event["kind"], payload: JSON.parse(row.payload as string) };
  }
  return found;
}

export function insertInput(
  db: Db,
  orderId: string,
  payload: { text: string; direct?: boolean; provenance?: Provenance; delegated?: string; revisesAfter?: number } &
    Partial<GateInput>,
): string {
  const eventId = `input:${randomUUID()}`;
  db.prepare("INSERT INTO events (event_id, order_id, kind, payload, created_at) VALUES (?, ?, 'input', ?, ?)").run(
    eventId, orderId, JSON.stringify(payload), now());
  return eventId;
}

/** What the input event of an owner gate's answer carries beside its text. */
export type GateInput = { answer: string; directions: string; to: string; affirmative: boolean };

export interface Event {
  eventId: string;
  kind: "input" | "attempt_ended" | "merge_failed";
  payload: any;
}

export function nextEvent(db: Db, orderId: string): Event | undefined {
  const row = db
    .prepare("SELECT event_id, kind, payload FROM events WHERE order_id = ? AND settled_at IS NULL ORDER BY rowid LIMIT 1")
    .get(orderId);
  return row && { eventId: row.event_id as string, kind: row.kind as Event["kind"], payload: JSON.parse(row.payload as string) };
}

export function settleEvent(db: Db, eventId: string) {
  db.prepare("UPDATE events SET settled_at = ? WHERE event_id = ?").run(now(), eventId);
}

/**
 * Whether a tool has already acted on this event. A call that failed acted on nothing: such is every call of a pi
 * that outlived its wake.
 */
export function wasDecided(db: Db, eventId: string): boolean {
  return Boolean(
    db
      .prepare(
        `SELECT 1 FROM decisions WHERE event_id = ?1 AND NOT voided AND NOT is_error
         UNION ALL SELECT 1 FROM attempts WHERE event_id = ?1
         UNION ALL SELECT 1 FROM queued_starts WHERE event_id = ?1`,
      )
      .get(eventId),
  );
}

export function recordDecision(
  db: Db,
  decision: { eventId: string; model: string | null; tool: string; args: string; result: string; isError: boolean },
) {
  db.prepare("INSERT INTO decisions (event_id, model, tool, args, result, is_error, at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(
    decision.eventId, decision.model, decision.tool, decision.args, decision.result, Number(decision.isError), now());
}

export const newestKind = (db: Db, orderId: string) =>
  db.prepare("SELECT kind FROM events WHERE order_id = ? ORDER BY rowid DESC LIMIT 1").get(orderId)?.kind;
