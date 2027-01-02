// The owner's holds of work orders, and the starts that a release resumes.
import { randomUUID } from "node:crypto";
import { isPendingStop, markStopped, unfinished } from "./attempts.ts";
import { type Db, now, transaction } from "./connection.ts";
import { featureOf, isLanding, oneOrderFeature } from "./features.ts";
import { assertNoCycle, heldForLead } from "./lead.ts";
import { reopenWithInput } from "./owner-gates.ts";
import { isUnfinished, type Order, orderById, ownerStep, waitsFor } from "./orders.ts";

/** Whether the row `h` of `holds` holds its order: the owner has not released it, and its `until` has not merged. */
const isEffective = `h.released_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM orders target WHERE target.order_id = h.until AND target.state = 'merged')`;
/** Whether the owner holds the order in the row of `orders`. */
export const isHeld = `EXISTS (SELECT 1 FROM holds h WHERE h.order_id = orders.order_id AND ${isEffective})`;
/** Starts the refusal of what the owner's hold of an order does not allow. */
export const HELD = "the owner holds the work order";
export const heldRefusal = (orderId: string) => `${HELD}: run \`churn release ${orderId}\` to lift the hold`;

/** Whether the row of `tasks` asks for no more work: it passed, or the owner retired it. */
export const isSettled = `(state = 'passed' OR retired_at IS NOT NULL)`;

/**
 * Retires a waiting or failed task: it keeps its state, counts as settled, and never runs again. An order that was
 * handed to the foreman gets an input that says so. A refusal changes nothing.
 */
export function retireTask(
  db: Db,
  orderId: string,
  n: number,
  { by, reason, reviewRoles }: { by: string; reason: string; reviewRoles: string[] },
): { slug: string; retired: { by: string; at: string; reason: string }; event: string | null } {
  return transaction(db, () => {
    const why = reason.trim();
    if (!why) throw new Error("a retirement needs a reason");
    const { slug } = orderById(db, orderId);
    const task = retirementTarget(db, orderId, n, reviewRoles);
    const { at, changes } = writeRetirement(db, orderId, n, task.task_id as string, by, why);

    const foreman = db.prepare("SELECT 1 FROM events WHERE order_id = ? AND kind = 'input'").get(orderId);
    const event = foreman
      ? reopenWithInput(db, orderId,
          `Task ${n} is retired: ${why}\nIt remains ${task.state}, counts as settled, and must not run again.`)
      : null;
    if (changes) queueResume(db, orderId);
    return { slug, retired: { by, at, reason: why }, event };
  });
}

export function retirementTarget(db: Db, orderId: string, n: number, reviewRoles: string[]) {
  const { state } = orderById(db, orderId);
  if (state === "merged" || state === "cancelled") throw new Error(`work order ${orderId} is ${state}`);
  // A dead merge too, because a reconcile starts it again.
  if (db.prepare("SELECT 1 FROM merges WHERE order_id = ?").get(orderId)) {
    throw new Error(`work order ${orderId} has a merge that has not ended`);
  }
  const task = db.prepare("SELECT task_id, role, state, retired_at FROM tasks WHERE order_id = ? AND n = ?")
    .get(orderId, n);
  if (!task) throw new Error(`work order ${orderId} has no task ${n}`);
  if (task.retired_at !== null) throw new Error(`task ${n} is already retired`);
  if (task.state !== "failed" && task.state !== "waiting") {
    throw new Error(`task ${n} is ${task.state}, and only a waiting or failed task is retired`);
  }
  if (reviewRoles.includes(task.role as string)) throw new Error(`task ${n} is a review, which is not retired`);
  // The first task of a landing order is its tester-fixer's.
  const first = db.prepare("SELECT role FROM tasks WHERE order_id = ? ORDER BY n LIMIT 1").get(orderId)!;
  if (isLanding(db, orderId) && task.role === first.role) {
    throw new Error(`task ${n} is a ${task.role} task of an order that lands a feature, which is not retired`);
  }
  return task;
}

export function writeRetirement(db: Db, orderId: string, n: number, taskId: string, by: string, why: string) {
  const at = now();
  // updated_at of the task stays the time of its last state change.
  db.prepare("UPDATE tasks SET retired_by = ?, retired_at = ?, retired_reason = ? WHERE task_id = ?")
    .run(by, at, why, taskId);
  db.prepare("UPDATE orders SET updated_at = ? WHERE order_id = ?").run(at, orderId);
  const { changes } = db.prepare("DELETE FROM queued_starts WHERE order_id = ? AND n = ?").run(orderId, n);
  dropResume(db, taskId);
  return { at, changes };
}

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
    db.prepare("UPDATE hold_intervals SET ended_at = ? WHERE order_id = ? AND end_known = 1 AND ended_at IS NULL")
      .run(at, orderId);
    db.prepare("INSERT INTO hold_intervals VALUES (?, ?, NULL, 1, ?, ?)").run(orderId, at, by, until ?? null);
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

