// The records of work orders: their state, blocks, dependencies and revisions.
import { createHash } from "node:crypto";
import type { SQLOutputValue } from "node:sqlite";
import type { Db } from "./connection.ts";

export function orderOfAttempt(db: Db, attemptId: string): Order {
  const row = db.prepare("SELECT order_id FROM attempts WHERE attempt_id = ?").get(attemptId)!;
  return orderById(db, row.order_id as string);
}

/** What the owner can do about a blocked or held order. No block gives `release`: the roster does, for a hold. */
export type OwnerAction = { kind: "merge"; protectedPaths: string[] } | { kind: "reply" | "release" | "fix" };

/** `next` is the instruction that the roster shows after the reason. */
export interface OwnerStep {
  action: OwnerAction;
  next?: string;
}

/** Why the factory blocked an order, where it is one of these. No text decides it. */
export type BlockCause = "foreman_run" | "not_started" | "grant";

/** An input event that the owner wrote. One that the factory added under a grant is not their word (ADR 0079). */
export const isOwnerInput = "kind = 'input' AND json_extract(payload, '$.delegated') IS NULL";

/** The step of a block that waits for the owner's answer or direction. */
export function replyStep(orderId: string): OwnerStep {
  return {
    action: { kind: "reply" },
    next: `Put your answer or direction in a file, then run \`churn say ${orderId} --text-file <file>\``,
  };
}

/** The step of a block for a fault that the owner must repair. `what` names what to repair. */
export function repairStep(orderId: string, what: string): OwnerStep {
  return {
    action: { kind: "fix" },
    next: `Repair ${what}. To resume, say what you did in a file, then run \`churn say ${orderId} --text-file <file>\``,
  };
}

/** A diagnostic may end its own sentence, and a multiline one keeps the step apart. */
export function withStep(reason: string, next: string): string {
  const text = reason.trimEnd();
  if (text.includes("\n")) return `${text}\n\n${next}`;
  return `${text}${/[.!?]$/.test(text) ? "" : "."} ${next}`;
}

/** The reasons that the earlier code, which stored no step, gave when only the owner could merge. */
const OWNER_ONLY =
  /^merge: (?:changes protected paths (.+)|no check proved it: its tasks name none and the factory declares none); only the owner merges it$/;

/** The step of a row of `orders`: none unless it is blocked, and the reason is read only when no step is stored. */
export function ownerStep(row: Record<string, SQLOutputValue>): OwnerStep | undefined {
  if (row.state !== "blocked") return undefined;
  if (row.owner_action) return JSON.parse(row.owner_action as string);
  const legacy = OWNER_ONLY.exec((row.reason as string | null) ?? "");
  if (!legacy) return { action: { kind: "reply" } };
  return {
    action: { kind: "merge", protectedPaths: legacy[1]?.split(", ") ?? [] },
    next: `\`churn merge ${row.order_id}\``,
  };
}

export interface Order {
  orderId: string;
  repo: string;
  slug: string;
  title: string;
  goal: string;
  branch: string;
  state: "open" | "blocked" | "merged" | "cancelled";
  reason: string | null;
  /** The commit of the project home that its work reads the factory at; null without a home. */
  homeCommit: string | null;
  /** Null for the implicit route. */
  lane: string | null;
}

export function orderById(db: Db, orderId: string): Order {
  const row = db
    .prepare(
      `SELECT order_id AS orderId, repo, slug, title, goal, branch, state, reason, home_commit AS homeCommit, lane
       FROM orders WHERE order_id = ?`,
    )
    .get(orderId);
  if (!row) throw new Error(`no work order ${orderId}`);
  return { ...row } as unknown as Order;
}

/** The pin and lane of the repository's work order of this slug; undefined if there is none. */
export function orderPin(db: Db, repo: string, slug: string): { homeCommit: string | null; lane: string | null } | undefined {
  // `*`, because a database that is read as it is may not have the columns yet, and then holds no pin and no lane.
  const row = db.prepare("SELECT * FROM orders WHERE repo = ? AND slug = ?").get(repo, slug);
  return row && { homeCommit: (row.home_commit ?? null) as string | null, lane: (row.lane ?? null) as string | null };
}

