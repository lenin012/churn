// The records of work orders: their state, blocks, dependencies and revisions.
import { createHash } from "node:crypto";
import type { SQLOutputValue } from "node:sqlite";
import { budgetUsed, isCharged, reviewState, shownSummary } from "./attempts.ts";
import { type Db, now, transaction } from "./connection.ts";
import { insertInput } from "./events.ts";
import { isLanding, oneOrderFeature } from "./features.ts";
import { reviewRefusal } from "./merges.ts";
import { addOutbox } from "./outbox.ts";
import { openRevision, ownerGateRefusal, revisionRefusal } from "./owner-gates.ts";
import type { Request } from "./requests.ts";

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

interface NewOrder {
  factory: string;
  repo: string;
  slug: string;
  title: string;
  goal: string;
  direct: boolean;
  definitionHash: string;
  homeCommit?: string | null;
  lane?: string | null;
  /** The order's result is a patch of its project home, pinned at `homeCommit`. Nothing of it lands. */
  homePatch?: boolean;
  /** A review reads that patch before it is offered. Only with `homePatch`. */
  reviewedPatch?: boolean;
  /** Ids of the work orders that must merge before this one starts. */
  dependsOn?: string[];
  kind?: string;
  need?: string;
  /** The paths the order is expected to change or add. */
  files?: string[];
  /** The process that is to run the lead before the order starts. */
  leadPid?: number;
  provenance?: Provenance;
}

/**
 * Inserts an open work order and its first event. A taken slug gets a number. It is unique across repositories,
 * because an order's state directory is named by the slug alone. Call inside a transaction.
 */