/** Why a required wait of `orderId` on `dependency` keeps it waiting, and what the owner does about it. */
function requiredWait(
  db: Db,
  orderId: string,
  dependency: { order: string; state: Order["state"] },
): { why: string; next: string | null } {
  if (dependency.state !== "cancelled") {
    return { why: `it waits for ${dependency.order}, which is ${dependency.state}`, next: null };
  }
  const inFeature = featureOf(db, orderId) || isLanding(db, orderId);
  const confirm = oneOrderFeature(db, orderId) ? " --yes" : "";
  return {
    why: `it requires ${dependency.order}, which is cancelled: \`churn release\` does not lift this, and the work needs ` +
      "a replacement or replanning",
    next: inFeature
      ? "replace or replan the dependent work of the feature"
      : `replan the dependent work: run \`churn cancel ${orderId}${confirm}\` and hand in the replacement`,
  };
}

/**
 * Ends the owner's hold of a work order, drops the lead's waits, and keeps the lead from making it wait again. A block
 * and the required waits stay. `wake` says whether it can start now. An order held for the lead stays so until the
 * lead's run ends, which wakes it. `releasedHold` and `removedLeadWaits` say what was in effect before and is now
 * lifted, and `remaining` every required wait, block and lead run that still stops the order.
 */
export function releaseOrder(db: Db, orderId: string): {
  slug: string;
  wake: boolean;
  releasedHold: { until: string | null } | null;
  removedLeadWaits: { order: string; reason: string }[];
  remaining: { order: string; why: string; next: string | null }[];
} {
  return transaction(db, () => {
    const { slug, state } = orderById(db, orderId);
    if (state === "merged" || state === "cancelled") throw new Error(`work order ${orderId} is ${state}`);
    const hold = ownerHold(db, orderId);
    const releasedHold = hold ? { until: hold.until } : null;
    const removedLeadWaits = waitsFor(db, orderId).flatMap(({ order, reason }) =>
      reason === null ? [] : [{ order, reason }]
    );
    db.prepare("DELETE FROM order_dependencies WHERE order_id = ? AND reason IS NOT NULL").run(orderId);
    // The roster counts how long the foreman has been deciding from updated_at, which must not include the wait.
    const at = now();
    db.prepare("UPDATE orders SET owner_released = 1, updated_at = ? WHERE order_id = ?").run(at, orderId);
    db.prepare("UPDATE holds SET released_at = ? WHERE order_id = ? AND released_at IS NULL").run(at, orderId);
    db.prepare("UPDATE hold_intervals SET ended_at = ? WHERE order_id = ? AND end_known = 1 AND ended_at IS NULL")
      .run(at, orderId);
    queueResume(db, orderId);
    const remaining: { order: string; why: string; next: string | null }[] = waitsFor(db, orderId)
      .map((dependency) => ({ order: dependency.order, ...requiredWait(db, orderId, dependency) }));
    if (state === "blocked") {
      const row = db.prepare("SELECT order_id, state, reason, owner_action FROM orders WHERE order_id = ?").get(orderId)!;
      remaining.push({ order: orderId, why: row.reason as string, next: ownerStep(row)?.next ?? null });
    }
    if (heldForLead(db, orderId)) {
      remaining.push({ order: orderId, why: "it waits for a run of the lead", next: null });
    }
    // Only an open or blocked order gets here, and a blocked one always has its block in `remaining`.
    return { slug, wake: !remaining.length, releasedHold, removedLeadWaits, remaining };
  });
}

/**
 * What a cancel of the order cancels: the unfinished work orders, and the feature that they are, if any. Throws for an
 * order that cannot be cancelled.
 */
export function cancelTargets(db: Db, orderId: string): {
  feature: { title: string } | null;
  orders: { orderId: string; slug: string; state: Order["state"] }[];
} {
  return transaction(db, () => {
    const { state, title } = orderById(db, orderId);
    const found = db
      .prepare(
        `SELECT request_id, title, landing_order_id FROM features WHERE landing_order_id = ?1
         OR request_id = (SELECT feature_id FROM feature_slices WHERE order_id = ?1)`,
      )
      .get(orderId);
    const ids = found
      ? db
        .prepare(
          `SELECT order_id FROM orders WHERE order_id = ?2
           OR order_id IN (SELECT order_id FROM feature_slices WHERE feature_id = ?1) ORDER BY rowid`,
        )
        .all(found.request_id!, found.landing_order_id!)
        .map((row) => row.order_id as string)
      : [orderId];
    const members = ids.map((id) => {
      const { slug, state } = orderById(db, id);
      return { orderId: id, slug, state };
    });
    const orders = members.filter((member) => member.state === "open" || member.state === "blocked");

    if (state === "merged" && featureOf(db, orderId)) {
      const next = orders.find((member) => member.orderId === found!.landing_order_id) ?? orders[0];
      if (next) {
        throw new Error(
          `work order ${orderId} is merged; cancel the rest of its feature with \`churn cancel ${next.orderId}\``,
        );
      }
    }
    if (state === "merged" || state === "cancelled") throw new Error(`work order ${orderId} is ${state}`);
    // A dead merge too, because a reconcile starts it again.
    const merging = ids.find((id) => db.prepare("SELECT 1 FROM merges WHERE order_id = ?").get(id));
    if (merging) throw new Error(`work order ${merging} has a merge that has not ended`);

    const feature = found ? { title: found.title as string } : oneOrderFeature(db, orderId) ? { title } : null;
    return { feature, orders };
  });
}

