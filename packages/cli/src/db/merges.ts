// Whether a work order may merge, and the records of merges and foreman runs.
import { randomUUID } from "node:crypto";
import { latestReview } from "./attempts.ts";
import { type Db, now, transaction } from "./connection.ts";
import { newestKind } from "./events.ts";
import { featureOf, isLanding, oneOrderFeature } from "./features.ts";
import { homePatchOf } from "./home-patches.ts";
import { alive, startTime } from "./locks.ts";
import { block, isOwnerInput, orderById, type OwnerStep } from "./orders.ts";
import { addOutbox } from "./outbox.ts";
import { ownerGateRefusal, revisionRefusal } from "./owner-gates.ts";
import { HELD, heldRefusal, isSettled, ownerHold } from "./owner-stops.ts";
import { joinLine } from "./test-line.ts";

/** The step of a merge that stopped for a reason to be fixed, for whoever asked for it. */
export function fixStep(orderId: string, by: Merger): OwnerStep {
  const next =
    by === "owner"
      ? `Fix what stopped the merge, then run \`churn merge ${orderId}\``
      : `Fix what stopped the merge, or describe how in a file, then run \`churn say ${orderId} --text-file <file>\``;
  return { action: { kind: "fix" }, next };
}

/** Who gives the command to merge. */
export type Merger = "owner" | "foreman";

/** Why a merge that a worker can fix did not land. */
export type MergeFailure =
  | { cause: "conflict"; files: string[] }
  | { cause: "check"; commit: string; checks: { name: string; logPath: string }[] }
  // The change is not the one that the latest review approved, or `why` says what differs from the owner's approval.
  | { cause: "review"; why?: string };

/** The order's newest merge that failed a check, however many events came after it. */
export function newestCheckFailure(db: Db, orderId: string): MergeFailure | undefined {
  const row = db
    .prepare(
      `SELECT payload FROM events WHERE order_id = ? AND kind = 'merge_failed'
       AND json_extract(payload, '$.cause') = 'check' ORDER BY rowid DESC LIMIT 1`,
    )
    .get(orderId);
  return row && JSON.parse(row.payload as string);
}

/** A row without a start time was written by the earlier code. */
export const mergeLives = (pid: number, started: string | null) => (started === null ? alive(pid) : startTime(pid) === started);

/** The live merge process of the order. This process is left out, so that a merge does not refuse itself. */
export function mergeUnderWay(
  db: Db,
  orderId: string,
): { askedAt: string; doing: "waiting" | "checking"; by: Merger } | undefined {
  const row = db.prepare("SELECT pid, started, asked_at, doing, asked_by FROM merges WHERE order_id = ?").get(orderId);
  if (!row || row.pid === process.pid || !mergeLives(row.pid as number, row.started as string | null)) return undefined;
  return { askedAt: row.asked_at as string, doing: row.doing as "waiting" | "checking", by: row.asked_by as Merger };
}

/**
 * Why the reviews do not allow a merge. Whether the change is still the approved one is for the merge to see. A later
 * attempt that committed nothing new leaves the approval in place.
 */
export function reviewRefusal(db: Db, orderId: string): string | undefined {
  if (isLanding(db, orderId)) return undefined;
  const whole = oneOrderFeature(db, orderId);
  if (whole) return unverified(db, orderId, whole.verifier);
  const review = latestReview(db, orderId);
  if (!review) return "the change has no review";
  if (review.outcome !== "approve") return "the latest review asked for changes";
  const later = db
    .prepare(
      `SELECT 1 FROM attempts WHERE order_id = ? AND result != 'not_started'
       AND (base_commit IS NULL OR head_commit IS NULL OR head_commit != base_commit)
       AND rowid > (SELECT rowid FROM attempts WHERE attempt_id = ?)`,
    )
    .get(orderId, review.attemptId);
  return later && "a task ran after the latest review";
}

/**
 * Why the order may not be merged, or nothing if it may. `review` says that the factory has a review stage; a caller
 * without the definition leaves it out, and the merge itself refuses. `gate` says that the order's lane has an owner
 * gate; an order that waited at one needs its approval either way.
 */
