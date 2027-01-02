// What the owner adds to a work order: input, revisions and answers to owner gates.
import { type GateAnswer, parseAnswer, replyLines } from "../owner-gate.ts";
import { latestReview, reviewState } from "./attempts.ts";
import { type Db, now, transaction } from "./connection.ts";
import { type GateInput, insertInput, nextEvent, settleEvent } from "./events.ts";
import { isLanding, oneOrderFeature } from "./features.ts";
import { block, orderById, ownerStep, replyStep } from "./orders.ts";
import { addOutbox } from "./outbox.ts";
import type { Carrier } from "./requests.ts";

/**
 * What the owner adds to a work order. It reopens a blocked one. To one that waits for the owner's merge it is a
 * revision: a direction to change the work, which approves nothing. Its event keeps the number of the order's newest
 * task, and only a later one carries it out (ADR 0091).
 */
export function addInput(
  db: Db, orderId: string, text: string, source?: "say" | { blockedOnly?: boolean; delegated?: string }, carriedBy?: Carrier,
): string {
  return transaction(db, () => {
    const { state } = orderById(db, orderId);
    if (typeof source === "object" && source.blockedOnly && state !== "blocked") throw new Error(`work order ${orderId} is not blocked`);
    if (typeof source === "object" && source.blockedOnly && pendingOwnerGate(db, orderId)) {
      throw new Error(`work order ${orderId} waits at its owner gate, which only your reply answers`);
    }
    if (state === "merged" || state === "cancelled") throw new Error(`work order ${orderId} is ${state}`);
    const answered = answerOwnerGate(db, orderId, text);
    if (answered) return reopenWithInput(db, orderId, text, { ...answered, carriedBy });
    const row = db.prepare("SELECT order_id, state, reason, owner_action FROM orders WHERE order_id = ?").get(orderId)!;
    const attribution = source === "say" ? { say: true } : typeof source === "object" && source.delegated ? { delegated: source.delegated } : {};
    if (ownerStep(row)?.action.kind !== "merge") return reopenWithInput(db, orderId, text, { ...attribution, carriedBy });
    if (!text.trim()) {
      throw new Error(`work order ${orderId} waits for your merge: to send it back, say what to change. Nothing was recorded`);
    }
    // A dead one too, because a reconcile starts it again, and it would land the change that was sent back.
    if (db.prepare("SELECT 1 FROM merges WHERE order_id = ? AND asked_by = 'owner'").get(orderId)) {
      throw new Error(`work order ${orderId} has a merge of yours that has not ended, and nothing was recorded`);
    }
    const { n } = db.prepare("SELECT COALESCE(MAX(n), 0) AS n FROM tasks WHERE order_id = ?").get(orderId)!;
    return reopenWithInput(db, orderId, text, { revisesAfter: Number(n), ...attribution, carriedBy });
  });
}

/** What the owner sent back, oldest first. `after` is the number of the newest task at that moment. */
export function ownerRevisions(db: Db, orderId: string): { text: string; after: number }[] {
  return db
    .prepare(
      `SELECT json_extract(payload, '$.text') AS text, json_extract(payload, '$.revisesAfter') AS after FROM events
       WHERE order_id = ? AND kind = 'input' AND json_extract(payload, '$.revisesAfter') IS NOT NULL ORDER BY rowid`,
    )
    .all(orderId)
    .map((row) => ({ text: row.text as string, after: row.after as number }));
}

export function isRevision(db: Db, eventId: string): boolean {
  const sql = "SELECT 1 FROM events WHERE event_id = ? AND json_extract(payload, '$.revisesAfter') IS NOT NULL";
  return db.prepare(sql).get(eventId) !== undefined;
}

