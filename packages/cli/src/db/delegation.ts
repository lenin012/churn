// Grants, their reservations, operations and confirmations, and the work delegated under them.
import type { SQLOutputValue } from "node:sqlite";
import type { Reservation } from "../delegated-spend.ts";
import type { Confirmation, Grant, Scope } from "../delegation.ts";
import { type Db, now, transaction } from "./connection.ts";
import { type Order, orderRevision } from "./orders.ts";
import { requestRevision, requestRows } from "./requests.ts";

export function reservationById(db: Db, launchId: string): Reservation | undefined {
  const row = db.prepare("SELECT * FROM reservations WHERE launch_id = ?").get(launchId);
  return row && {
    launchId,
    repo: row.repo as string,
    grantId: row.grant_id as string,
    subjectId: row.subject_id as string,
    kind: row.kind as Reservation["kind"],
    worst: row.worst as number,
    spent: row.spent as number | null,
    state: row.state as Reservation["state"],
  };
}

export function insertReservation(db: Db, reservation: Reservation): void {
  const { launchId, repo, grantId, subjectId, kind, worst, spent, state } = reservation;
  db.prepare(
    `INSERT INTO reservations (launch_id, repo, grant_id, subject_id, kind, worst, spent, state, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(launchId, repo, grantId, subjectId, kind, worst, spent, state, now());
}

/** Only a held reservation is settled, so a cost is recorded once. */
export function settleReservation(db: Db, launchId: string, spent: number): void {
  db.prepare("UPDATE reservations SET state = 'settled', spent = ?, settled_at = ? WHERE launch_id = ? AND state = 'held'")
    .run(spent, now(), launchId);
}

/** What the settled launches of a grant cost, and what is held for the others. */
export function reservedBy(db: Db, grantId: string): { spent: number; held: number } {
  const row = db
    .prepare(
      `SELECT coalesce(sum(spent) FILTER (WHERE state = 'settled'), 0) AS spent,
         coalesce(sum(worst) FILTER (WHERE state = 'held'), 0) AS held
       FROM reservations WHERE grant_id = ?`,
    )
    .get(grantId)!;
  return { spent: row.spent as number, held: row.held as number };
}

const grantOf = (row: Record<string, SQLOutputValue>): Grant => ({
  grantId: row.grant_id as string,
  repo: row.repo as string,
  level: row.level as Grant["level"],
  session: row.session as string | null,
  requestId: row.request_id as string | null,
  side: row.side as Grant["side"],
  account: row.account as string,
  route: row.route as string,
  outcome: row.outcome as string | null,
  criteria: JSON.parse(row.criteria as string),
  scope: JSON.parse(row.scope as string),
  actions: JSON.parse(row.actions as string),
  choices: JSON.parse(row.choices as string),
  limits: JSON.parse(row.limits as string),
  state: row.state as Grant["state"],
  version: row.version as number,
  expiresAt: row.expires_at as string,
  createdAt: row.created_at as string,
  updatedAt: row.updated_at as string,
});

export function insertGrant(db: Db, grant: Grant): void {
  db.prepare(
    `INSERT INTO grants (grant_id, repo, level, session, request_id, side, account, route, outcome, criteria, scope, actions,
       choices, limits, state, version, expires_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    grant.grantId, grant.repo, grant.level, grant.session, grant.requestId, grant.side, grant.account, grant.route,
    grant.outcome, JSON.stringify(grant.criteria), JSON.stringify(grant.scope), JSON.stringify(grant.actions),
    JSON.stringify(grant.choices), JSON.stringify(grant.limits), grant.state, grant.version, grant.expiresAt,
    grant.createdAt, grant.updatedAt);
}

export function grantById(db: Db, grantId: string): Grant | undefined {
  const row = db.prepare("SELECT * FROM grants WHERE grant_id = ?").get(grantId);
  return row && grantOf(row);
}

/** The newest bound of each level that is not revoked: the project's, and the session's when one is named. */
export function boundGrants(db: Db, repo: string, session: string | undefined): Grant[] {
  const newest = (level: string, of: string | null) => db
    .prepare(
      `SELECT * FROM grants WHERE repo = ? AND level = ? AND session IS ? AND state != 'revoked' AND route NOT LIKE 'driver:%'
       ORDER BY rowid DESC LIMIT 1`,
    )
    .get(repo, level, of);
  const rows = [newest("project", null), ...(session === undefined ? [] : [newest("session", session)])];
  return rows.filter((row) => row !== undefined).map(grantOf);
}

/** Writes what of a grant can change. */
export function updateGrant(db: Db, grant: Grant): void {
  db.prepare("UPDATE grants SET state = ?, version = ?, limits = ?, expires_at = ?, updated_at = ? WHERE grant_id = ?")
    .run(grant.state, grant.version, JSON.stringify(grant.limits), grant.expiresAt, grant.updatedAt, grant.grantId);
}

/** A row of the audit of operations: ids, codes and hashes, and what the effect returned. */
export interface StoredOperation {
  id: string;
  repo: string;
  grantId: string | null;
  confirmationId: string | null;
  actor: string;
  model: string | null;
  action: string;
  target: string;
  revision: string | null;
  inputHash: string;
  outcome: "committed" | "refused";
  result: unknown;
}

export function operationById(db: Db, repo: string, id: string): StoredOperation | undefined {
  const row = db.prepare("SELECT * FROM operations WHERE repo = ? AND operation_id = ?").get(repo, id);
  return row && {
    id,
    repo,
    grantId: row.grant_id as string | null,
    confirmationId: row.confirmation_id as string | null,
    actor: row.actor as string,
    model: row.model as string | null,
    action: row.action as string,
    target: row.target as string,
    revision: row.revision as string | null,
    inputHash: row.input_hash as string,
    outcome: row.outcome as StoredOperation["outcome"],
    result: JSON.parse(row.result as string),
  };
}

/** What a committed operation still has to start or end (ADR 0145). */
export type FollowUp =
  | { kind: "curate" }
  | { kind: "wake"; orders: { orderId: string; slug: string; event: string }[] }
  /** `holder` is the process that handed the orders in, which holds them until a run of the lead does. */
  | { kind: "lead"; orders: string[]; holder: number }
  | { kind: "release"; slug: string }
  | { kind: "stop"; attempts: string[] };

export function insertOperation(db: Db, operation: StoredOperation, followUp?: FollowUp): void {
  const { id, repo, grantId, confirmationId, actor, model, action, target, revision, inputHash, outcome, result } = operation;
  db.prepare(
    `INSERT INTO operations (operation_id, repo, grant_id, confirmation_id, actor, model, action, target, revision,
       input_hash, outcome, result, at, follow_up)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id, repo, grantId, confirmationId, actor, model, action, target, revision, inputHash, outcome,
    JSON.stringify(result ?? null), now(), followUp ? JSON.stringify(followUp) : null);
}

export function pendingFollowUp(db: Db, repo: string, id: string): FollowUp | undefined {
  const row = db.prepare("SELECT follow_up FROM operations WHERE repo = ? AND operation_id = ?").get(repo, id);
  return row?.follow_up ? JSON.parse(row.follow_up as string) : undefined;
}

export function settleFollowUp(db: Db, repo: string, id: string): void {
  db.prepare("UPDATE operations SET follow_up = NULL WHERE repo = ? AND operation_id = ?").run(repo, id);
}

export function insertConfirmation(db: Db, confirmation: Confirmation): void {
  const { confirmationId, repo, action, target, revision, inputHash, side, account, route, expiresAt } = confirmation;
  db.prepare(
    `INSERT INTO confirmations (confirmation_id, repo, action, target, revision, input_hash, side, account, route, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(confirmationId, repo, action, target, revision ?? "", inputHash, side, account, route, expiresAt);
}

export function confirmationById(db: Db, confirmationId: string): (Confirmation & { used: boolean }) | undefined {
  const row = db.prepare("SELECT * FROM confirmations WHERE confirmation_id = ?").get(confirmationId);
  return row && {
    confirmationId,
    repo: row.repo as string,
    action: row.action as string,
    target: row.target as string,
    // The column takes no NULL, and no revision is empty.
    revision: (row.revision as string) || null,
    inputHash: row.input_hash as string,
    side: row.side as Confirmation["side"],
    account: row.account as string,
    route: row.route as string,
    expiresAt: row.expires_at as string,
    used: row.used_at !== null,
  };
}

export function useConfirmation(db: Db, confirmationId: string, at: Date): void {
  db.prepare("UPDATE confirmations SET used_at = ? WHERE confirmation_id = ?").run(at.toISOString(), confirmationId);
}

/** The work order or request that an operation names, or nothing for one that does not exist yet. */
export function targetOf(db: Db, id: string): { repo: string; revision?: string; requestId?: string } | undefined {
  const order = db.prepare("SELECT repo FROM orders WHERE order_id = ?").get(id);
  if (order) {
    const made = db.prepare("SELECT request_id FROM request_orders WHERE order_id = ?").get(id);
    return { repo: order.repo as string, revision: orderRevision(db, id), requestId: made?.request_id as string | undefined };
  }
  const request = requestRows(db).find((row) => row.requestId === id);
  return request && { repo: request.repo, revision: requestRevision(request), requestId: id };
}

/** A request or work order that was delegated under a grant. */
export interface DelegatedWork {
  subjectId: string;
  repo: string;
  kind: "request" | "order";
  grantId: string;
  scope: Scope;
}

export function workOf(db: Db, subjectId: string): DelegatedWork | undefined {
  const row = db.prepare("SELECT * FROM delegated_work WHERE subject_id = ? AND released_at IS NULL").get(subjectId);
  return row && {
    subjectId,
    repo: row.repo as string,
    kind: row.kind as DelegatedWork["kind"],
    grantId: row.grant_id as string,
    scope: JSON.parse(row.scope as string),
  };
}

/** A subject has one unreleased link, so one under another grant is refused. */
export function linkWork(db: Db, { subjectId, repo, kind, grantId, scope }: DelegatedWork): void {
  transaction(db, () => {
    const linked = workOf(db, subjectId);
    if (linked && linked.grantId !== grantId) throw new Error(`${subjectId} is already delegated under another grant`);
    db.prepare(
      `INSERT INTO delegated_work (subject_id, repo, kind, grant_id, scope) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (subject_id, grant_id) DO UPDATE SET scope = excluded.scope, released_at = NULL`,
    ).run(subjectId, repo, kind, grantId, JSON.stringify(scope));
  });
}

/** The delegated work of a repository that the owner has not taken back. */
export function delegatedSubjects(db: Db, repo: string): DelegatedWork[] {
  return db
    .prepare("SELECT subject_id FROM delegated_work WHERE repo = ? AND released_at IS NULL ORDER BY rowid")
    .all(repo)
    .map(({ subject_id }) => workOf(db, subject_id as string)!);
}

/**
 * How often the work of a subject has been retried under a grant. Each answer and correction of supervision starts the
 * curator again too, so it counts as one.
 */
export function countRetries(db: Db, subjectId: string, grantId: string): number {
  return db
    .prepare(
      `SELECT count(*) AS n FROM operations WHERE target = ? AND grant_id = ? AND outcome = 'committed'
       AND (action = 'retry' AND json_extract(result, '$.counted')
         OR actor = 'supervision' AND action IN ('answer', 'revise'))`,
    )
    .get(subjectId, grantId)!.n as number;
}

/** The repositories with work that is delegated and not taken back. */
export function delegatedRepos(db: Db): string[] {
  return db.prepare("SELECT DISTINCT repo FROM delegated_work WHERE released_at IS NULL").all().map(({ repo }) => repo as string);
}

export function grantRows(db: Db): Grant[] {
  return db.prepare("SELECT * FROM grants ORDER BY rowid").all().map(grantOf);
}

/** All work ever delegated under a grant, also what the owner has taken back, with what supervision last stored. */
export function grantWork(db: Db, grantId: string) {
  return db
    .prepare(
      `SELECT work.subject_id AS subject, work.kind, work.released_at AS releasedAt, supervised.state, supervised.since,
         supervised.due, coalesce(orders.state, requests.state) AS status
       FROM delegated_work work
       LEFT JOIN supervised ON supervised.subject_id = work.subject_id AND supervised.grant_id = work.grant_id
       LEFT JOIN orders ON work.kind = 'order' AND orders.order_id = work.subject_id
       LEFT JOIN requests ON work.kind = 'request' AND requests.request_id = work.subject_id
       WHERE work.grant_id = ? ORDER BY work.rowid`,
    )
    .all(grantId)
    .map((row) => ({ ...row }) as unknown as {
      subject: string; kind: DelegatedWork["kind"]; releasedAt: string | null; state: string | null;
      since: string | null; due: string | null; status: string | null;
    });
}

export function grantOperations(db: Db, grantId: string) {
  return db
    .prepare(
      `SELECT operation_id AS id, actor, model, action, target, revision, outcome, result, at FROM operations
       WHERE grant_id = ? ORDER BY rowid`,
    )
    .all(grantId)
    .map((row) => ({ ...row, result: JSON.parse(row.result as string) }) as unknown as {
      id: string; actor: string; model: string | null; action: string; target: string; revision: string | null;
      outcome: "committed" | "refused"; result: any; at: string;
    });
}

/** What a landed work order landed, under which commit of a project home, and from which request. */
export function landedFacts(db: Db, orderId: string) {
  const row = db
    .prepare(
      `SELECT orders.state, merged_commit AS "commit", landed_home_commit AS home, lane,
         request_orders.request_id AS requestId
       FROM orders LEFT JOIN request_orders USING (order_id) WHERE orders.order_id = ?`,
    )
    .get(orderId);
  return row && ({ ...row } as unknown as {
    state: Order["state"]; commit: string | null; home: string | null; lane: string | null; requestId: string | null;
  });
}

/** The landed commits of delegated work orders. */
export function delegatedLandings(db: Db): { repo: string; commit: string; home: string | null }[] {
  return db
    .prepare(
      `SELECT DISTINCT work.repo, merged_commit AS "commit", landed_home_commit AS home FROM delegated_work work
       JOIN orders ON orders.order_id = work.subject_id WHERE orders.state = 'merged' AND merged_commit IS NOT NULL`,
    )
    .all()
    .map((row) => ({ ...row }) as { repo: string; commit: string; home: string | null });
}

/** The work goes on as the owner's own. */
export function releaseWork(db: Db, subjectId: string): void {
  db.prepare("UPDATE delegated_work SET released_at = ? WHERE subject_id = ? AND released_at IS NULL").run(now(), subjectId);
}

/** How much of a grant's work is neither released nor finished, not counting `except`. */
export function unfinishedWork(db: Db, grantId: string, except: string): number {
  const row = db
    .prepare(
      `SELECT count(*) AS n FROM delegated_work work
       LEFT JOIN orders ON work.kind = 'order' AND orders.order_id = work.subject_id
       LEFT JOIN requests ON work.kind = 'request' AND requests.request_id = work.subject_id
       WHERE work.grant_id = ? AND work.released_at IS NULL AND work.subject_id != ?
         AND coalesce(orders.state, '') NOT IN ('merged', 'cancelled') AND coalesce(requests.state, '') NOT IN ('handed_in', 'discarded')`,
    )
    .get(grantId, except);
  return row!.n as number;
}