export function mergeRefusal(
  db: Db,
  orderId: string,
  by: Merger,
  review = false,
  { gate = false } = {},
): string | undefined {
  const { state } = orderById(db, orderId);
  if (homePatchOf(db, orderId)) return "the work order returns a patch of the project home, which only you apply";
  // The foreman's role tells it to block the order when a tool refuses, so this one tells it to stop.
  if (mergeUnderWay(db, orderId)) return `a merge is already under way${by === "foreman" ? ". Stop now." : ""}`;
  if (state !== "open" && !(by === "owner" && state === "blocked")) return `the work order is ${state}`;
  if (by === "foreman" && newestKind(db, orderId) === "merge_failed") {
    return "the merge failed, and only a later event allows another";
  }
  if (!db.prepare("SELECT 1 FROM tasks WHERE order_id = ?").get(orderId)) return "the work order has no task";
  const task = db.prepare(`SELECT n, state FROM tasks WHERE order_id = ? AND NOT ${isSettled} ORDER BY n`).get(orderId);
  if (task) return `task ${task.n} is ${task.state}`;
  const unrevised = revisionRefusal(db, orderId, review);
  if (unrevised) return unrevised;
  const unapproved = review ? reviewRefusal(db, orderId) : undefined;
  if (unapproved) return unapproved;
  const ungated = ownerGateRefusal(db, orderId, gate);
  if (ungated) return ungated;
  // Last, so that it defers only a merge that would otherwise happen.
  if (ownerHold(db, orderId)) return `${heldRefusal(orderId)}${by === "foreman" ? ". Stop now." : ""}`;
  return undefined;
}

/** Whether the foreman asked for a merge on this event and was not refused. */
export function mergeDecided(db: Db, eventId: string): boolean {
  return Boolean(
    db
      .prepare(
        // A refusal for the owner's hold only defers the decision.
        `SELECT 1 FROM decisions WHERE event_id = ? AND tool = 'merge' AND NOT voided AND NOT is_error
         AND (result NOT LIKE 'refused:%' OR result LIKE 'refused: ${HELD}%')`,
      )
      .get(eventId),
  );
}

/**
 * Makes a failed merge an event of the order, and reopens it. Returns false, and writes nothing, when the order has had
 * `cap` of them since the owner's last input.
 */
export function recordMergeFailure(db: Db, orderId: string, failure: MergeFailure, cap: number): boolean {
  return transaction(db, () => {
    const { n } = db
      .prepare(
        `SELECT COUNT(*) AS n FROM events WHERE order_id = ?1 AND kind = 'merge_failed'
         AND rowid > COALESCE((SELECT MAX(rowid) FROM events WHERE order_id = ?1 AND ${isOwnerInput}), 0)`,
      )
      .get(orderId)!;
    if (Number(n) >= cap) return false;
    db.prepare("INSERT INTO events (event_id, order_id, kind, payload, created_at) VALUES (?, ?, 'merge_failed', ?, ?)").run(
      `merge_failed:${randomUUID()}`, orderId, JSON.stringify(failure), now());
    const { repo, state } = orderById(db, orderId);
    db.prepare("UPDATE orders SET state = 'open', reason = NULL, owner_action = NULL, updated_at = ? WHERE order_id = ?")
      .run(now(), orderId);
    if (state === "blocked") addOutbox(db, "order.reopened", { repo, id: orderId, state: "open" });
    return true;
  });
}

/** The class of a merge's ticket, fixed when the merge is asked: only layered checks give it priority. */
const mergeClass = (layered: boolean) => (layered ? "priority" : "fifo");

/**
 * Starts a merge process and records it, or returns why not. With `leftover`, a merged order is not refused. A killed
 * merge leaves its row, which the next one replaces.
 */
export function addMerge(
  db: Db,
  orderId: string,
  by: Merger,
  start: () => number | undefined,
  { leftover = false, review = false, gate = false, layered = false } = {},
): string | undefined {
  // The new process opens the database, which takes the write lock, so it waits there until its row is committed. Two
  // callers at once wait for each other in the same way.
  return transaction(db, () => {
    const refusal = mergeRefusal(db, orderId, by, review, { gate });
    if (refusal && (!leftover || mergeUnderWay(db, orderId))) return refusal;
    const pid = start();
    if (pid === undefined) throw new Error("the merge process did not start");
    db.prepare(
      "INSERT OR REPLACE INTO merges (order_id, pid, started, asked_at, doing, asked_by) VALUES (?, ?, ?, ?, 'waiting', ?)",
    ).run(orderId, pid, startTime(pid) ?? null, now(), by);
    // The place in line is the order of asking, not of when the process gets to run. A slice lands without the line.
    if (!featureOf(db, orderId)) {
      joinLine(db, { orderId, repo: orderById(db, orderId).repo, pid, merge: mergeClass(layered) });
    }
    return undefined;
  });
}

