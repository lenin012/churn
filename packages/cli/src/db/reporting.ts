// What the roster, its trace and an update read of the work orders.
import type { SQLOutputValue } from "node:sqlite";
import { isPendingStop, shownSummary, unfinished } from "./attempts.ts";
import { type Db, transaction } from "./connection.ts";
import { wasDecided } from "./events.ts";
import { landingOf } from "./features.ts";
import { homePatchOf } from "./home-patches.ts";
import { alive } from "./locks.ts";
import { foremanRun, mergeLives, mergeRefusal, mergeUnderWay } from "./merges.ts";
import { isOwnerInput, type OwnerStep, ownerStep, waitsFor, withStep } from "./orders.ts";
import { ownerHold } from "./owner-stops.ts";
import { fileProof } from "./proofs.ts";
import { queuedTasks, startable } from "./queue.ts";
import { groupState, occupies, projectedLine, type Ticket } from "./test-line.ts";

/** Everything the roster shows, newest work order first. */
export function rosterRows(db: Db) {
  const orders = db.prepare(
    `SELECT order_id, repo, slug, title, state, reason, owner_action, branch, merged_commit, created_at, updated_at,
       home_commit, lane
     FROM orders
     ORDER BY created_at DESC, rowid DESC`,
  );
  const tasks = db.prepare("SELECT task_id, n, role, brief, state, checks FROM tasks WHERE order_id = ? ORDER BY n");
  const attempts = db.prepare(
    `SELECT attempt_id, terminal, result, stopped_by, outcome, summary, findings, changed_lines, minutes, started_at,
       ended_at, head_commit
     FROM attempts WHERE task_id = ? ORDER BY rowid`,
  );
  const proofs = db.prepare(
    "SELECT name, passed, timed_out, commit_sha, ran_at, log_path FROM proofs WHERE order_id = ? AND commit_sha = ?",
  );
  const queued = db.prepare("SELECT 1 FROM queued_starts WHERE order_id = ?");
  const startableRole = db.prepare(`SELECT role FROM ${queuedTasks} WHERE order_id = ? AND ${startable}`);
  const failed = db.prepare(
    `SELECT json_extract(payload, '$.cause') AS cause, created_at AS at FROM events
     WHERE order_id = ? AND kind = 'merge_failed' ORDER BY rowid DESC LIMIT 1`,
  );
  // A merge holds wake.lock until it ends, so a reply settled after it landed was never put to the model.
  const lateReplies = db.prepare(
    `SELECT event_id FROM events WHERE order_id = ? AND ${isOwnerInput} AND (settled_at IS NULL OR settled_at > ?)`,
  );
  const lines = new Map<string, Ticket[]>();
  /** The order's lowest place in its repository's line, from 1. A ticket that a sweep would remove holds none. */
  const linePlace = (repo: string, orderId: string) => {
    let line = lines.get(repo);
    if (!line) lines.set(repo, (line = projectedLine(db, repo)));
    const at = line.findIndex((ticket) => ticket.orderId === orderId);
    return at < 0 ? null : at + 1;
  };
  // One transaction, so that the parts agree with each other.
  return transaction(db, () =>
    orders.all().map((order) => {
      const hold = ownerHold(db, order.order_id as string) ?? null;
      // Only here: what the stored step says still decides what a reply may do.
      const step: OwnerStep | undefined = hold
        ? { action: { kind: "release" }, next: order.reason === null ? undefined : `\`churn release ${order.order_id}\`` }
        : ownerStep(order);
      return {
        ...order,
        home_patch: homePatchOf(db, order.order_id as string) ?? null,
        hold,
        reason: step?.next ? withStep(order.reason as string, step.next) : order.reason,
        // The two parts of `reason`, apart, for `driver-floor --details`.
        recordedReason: order.reason,
        next: step?.next ?? null,
        ownerAction: step?.action ?? null,
        linePlace: linePlace(order.repo as string, order.order_id as string),
        mergeable: !mergeRefusal(db, order.order_id as string, "owner"),
        queued: Boolean(queued.get(order.order_id!)),
        queuedRole: (startableRole.get(order.order_id!)?.role as string | undefined) ?? null,
        waitsFor: waitsFor(db, order.order_id as string),
        merge: mergeUnderWay(db, order.order_id as string) ?? null,
        mergeFailure: (order.state === "open" && failed.get(order.order_id!)) || null,
        unreadReply:
          order.state === "merged" &&
          lateReplies.all(order.order_id!, order.updated_at!).some((reply) => !wasDecided(db, reply.event_id as string)),
        foreman: foremanRun(db, order.order_id as string) ?? null,
        feature: landingOf(db, order.order_id as string) ?? null,
        tasks: tasks.all(order.order_id!).map((task) => {
          const own: Record<string, SQLOutputValue>[] = attempts.all(task.task_id!).map(({ findings, ...attempt }) => (
            { ...attempt, summary: shownSummary({ summary: attempt.summary, findings }) }
          ));
          const head = own.findLast((attempt) => attempt.head_commit)?.head_commit;
          const names: string[] = JSON.parse(task.checks as string);
          const current = head ? proofs.all(order.order_id!, head) : [];
          return {
            ...task,
            attempts: own,
            proofs: names.flatMap((name) =>
              current.filter((proof) =>
                proof.name === name || (String(proof.name).startsWith(fileProof(name, "")) && !names.includes(String(proof.name))),
              ),
            ),
          };
        }),
      };
    }),
  );
}