/** The newest revision and what it still misses, or nothing once a task has carried it out and a review has read it. */
export function openRevision(db: Db, orderId: string): { text: string; missing: "work" | "review" } | undefined {
  const revision = ownerRevisions(db, orderId).at(-1);
  if (!revision) return undefined;
  const whole = oneOrderFeature(db, orderId);
  const work = db
    .prepare(
      `SELECT n FROM tasks WHERE order_id = ?1 AND n > ?2 AND state = 'passed' AND (?3 IS NULL OR role = ?3)
       AND NOT EXISTS (SELECT 1 FROM attempts WHERE attempts.task_id = tasks.task_id AND reviewed_change IS NOT NULL)
       ORDER BY n LIMIT 1`,
    )
    .get(orderId, revision.after, whole?.verifier ?? null);
  if (!work) return { text: revision.text, missing: "work" };
  if (whole || isLanding(db, orderId)) return undefined;
  const { reviews } = reviewState(db, orderId);
  if (!reviews.length || reviews.some((review) => review.task > (work.n as number))) return undefined;
  return { text: revision.text, missing: "review" };
}

/** Why an open revision does not allow a merge. `review` is as in `mergeRefusal`. */
export function revisionRefusal(db: Db, orderId: string, review: boolean): string | undefined {
  const missing = openRevision(db, orderId)?.missing;
  if (missing === "work") return "the owner sent the change back, and no task has revised it since";
  return missing && review ? "the owner sent the change back, and the revision has no review" : undefined;
}

/** The order's newest owner gate, if it has no answer yet. */
export function pendingOwnerGate(db: Db, orderId: string):
  { attemptId: string; code: string; answers: GateAnswer[] } | undefined {
  const row = db
    .prepare("SELECT attempt_id, code, answers, answered_at FROM owner_gates WHERE order_id = ? ORDER BY rowid DESC LIMIT 1")
    .get(orderId);
  if (!row || row.answered_at !== null) return undefined;
  return { attemptId: row.attempt_id as string, code: row.code as string, answers: JSON.parse(row.answers as string) };
}

/**
 * Stores the reply as the answer of the pending owner gate, and returns what the input's event carries. While a gate is
 * pending, anything but a valid answer is refused, as is an older code of the order at any time. Call inside a
 * transaction.
 */
function answerOwnerGate(db: Db, orderId: string, text: string): GateInput | undefined {
  const pending = pendingOwnerGate(db, orderId);
  const words = text.split("\n", 1)[0]!.trim().split(/\s+/);
  const older = db.prepare("SELECT code FROM owner_gates WHERE order_id = ?").all(orderId)
    .some(({ code }) => code !== pending?.code && words.includes(code as string));
  const given = pending && !older ? parseAnswer(text, pending) : undefined;
  if (!given) {
    if (pending) {
      throw new Error(`work order ${orderId} waits at its owner gate, and nothing was recorded. ${replyLines(orderId, pending)}`);
    }
    if (older) throw new Error(`that code of work order ${orderId} is no longer current, and nothing was recorded`);
    return undefined;
  }
  const { answer, directions } = given;
  db.prepare("UPDATE owner_gates SET answer = ?, directions = ?, answered_at = ? WHERE attempt_id = ?")
    .run(answer, directions, now(), pending!.attemptId);
  const { to, affirmative } = pending!.answers.find((found) => found.answer === answer)!;
  return { answer, directions, to, affirmative };
}

/** The owner gate that the latest review opened, once it has an answer. */
function answeredGate(db: Db, orderId: string):
  { change: string; digest: string; directions: string; affirmative: boolean } | undefined {
  const review = latestReview(db, orderId);
  const row = review && db
    .prepare("SELECT change, digest, answer, answers, directions FROM owner_gates WHERE attempt_id = ? AND answer IS NOT NULL")
    .get(review.attemptId);
  if (!row) return undefined;
  const affirmative = (JSON.parse(row.answers as string) as GateAnswer[])
    .some(({ answer, affirmative }) => affirmative && answer === row.answer);
  return { change: row.change as string, digest: row.digest as string, directions: row.directions as string, affirmative };
}

/** What the owner approved at the latest review's gate. */
export function approvedOwnerGate(db: Db, orderId: string): { change: string; digest: string } | undefined {
  const gate = answeredGate(db, orderId);
  return gate?.affirmative ? gate : undefined;
}