/** The orders whose merge was killed: its process is dead, and it did not remove its row. */
export function deadMerges(db: Db): { orderId: string; slug: string; repo: string }[] {
  return db
    .prepare("SELECT order_id AS orderId, slug, repo, pid, started FROM merges JOIN orders USING (order_id)")
    .all()
    .filter((row) => !mergeLives(row.pid as number, row.started as string | null))
    .map((row) => ({ orderId: row.orderId as string, slug: row.slug as string, repo: row.repo as string }));
}

/**
 * Starts a dead merge once more, for the same asker, and blocks the order when that one has died too. A merge that died
 * before its checks does not count. Says whether it blocked an open order.
 */
export function restartMerge(
  db: Db,
  orderId: string,
  start: (by: Merger) => number | undefined,
  { layered = false } = {},
): boolean {
  // Read again under the write lock, so that of two callers only one starts a process.
  return transaction(db, () => {
    const row = db.prepare("SELECT pid, started, doing, asked_by, restarted FROM merges WHERE order_id = ?").get(orderId);
    if (!row || mergeLives(row.pid as number, row.started as string | null)) return false;
    if (row.restarted) {
      db.prepare("DELETE FROM merges WHERE order_id = ?").run(orderId);
      const reason = "merge: the merge process died, and so did the one started in its place";
      return block(db, orderId, reason, fixStep(orderId, row.asked_by as Merger));
    }
    const pid = start(row.asked_by as Merger);
    if (pid === undefined) throw new Error("the merge process did not start");
    db.prepare("UPDATE merges SET pid = ?, started = ?, doing = 'waiting', restarted = ? WHERE order_id = ?")
      .run(pid, startTime(pid) ?? null, Number(row.doing === "checking"), orderId);
    // At the back of the line. The dead runner's ticket stays until nothing of its check runs.
    if (!featureOf(db, orderId)) {
      joinLine(db, { orderId, repo: orderById(db, orderId).repo, pid, merge: mergeClass(layered) });
    }
    return false;
  });
}

export function hasMerge(db: Db, orderId: string, pid: number): boolean {
  return Boolean(db.prepare("SELECT 1 FROM merges WHERE order_id = ? AND pid = ?").get(orderId, pid));
}

export function setMergeChecking(db: Db, orderId: string, pid: number) {
  db.prepare("UPDATE merges SET doing = 'checking' WHERE order_id = ? AND pid = ?").run(orderId, pid);
}

export function removeMerge(db: Db, orderId: string, pid: number) {
  db.prepare("DELETE FROM merges WHERE order_id = ? AND pid = ?").run(orderId, pid);
}

/** A killed wake leaves its row, which the next one replaces. */
export function addForemanRun(db: Db, orderId: string) {
  db.prepare("INSERT OR REPLACE INTO foreman_runs (order_id, pid, asked_at) VALUES (?, ?, ?)").run(orderId, process.pid, now());
}

export function removeForemanRun(db: Db, orderId: string) {
  db.prepare("DELETE FROM foreman_runs WHERE order_id = ? AND pid = ?").run(orderId, process.pid);
}

/** The live foreman run of the order. */
export function foremanRun(db: Db, orderId: string): { askedAt: string } | undefined {
  const row = db.prepare("SELECT pid, asked_at FROM foreman_runs WHERE order_id = ?").get(orderId);
  if (!row || !alive(row.pid as number)) return undefined;
  return { askedAt: row.asked_at as string };
}

/** Why a one-order feature may not merge: its one review, and then the tester-fixer's pass, must have happened. */
export function unverified(db: Db, orderId: string, verifier: string): string | undefined {
  const review = latestReview(db, orderId);
  if (!review) return "the change has no review";
  const last = db
    .prepare(
      `SELECT role, tasks.state FROM attempts JOIN tasks USING (task_id, order_id)
       WHERE order_id = ? AND result != 'not_started'
       AND attempts.rowid > (SELECT rowid FROM attempts WHERE attempt_id = ?) ORDER BY attempts.rowid DESC LIMIT 1`,
    )
    .get(orderId, review.attemptId);
  return last?.role === verifier && last.state === "passed" ? undefined : `the ${verifier} has not passed since the review`;
}
