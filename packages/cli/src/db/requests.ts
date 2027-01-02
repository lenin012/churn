// The requests that the curator handles, from their creation to the drafts that wait for the owner.
import { createHash, randomUUID } from "node:crypto";
import type { CuratorResult } from "../curator.ts";
import type { LaneDefinitionDraft, OrderDraft, TakenDefault } from "../draft.ts";
import { canonical } from "../project-home.ts";
import { type Db, now, transaction } from "./connection.ts";
import { addOutbox } from "./outbox.ts";
import { dropSupervised, staleIntents, stalePackets } from "./supervision.ts";
import type { Ticket } from "./test-line.ts";

/** Stores a newer draft of a request that still waits, which changes its revision. */
export function refreshDraft(db: Db, requestId: string, order: OrderDraft) {
  transaction(db, () => {
    const at = now();
    const { changes } = db
      .prepare("UPDATE requests SET updated_at = ? WHERE request_id = ? AND state = 'drafted'")
      .run(at, requestId);
    if (!changes) return;
    db.prepare("INSERT INTO request_entries (request_id, kind, body, at) VALUES (?, 'order', ?, ?)").run(
      requestId, JSON.stringify({ order }), at);
  });
}

/** Who passed on words that a record holds as the owner's, where it was not the owner's own terminal (ADR 0157). */
export type Carrier = "driver";

export interface Request {
  requestId: string;
  repo: string;
  text: string;
  state: "running" | "asked" | "drafted" | "failed" | "handed_in" | "discarded";
  origin: "owner" | "external";
  /** The curator takes the eligible defaults of its questions (ADR 0097). */
  assumeDefaults: boolean;
  backlogSource?: { path: string; ref: string; commit: string };
}

export interface RequestRow extends Request {
  reason: string | null;
  /** Set at hand-in; null before it, and for the implicit route. */
  lane: string | null;
  runnerPid: number;
  createdAt: string;
  updatedAt: string;
  /** Set when the request was made from a marked shell. */
  carriedBy?: Carrier;
  entries: { kind: "questions" | "answer" | "order" | "feature"; at: string; [field: string]: unknown }[];
  /** The work orders of a handed-in or discarded request. Set only when asked for. */
  orderIds?: string[];
}

/** Inserts a running request and returns its id. */
export function createRequest(
  db: Db,
  request: { repo: string; text: string; origin?: Request["origin"]; assumeDefaults?: boolean; requestId?: string;
    backlogSource?: Request["backlogSource"]; carriedBy?: Carrier },
): string {
  const requestId = request.requestId ?? randomUUID();
  const at = now();
  db.prepare(
    `INSERT INTO requests (request_id, repo, text, origin, assume_defaults, backlog_source, carried_by, state, runner_pid,
     created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'running', ?, ?, ?)`,
  ).run(
    requestId, request.repo, request.text, request.origin ?? "owner", request.assumeDefaults ? 1 : 0,
    request.backlogSource ? JSON.stringify(request.backlogSource) : null, request.carriedBy ?? null, process.pid, at, at,
  );
  return requestId;
}

export function hasRequest(db: Db, requestId: string): boolean {
  return db.prepare("SELECT 1 FROM requests WHERE request_id = ?").get(requestId) !== undefined;
}

export function requestById(db: Db, requestId: string): Request {
  const row = db
    .prepare(
      `SELECT request_id AS requestId, repo, text, state, origin, assume_defaults AS assumeDefaults, backlog_source AS backlogSource
       FROM requests WHERE request_id = ?`,
    )
    .get(requestId);
  if (!row) throw new Error(`no request ${requestId}`);
  const { backlogSource, ...rest } = row;
  return { ...rest, assumeDefaults: Boolean(row.assumeDefaults),
    ...(backlogSource !== null && { backlogSource: JSON.parse(backlogSource as string) }) } as unknown as Request;
}

/** The defaults that the curator has taken for a request. They are no part of its row or its revision. */
export function takenDefaults(db: Db, requestId: string): TakenDefault[] {
  const row = db.prepare("SELECT taken_defaults FROM requests WHERE request_id = ?").get(requestId);
  if (!row) throw new Error(`no request ${requestId}`);
  return JSON.parse(row.taken_defaults as string);
}