/** The directions of the owner's open revision, else those given at the owner gate, until the next review. */
export function ownerDirections(db: Db, orderId: string): string | undefined {
  const revision = openRevision(db, orderId);
  if (revision) return revision.text.trim();
  const gate = answeredGate(db, orderId);
  return gate && !gate.affirmative ? gate.directions : undefined;
}

export function hasOwnerGateRecord(db: Db, orderId: string): boolean {
  return db.prepare("SELECT 1 FROM owner_gates WHERE order_id = ?").get(orderId) !== undefined;
}

/** Records that the order waits at its owner gate, blocks it with the reason, and settles the event that led there. */
export function openOwnerGate(
  db: Db,
  { attemptId, orderId, change, digest, code, answers, reason, eventId }: {
    attemptId: string; orderId: string; change: string; digest: string; code: string; answers: GateAnswer[];
    reason: string; eventId: string;
  },
) {
  transaction(db, () => {
    db.prepare(
      `INSERT INTO owner_gates (attempt_id, order_id, change, digest, code, answers, opened_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(attemptId, orderId, change, digest, code, JSON.stringify(answers), now());
    block(db, orderId, reason, replyStep(orderId));
    settleEvent(db, eventId);
  });
}

/**
 * Why the order's owner gate does not let it merge. An order that never waited at one is refused only when the caller
 * says that it needs one.
 */
export function ownerGateRefusal(db: Db, orderId: string, needed: boolean): string | undefined {
  if (!needed && !hasOwnerGateRecord(db, orderId)) return undefined;
  if (!approvedOwnerGate(db, orderId)) return "the owner gate has no approval of the latest review";
  const review = latestReview(db, orderId);
  // The one that opened the gate is the review, so whatever came after it was not what the owner saw.
  const later = db
    .prepare(
      `SELECT 1 FROM attempts WHERE order_id = ? AND result != 'not_started'
       AND rowid > (SELECT rowid FROM attempts WHERE attempt_id = ?)`,
    )
    .get(orderId, review!.attemptId);
  return later && "a task ran after the owner gate opened";
}

/** Reopens the order if it is blocked, and gives it the owner's input. Call inside a transaction. */
export function reopenWithInput(
  db: Db, orderId: string, text: string,
  extra?: (GateInput | { revisesAfter?: number; say?: boolean }) & { carriedBy?: Carrier },
): string {
  const { repo, state } = orderById(db, orderId);
  db.prepare("UPDATE orders SET state = 'open', reason = NULL, owner_action = NULL, updated_at = ? WHERE order_id = ?")
    .run(now(), orderId);
  if (state === "blocked") addOutbox(db, "order.reopened", { repo, id: orderId, state: "open" });
  return insertInput(db, orderId, { text, ...extra });
}

/**
 * Reopens a blocked order under a grant. With no event left to handle, it adds one that names the grant. Returns that
 * event, if it added one.
 */
export function reopenDelegated(db: Db, orderId: string, text: string, grantId: string): string | null {
  return transaction(db, () => {
    const row = db.prepare("SELECT order_id, repo, state, reason, owner_action FROM orders WHERE order_id = ?").get(orderId);
    if (row?.state !== "blocked" || ownerStep(row)?.action.kind === "merge") {
      throw new Error(`work order ${orderId} is not one that a grant reopens`);
    }
    if (pendingOwnerGate(db, orderId)) {
      throw new Error(`work order ${orderId} waits at its owner gate, which only your reply answers`);
    }
    db.prepare("UPDATE orders SET state = 'open', reason = NULL, owner_action = NULL, updated_at = ? WHERE order_id = ?")
      .run(now(), orderId);
    addOutbox(db, "order.reopened", { repo: row.repo as string, id: orderId, state: "open" });
    return nextEvent(db, orderId) ? null : insertInput(db, orderId, { text, delegated: grantId });
  });
}