export function insertOrder(db: Db, order: NewOrder) {
  const taken = db.prepare("SELECT 1 FROM orders WHERE slug = ?");
  let slug = order.slug;
  for (let n = 2; taken.get(slug); n++) slug = `${order.slug}-${n}`;
  const orderId = `${order.factory}/${slug}`;
  const at = now();
  db.prepare(
    `INSERT INTO orders (order_id, factory, repo, slug, title, goal, state, branch, definition_hash, created_at, updated_at,
       kind, need, files, lead_pid, home_commit, lane)
     VALUES (?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(orderId, order.factory, order.repo, slug, order.title, order.goal, `churn/${slug}`, order.definitionHash, at, at,
    order.kind ?? null, order.need ?? null, order.files ? JSON.stringify(order.files) : null, order.leadPid ?? null,
    order.homeCommit ?? null, order.lane ?? null);
  if (order.reviewedPatch && !order.homePatch) throw new Error("only a patch of a project home is reviewed as one");
  if (order.homePatch) {
    db.prepare("INSERT INTO home_patches (order_id, base_commit, reviewed) VALUES (?, ?, ?)")
      .run(orderId, order.homeCommit!, order.reviewedPatch ? 1 : 0);
  }
  const depend = db.prepare("INSERT INTO order_dependencies (order_id, depends_on) VALUES (?, ?)");
  for (const dependency of order.dependsOn ?? []) depend.run(orderId, dependency);
  const input = { text: order.goal, direct: order.direct, provenance: order.provenance };
  return { orderId, slug, eventId: insertInput(db, orderId, input) };
}

export function createOrder(db: Db, order: NewOrder) {
  return transaction(db, () => insertOrder(db, { ...order, provenance: "owner_order" }));
}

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

/** The work order of an attempt, if the owner has ever handed it to the foreman. */
export function foremanOrder(db: Db, attemptId: string): { orderId: string; slug: string } | undefined {
  const row = db
    .prepare(
      `SELECT order_id AS orderId, slug FROM orders JOIN attempts USING (order_id) WHERE attempt_id = ?
       AND EXISTS (SELECT 1 FROM events WHERE events.order_id = orders.order_id AND kind = 'input')`,
    )
    .get(attemptId);
  return row && { orderId: row.orderId as string, slug: row.slug as string };
}

/** A merged or cancelled order stays as it is. Says whether the order was open before. */
export function blockOrder(db: Db, orderId: string, reason: string, step?: OwnerStep, cause?: BlockCause): boolean {
  return transaction(db, () => block(db, orderId, reason, step, cause));
}

/** What `blockOrder` does. Call inside a transaction. */
export function block(
  db: Db,
  orderId: string,
  reason: string,
  step: OwnerStep = { action: { kind: "reply" } },
  cause: BlockCause | null = null,
): boolean {
  const order = db.prepare("SELECT repo, state FROM orders WHERE order_id = ?").get(orderId);
  db.prepare("DELETE FROM queued_starts WHERE order_id = ?").run(orderId);
  db.prepare(
    `UPDATE orders SET state = 'blocked', reason = ?, owner_action = ?, block_cause = ?, updated_at = ?
     WHERE order_id = ? AND state NOT IN ('merged', 'cancelled')`,
  ).run(reason, JSON.stringify(step), cause, now(), orderId);
  if (order?.state === "open") {
    addOutbox(db, "order.blocked", { repo: order.repo as string, id: orderId, state: "blocked" });
  }
  return order?.state === "open";
}

/** The commit that the merged order landed, or null if it landed none. */
export function mergedCommit(db: Db, orderId: string): string | null {
  return db.prepare("SELECT merged_commit FROM orders WHERE order_id = ?").get(orderId)!.merged_commit as string | null;
}

export interface ReferencedOrderLanding {
  orderId: string;
  state: Order["state"] | null;
  commit: string | null;
}

/** Recorded lead waits and references in the current plan and the owner's subsequent inputs. */
export function referencedOrderLandings(db: Db, order: Order, factory: string, plan?: string): ReferencedOrderLanding[] {
  const ids = new Set<string>();
  for (const row of db.prepare("SELECT depends_on FROM order_dependencies WHERE order_id = ? AND reason IS NOT NULL ORDER BY rowid").all(order.orderId)) {
    ids.add(row.depends_on as string);
  }
  const exists = db.prepare("SELECT 1 FROM orders WHERE order_id = ?");
  const scan = (text: string) => {
    for (const match of text.matchAll(/(?<![a-zA-Z0-9_\-/.\\])[a-z][a-z0-9]{0,7}\/[a-z0-9][a-z0-9_-]*(?![a-zA-Z0-9_\-/\\]|\.+[a-zA-Z0-9_\-/\\])/g)) {
      const id = match[0];
      if (id.startsWith(`${factory}/`) || exists.get(id)) ids.add(id);
    }
  };
  if (plan) scan(plan);
  const inputs = db.prepare(`SELECT payload FROM events WHERE order_id = ? AND ${isOwnerInput}
    AND event_id IS NOT (SELECT event_id FROM events WHERE order_id = ? AND kind = 'input'
      AND json_type(payload, '$.direct') IS NOT NULL ORDER BY rowid LIMIT 1)
    ORDER BY rowid`).all(order.orderId, order.orderId);
  for (const row of inputs) {
    const input = JSON.parse(row.payload as string) as { text?: string; directions?: string };
    if (typeof input.text === "string") scan(input.text);
    if (typeof input.directions === "string") scan(input.directions);
  }
  ids.delete(order.orderId);
  const lookup = db.prepare("SELECT state, merged_commit FROM orders WHERE order_id = ? AND repo = ?");
  return [...ids].map((orderId) => {
    const row = lookup.get(orderId, order.repo);
    return { orderId, state: (row?.state as Order["state"] | undefined) ?? null, commit: (row?.merged_commit as string | null | undefined) ?? null };
  });
}

/** What the foreman is told about a work order. */
export function orderHistory(db: Db, orderId: string, { gate = false } = {}) {
  return transaction(db, () => {
    const first = db
      .prepare("SELECT event_id, payload, created_at FROM events WHERE order_id = ? AND kind = 'input' ORDER BY rowid LIMIT 1")
      .get(orderId);
    const input = first
      ? (JSON.parse(first.payload as string) as { direct?: boolean; provenance?: Provenance })
      : undefined;
    // A handed-in request is never updated again, so this is when it was handed in.
    const request = db
      .prepare(
        `SELECT origin, updated_at AS at, requests.lane FROM request_orders JOIN requests USING (request_id)
         WHERE order_id = ?`,
      )
      .get(orderId);
    const attempts = db
      .prepare(
        `SELECT attempt_id, task_id, result, outcome, summary, findings, head_commit, ${isCharged} AS charged
         FROM attempts WHERE order_id = ? ORDER BY rowid`,
      )
      .all(orderId);
    const commit = attempts.findLast((attempt) => attempt.head_commit)?.head_commit as string | undefined;
    return {
      order: orderById(db, orderId),
      firstInput: first?.event_id as string | undefined,
      direct: Boolean(input?.direct),
      provenance: input?.provenance,
      createdAt: first?.created_at as string | undefined,
      request: request && ({ ...request } as { origin: Request["origin"]; at: string; lane: string | null }),
      tasks: db
        .prepare(
          `SELECT task_id, n, role, stage, state, brief, retired_by, retired_at, retired_reason FROM tasks
           WHERE order_id = ? ORDER BY n`,
        )
        .all(orderId)
        .map((task) => ({
          n: task.n as number,
          role: task.role as string,
          stage: task.stage as string | null,
          state: task.state as string,
          retired: task.retired_at === null
            ? null
            : { by: task.retired_by as string, at: task.retired_at as string, reason: task.retired_reason as string },
          brief: task.brief as string,
          used: budgetUsed(db, orderId, task.task_id as string),
          attempts: attempts
            .filter((a) => a.task_id === task.task_id)
            .map((a) => ({
              attemptId: a.attempt_id as string,
              result: a.result as string,
              outcome: a.outcome as string | null,
              summary: shownSummary(a),
            })),
        })),
      newestAttempt: attempts.at(-1)?.attempt_id as string | undefined,
      ...reviewState(db, orderId),
      revision: openRevision(db, orderId),
      approvalCounts: !openRevision(db, orderId) && !reviewRefusal(db, orderId),
      ungated: ownerGateRefusal(db, orderId, gate) ?? revisionRefusal(db, orderId, true),
      landing: isLanding(db, orderId),
      verifier: oneOrderFeature(db, orderId)?.verifier,
      commit,
      proofs: db
        .prepare("SELECT name, passed FROM proofs WHERE order_id = ? AND commit_sha = ? ORDER BY rowid")
        .all(orderId, commit ?? "")
        .map((proof) => ({ name: proof.name as string, passed: Boolean(proof.passed) })),
    };
  });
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