export function storeTakenDefaults(db: Db, requestId: string, taken: TakenDefault[]): void {
  db.prepare("UPDATE requests SET taken_defaults = ? WHERE request_id = ?").run(JSON.stringify(taken), requestId);
}

/** An answer that the owner did not write: under a grant, or confirmed by them. Exactly one of the two ids is set. */
export interface DelegatedAnswer {
  grantId?: string;
  confirmationId?: string;
  operationId: string;
  questions?: { question: string; options: string[]; chosen: string }[];
  justification?: string;
  /** A note that only starts a failed run again, which answers and decides nothing. */
  retry?: true;
}

/**
 * Stores an answer, the owner's unless `delegated` says whose, and makes the request running again with this process as
 * its runner.
 */
export function addAnswer(
  db: Db, requestId: string, text: string, delegated?: DelegatedAnswer, carriedBy?: Carrier,
) {
  transaction(db, () => {
    const { state } = requestById(db, requestId);
    if (state !== "asked" && state !== "drafted" && state !== "failed") throw new Error(`request ${requestId} is ${state}`);
    const at = now();
    db.prepare(
      `UPDATE requests SET state = 'running', reason = NULL, runner_pid = ?, runner_started = NULL, updated_at = ?
       WHERE request_id = ?`,
    ).run(process.pid, at, requestId);
    db.prepare("INSERT INTO request_entries (request_id, kind, body, at) VALUES (?, 'answer', ?, ?)").run(
      requestId, JSON.stringify({ text, delegated, carriedBy }), at);
  });
}

/** Stores what a run ended with. A request that is no longer running is left as it is. */
export function finishRequest(db: Db, requestId: string, result: CuratorResult) {
  const { kind, ...body } = result;
  transaction(db, () => {
    const at = now();
    const state = kind === "questions" ? "asked" : "drafted";
    const { changes } = db
      .prepare("UPDATE requests SET state = ?, updated_at = ? WHERE request_id = ? AND state = 'running'")
      .run(state, at, requestId);
    if (!changes) return;
    addOutbox(db, `request.${state}`, { repo: requestById(db, requestId).repo, id: requestId, state });
    db.prepare("INSERT INTO request_entries (request_id, kind, body, at) VALUES (?, ?, ?, ?)").run(
      requestId, kind, JSON.stringify(body), at);
  });
}

/** `started` is the start time of `pid`, where it is known. */
export function setRunner(db: Db, requestId: string, pid: number, started?: string) {
  db.prepare("UPDATE requests SET runner_pid = ?, runner_started = ? WHERE request_id = ?")
    .run(pid, started ?? null, requestId);
}

/** Records that nothing runs a request whose run `pid` could not start. A runner with a start time is a real one. */
export function clearRunner(db: Db, requestId: string, pid: number) {
  db.prepare(
    `UPDATE requests SET runner_pid = 0
     WHERE request_id = ? AND state = 'running' AND runner_pid = ? AND runner_started IS NULL`,
  ).run(requestId, pid);
}

/** With `runnerPid`, only while that process is still the runner: one found dead may have handed the request on. */
export function failRequest(db: Db, requestId: string, reason: string, runnerPid?: number) {
  transaction(db, () => {
    const { changes } = db
      .prepare(
        `UPDATE requests SET state = 'failed', reason = ?1, updated_at = ?2
         WHERE request_id = ?3 AND state = 'running' AND (?4 IS NULL OR runner_pid = ?4)`,
      )
      .run(reason, now(), requestId, runnerPid ?? null);
    if (changes) addOutbox(db, "request.failed", { repo: requestById(db, requestId).repo, id: requestId, state: "failed" });
  });
}

/** The work orders that any link ties to the request, each once. */
function orderIdsOf(db: Db, requestId: string): string[] {
  return db.prepare(
    `SELECT order_id FROM request_orders WHERE request_id = ?1
     UNION SELECT order_id FROM one_order_features WHERE request_id = ?1
     UNION SELECT landing_order_id FROM features WHERE request_id = ?1 AND landing_order_id IS NOT NULL
     UNION SELECT order_id FROM feature_slices WHERE feature_id = ?1`,
  ).all(requestId).map((row) => row.order_id as string);
}