/**
 * Cancels a standalone order, or with `confirmed` every unfinished order of a feature, and stops their attempts; the
 * caller ends what runs for them, and wakes `woken`. A refusal changes nothing. `waiting` holds every cause that still
 * keeps an order waiting that waited for one of them. `cancelled` is given for a feature.
 */
export function cancelOrder(
  db: Db,
  orderId: string,
  { confirmed = false } = {},
): {
  slug: string;
  stopped: string[];
  woken: { orderId: string; slug: string }[];
  waiting: { order: string; why: string; next: string | null }[];
  cancelled?: string[];
} {
  return transaction(db, () => {
    // Under the write lock, so that what is cancelled is what was checked.
    const { feature, orders } = cancelTargets(db, orderId);
    if (feature && !confirmed) {
      throw new Error(
        `work order ${orderId} is part of a feature, whose cancel must be confirmed: run \`churn cancel ${orderId} --yes\``,
      );
    }
    const { slug } = orderById(db, orderId);
    const targets = orders.map((order) => order.orderId);
    const list = JSON.stringify(targets);

    const affected = db
      .prepare(
        `SELECT order_id AS orderId, slug, state FROM orders WHERE ${isUnfinished}
         AND order_id NOT IN (SELECT value FROM json_each(?1))
         AND (order_id IN (SELECT order_id FROM order_dependencies WHERE depends_on IN (SELECT value FROM json_each(?1)))
           OR order_id IN
             (SELECT order_id FROM holds WHERE until IN (SELECT value FROM json_each(?1)) AND released_at IS NULL))
         ORDER BY rowid`,
      )
      .all(list)
      .map((row) => ({ orderId: row.orderId as string, slug: row.slug as string, state: row.state as Order["state"] }));

    const at = now();
    const stopped: string[] = [];
    for (const target of targets) {
      const running = db.prepare(`SELECT attempt_id FROM attempts WHERE order_id = ? AND ${unfinished}`).all(target);
      for (const { attempt_id } of running) markStopped(db, attempt_id as string, "cancel");
      stopped.push(...db
        .prepare(`SELECT attempt_id FROM attempts WHERE order_id = ? AND ${isPendingStop} ORDER BY rowid`)
        .all(target)
        .map((row) => row.attempt_id as string));
      db.prepare("DELETE FROM queued_starts WHERE order_id = ?").run(target);
      db.prepare("UPDATE hold_intervals SET ended_at = ? WHERE order_id = ? AND end_known = 1 AND ended_at IS NULL")
        .run(at, target);
      db.prepare("DELETE FROM holds WHERE order_id = ?").run(target);
      db.prepare("DELETE FROM order_dependencies WHERE order_id = ?").run(target);
      db.prepare("UPDATE orders SET state = 'cancelled', reason = NULL, owner_action = NULL, updated_at = ? WHERE order_id = ?")
        .run(at, target);
    }
    // After all of them have lost their own waits, so that none of them is marked.
    for (const target of targets) {
      // Marked in the same transaction, so that a reconcile finds a waiter whose wake is lost.
      db.prepare(
        `UPDATE orders SET lead_wait_cancelled = 1
         WHERE order_id IN (SELECT order_id FROM order_dependencies WHERE depends_on = ? AND reason IS NOT NULL)`,
      ).run(target);
      db.prepare("DELETE FROM order_dependencies WHERE depends_on = ? AND reason IS NOT NULL").run(target);
    }

    const woken: { orderId: string; slug: string }[] = [];
    const waiting: { order: string; why: string; next: string | null }[] = [];
    for (const order of affected) {
      const waits = waitsFor(db, order.orderId);
      const hold = ownerHold(db, order.orderId);
      const leadRun = heldForLead(db, order.orderId);
      if (!waits.length && !hold && !leadRun) {
        if (order.state !== "open") continue;
        // The roster counts how long the foreman has been deciding from this, which must not include the wait.
        db.prepare("UPDATE orders SET updated_at = ? WHERE order_id = ?").run(at, order.orderId);
        woken.push({ orderId: order.orderId, slug: order.slug });
        continue;
      }
      const wait = (why: string, next: string | null = null) => waiting.push({ order: order.orderId, why, next });
      for (const dependency of waits) {
        const { why, next } = requiredWait(db, order.orderId, dependency);
        wait(why, next);
      }
      if (hold) {
        const until = hold.until === null ? "" : ` until ${hold.until} merges`;
        const never = hold.until !== null && targets.includes(hold.until)
          ? ", which is cancelled and will never merge"
          : "";
        wait(`the owner holds it${until}${never}`, `churn release ${order.orderId}`);
      }
      if (leadRun && !waits.length && !hold) wait("it waits for a run of the lead");
    }
    return { slug, stopped, woken, waiting, ...(feature ? { cancelled: targets } : {}) };
  });
}