/** What `driver-floor --details` traces of each work order beyond its roster row. Only reads. */
export function traceRows(db: Db) {
  const orders = db.prepare("SELECT order_id AS orderId, need FROM orders");
  const handedIn = db.prepare("SELECT request_id FROM request_orders WHERE order_id = ?");
  const feature = db.prepare("SELECT request_id FROM one_order_features WHERE order_id = ?");
  const hold = db.prepare(
    "SELECT held_by AS heldBy, at, until, released_at AS releasedAt FROM holds WHERE order_id = ?",
  );
  const waits = db.prepare(
    `SELECT depends_on AS "order", order_dependencies.reason, orders.state FROM order_dependencies
     LEFT JOIN orders ON orders.order_id = depends_on WHERE order_dependencies.order_id = ?`,
  );
  const failed = db.prepare(
    `SELECT json_extract(payload, '$.cause') AS cause, created_at AS at FROM events
     WHERE order_id = ? AND kind = 'merge_failed' ORDER BY rowid DESC`,
  );
  return orders.all().map(({ orderId, need }) => ({
    orderId: orderId as string,
    need: need as string | null,
    // Both links, so that records that disagree are both seen.
    requests: [...new Set([handedIn.get(orderId!), feature.get(orderId!)].flatMap((row) => (row ? [row.request_id as string] : [])))],
    hold: hold.get(orderId!) ?? null,
    waits: waits.all(orderId!),
    failedMerges: failed.all(orderId!),
  }));
}

/** Work that a row says may be going on. `factory` is null where the row names none. */
export interface Active {
  operation: string;
  id: string;
  factory: string | null;
  /** Its process is gone. */
  dead?: true;
}

/**
 * Of any schema version: a table or column that an older one lacks holds no work. Only reads. A full run is left out,
 * because an update must not wait for it.
 */
export function activeRows(db: Db): Active[] {
  const tables = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all().map((row) => row.name));
  // `*`, because an older schema may lack some of the columns.
  const all = (table: string, sql: string) => (tables.has(table) ? db.prepare(sql).all() : []);
  const active = (operation: string, id: SQLOutputValue, factory: SQLOutputValue, dead = false): Active => ({
    operation, id: String(id), factory: factory as string | null, ...(dead && { dead: true as const }),
  });
  const ticketOf = (row: Record<string, SQLOutputValue>) => ({
    group: (row.group_pid ?? null) as number | null,
    groupStarted: (row.group_started ?? null) as string | null,
  });

  const attempts = all("attempts",
    `SELECT attempts.*, factory FROM attempts JOIN orders USING (order_id) WHERE attempt_id IN (
       SELECT attempt_id FROM attempts WHERE (${unfinished}) OR (${isPendingStop})
       UNION SELECT (SELECT attempt_id FROM attempts WHERE task_id = tasks.task_id ORDER BY rowid DESC LIMIT 1)
       FROM tasks WHERE state = 'running')`,
  ).map((row) => active("attempt", row.attempt_id!, row.factory!,
    !alive(row.starter_pid as number) && groupState(ticketOf(row)) === "ended"));
  const merges = all("merges", "SELECT merges.*, factory FROM merges JOIN orders USING (order_id)").map((row) =>
    active(row.doing === "waiting" ? "waiting merge" : "merge", row.order_id!, row.factory!,
      !mergeLives(row.pid as number, (row.started ?? null) as string | null)));
  const tickets = all("test_line", "SELECT test_line.*, factory FROM test_line JOIN orders USING (order_id)")
    .filter((row) =>
      occupies({ pid: row.pid as number, started: row.started as string | null, ...ticketOf(row) } as Ticket))
    .map((row) => active("test line", row.order_id!, row.factory!));
  const requests = all("requests", "SELECT * FROM requests WHERE state = 'running'")
    .filter((row) => alive(row.runner_pid as number))
    .map((row) => active("curator", row.request_id!, null));
  const leads = all("orders", "SELECT * FROM orders")
    .filter((row) => row.lead_pid != null && alive(row.lead_pid as number))
    .map((row) => active("lead", row.order_id!, row.factory!));
  return [...attempts, ...merges, ...tickets, ...requests, ...leads];
}