/**
 * Ends a request that was not handed in. Its record stays. Returns the process group of its runner, unless that is this
 * process. One without a start time is never signalled, so it is returned only for a request that was running, whose
 * curator may still run.
 */
export function discardRequest(db: Db, requestId: string): Pick<Ticket, "group" | "groupStarted"> | undefined {
  return transaction(db, () => {
    const { state } = requestById(db, requestId);
    if (state === "handed_in") {
      const orders = orderIdsOf(db, requestId);
      throw new Error(orders.length
        ? `request ${requestId} is handed_in. Cancel its work orders with \`churn cancel <order id>\`: ${orders.join(", ")}`
        : `request ${requestId} is handed_in, and no record links it to its work orders. Find them with \`churn roster\``);
    }
    if (state === "discarded") throw new Error(`request ${requestId} is discarded`);
    const { pid, started } = db
      .prepare("SELECT runner_pid AS pid, runner_started AS started FROM requests WHERE request_id = ?")
      .get(requestId) as { pid: number; started: string | null };
    db.prepare("UPDATE requests SET state = 'discarded', updated_at = ? WHERE request_id = ?").run(now(), requestId);
    dropSupervised(db, requestId);
    staleIntents(db, requestId, null);
    stalePackets(db, requestId, null);
    // Runner 0 is nothing running, and no group 0 may be signalled: it is the caller's own.
    if (pid === 0 || pid === process.pid || (started === null && state !== "running")) return;
    return { group: pid, groupStarted: started };
  });
}

/** A request's entries, in the order they were stored. */
export function requestEntries(db: Db, requestId: string): RequestRow["entries"] {
  return db
    .prepare("SELECT kind, body, at FROM request_entries WHERE request_id = ? ORDER BY rowid")
    .all(requestId)
    .map(({ kind, body, at }) => (
      { kind: kind as RequestRow["entries"][number]["kind"], ...JSON.parse(body as string), at: at as string }
    ));
}

/**
 * The lane edit that the order was handed in to make, from the newest work order draft of its request. Nothing that a
 * worker can write, such as its branch or its report, says that an order makes one.
 */
export function laneDefinitionOf(db: Db, orderId: string): LaneDefinitionDraft | undefined {
  const row = db
    .prepare(
      `SELECT body FROM request_orders JOIN request_entries USING (request_id)
       WHERE order_id = ? AND kind = 'order' ORDER BY request_entries.rowid DESC LIMIT 1`,
    )
    .get(orderId);
  return row && (JSON.parse(row.body as string) as { order: OrderDraft }).order.lane_definition;
}

/**
 * Names what the owner sees of a request that waits for them, for `--if-current`. A request that is running or handed
 * in has none.
 */
export function requestRevision({ repo, requestId, state, reason, updatedAt, entries }: RequestRow): string | undefined {
  if (state !== "asked" && state !== "drafted" && state !== "failed") return;
  const seen = JSON.stringify([canonical(repo), requestId, state, reason, updatedAt, entries]);
  return createHash("sha256").update(seen).digest("hex");
}

/** Every request with its entries, newest first. */
export function requestRows(db: Db, { orderIds = false } = {}): RequestRow[] {
  const requests = db.prepare(
    `SELECT request_id AS requestId, repo, text, state, origin, assume_defaults AS assumeDefaults, reason, lane,
     runner_pid AS runnerPid, created_at AS createdAt, updated_at AS updatedAt, backlog_source AS backlogSource,
     carried_by AS carriedBy
     FROM requests ORDER BY created_at DESC, rowid DESC`,
  );
  // One transaction, so that a state and its entries agree.
  return transaction(db, () =>
    requests.all().map(({ backlogSource, carriedBy, ...request }) => ({
      ...(request as unknown as Omit<RequestRow, "entries">),
      ...(backlogSource !== null && { backlogSource: JSON.parse(backlogSource as string) }),
      ...(carriedBy !== null && { carriedBy: carriedBy as Carrier }),
      assumeDefaults: Boolean(request.assumeDefaults),
      entries: requestEntries(db, request.requestId as string),
      ...(orderIds && (request.state === "handed_in" || request.state === "discarded") &&
        { orderIds: orderIdsOf(db, request.requestId as string) }),
    })),
  );
}