export function hasOrder(db: Db, orderId: string): boolean {
  return db.prepare("SELECT 1 FROM orders WHERE order_id = ?").get(orderId) !== undefined;
}

/** Whether any work order or request is of this repository. */
export function hasRecords(db: Db, repo: string): boolean {
  const sql = "SELECT 1 FROM orders WHERE repo = ? UNION ALL SELECT 1 FROM requests WHERE repo = ?";
  return db.prepare(sql).get(repo, repo) !== undefined;
}

/** How an order came to be, kept in its first input. A missing value means unknown, and is never inferred. */
export type Provenance = "owner_hand_in" | "automatic_hand_in" | "grant_hand_in" | "owner_order";

/** The files that a work order's draft named. */
export function orderFiles(db: Db, orderId: string): string[] {
  const row = db.prepare("SELECT files FROM orders WHERE order_id = ?").get(orderId);
  return JSON.parse((row?.files as string | null) ?? "[]");
}

/** The open and blocked orders of a repository's lane. */
export function ordersInLane(db: Db, repo: string, lane: string): { order: string; title: string; state: string }[] {
  return db
    .prepare(
      `SELECT order_id AS "order", title, state FROM orders
       WHERE repo = ? AND lane = ? AND state IN ('open', 'blocked') ORDER BY rowid`,
    )
    .all(repo, lane)
    .map((row) => ({ ...row }) as { order: string; title: string; state: string });
}

/** The work orders that this one still waits for: those it depends on that have not merged. */
export function waitsFor(
  db: Db,
  orderId: string,
): { order: string; slug: string; title: string; state: Order["state"]; reason: string | null }[] {
  return db
    .prepare(
      `SELECT orders.order_id AS "order", slug, title, state, order_dependencies.reason FROM order_dependencies
       JOIN orders ON orders.order_id = order_dependencies.depends_on
       WHERE order_dependencies.order_id = ? AND state != 'merged' ORDER BY order_dependencies.rowid`,
    )
    .all(orderId)
    .map((row) => ({ ...row }) as { order: string; slug: string; title: string; state: Order["state"]; reason: string | null });
}

/** Whether the order in the row of `orders` has a dependency that has not merged. */
export const isWaiting = `EXISTS (SELECT 1 FROM order_dependencies JOIN orders dependency ON dependency.order_id = depends_on
  WHERE order_dependencies.order_id = orders.order_id AND dependency.state != 'merged')`;
export const isUnfinished = `state IN ('open', 'blocked')`;

/** Whether the order in the row of `orders` has started. */
export const hasStarted = `EXISTS (SELECT 1 FROM attempts WHERE attempts.order_id = orders.order_id AND result != 'not_started')`;

/** The commit that the merged order landed, or null if it landed none. */
export function mergedCommit(db: Db, orderId: string): string | null {
  return db.prepare("SELECT merged_commit FROM orders WHERE order_id = ?").get(orderId)!.merged_commit as string | null;
}

export function orderRevision(db: Db, orderId: string): string | undefined {
  const row = db.prepare("SELECT state, reason, updated_at FROM orders WHERE order_id = ?").get(orderId);
  if (!row) return;
  const event = db.prepare("SELECT event_id FROM events WHERE order_id = ? ORDER BY rowid DESC LIMIT 1").get(orderId);
  const seen = JSON.stringify([orderId, row.state, row.reason, row.updated_at, event?.event_id ?? null]);
  return createHash("sha256").update(seen).digest("hex");
}

/** The repository's open and blocked orders, each with its pin of a project home. */
export function unfinishedOrders(db: Db, repo: string): { orderId: string; pin: string | null }[] {
  return db
    .prepare("SELECT order_id, home_commit FROM orders WHERE repo = ? AND state IN ('open', 'blocked') ORDER BY rowid")
    .all(repo)
    .map((row) => ({ orderId: row.order_id as string, pin: row.home_commit as string | null }));
}
