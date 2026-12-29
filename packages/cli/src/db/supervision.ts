// What supervision reads and has stored of each repository: its cursor, watched states, intents, packets and milestones.
import { randomUUID } from "node:crypto";
import type { Grant } from "../delegation.ts";
import { shownSummary } from "./attempts.ts";
import { type Db, now } from "./connection.ts";
import { nextEvent } from "./events.ts";
import { alive } from "./locks.ts";
import { foremanRun, mergeUnderWay } from "./merges.ts";
import { type BlockCause, type Order, ownerStep, waitsFor } from "./orders.ts";
import { ownerHold } from "./owner-stops.ts";

export function supervisionCursor(db: Db, repo: string): number {
  return (db.prepare("SELECT cursor FROM supervision WHERE repo = ?").get(repo)?.cursor as number | undefined) ?? 0;
}

export function setSupervisionCursor(db: Db, repo: string, cursor: number): void {
  db.prepare("INSERT INTO supervision (repo, cursor) VALUES (?, ?) ON CONFLICT (repo) DO UPDATE SET cursor = excluded.cursor")
    .run(repo, cursor);
}

export interface Supervised {
  subjectId: string;
  repo: string;
  grantId: string;
  state: string;
  stateKey: string;
  since: string;
  due: string | null;
}

export function supervisedRows(db: Db, repo: string): Supervised[] {
  return db
    .prepare(
      `SELECT subject_id AS subjectId, repo, grant_id AS grantId, state, state_key AS stateKey, since, due
       FROM supervised WHERE repo = ? ORDER BY rowid`,
    )
    .all(repo)
    .map((row) => ({ ...row }) as unknown as Supervised);
}

export function storeSupervised(db: Db, { subjectId, repo, grantId, state, stateKey, since, due }: Supervised): void {
  db.prepare(
    `INSERT INTO supervised (subject_id, repo, grant_id, state, state_key, since, due) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (subject_id) DO UPDATE SET repo = excluded.repo, grant_id = excluded.grant_id, state = excluded.state,
       state_key = excluded.state_key, since = excluded.since, due = excluded.due`,
  ).run(subjectId, repo, grantId, state, stateKey, since, due);
}

export function dropSupervised(db: Db, subjectId: string): void {
  db.prepare("DELETE FROM supervised WHERE subject_id = ?").run(subjectId);
}

/**
 * What is pending of a subject and is not about `stateKey` is of a state that has passed. One whose operation is
 * committed changed the state itself, and stays until its start is made.
 */
export function staleIntents(db: Db, subjectId: string, stateKey: string | null): void {
  db.prepare(
    `UPDATE intents SET state = 'stale' WHERE subject_id = ? AND state = 'pending' AND state_key IS NOT ?
     AND NOT EXISTS (SELECT 1 FROM operations WHERE operation_id = intents.id AND outcome = 'committed')`,
  ).run(subjectId, stateKey);
}

/** One intent for a subject's state and kind. A stale one is pending again when its state is back. */
export function addIntent(
  db: Db,
  intent: { repo: string; subjectId: string; stateKey: string; kind: string; at: string },
): void {
  db.prepare(
    `INSERT INTO intents (id, repo, subject_id, state_key, kind, state, at) VALUES (?, ?, ?, ?, ?, 'pending', ?)
     ON CONFLICT (subject_id, state_key, kind) DO UPDATE SET state = 'pending', at = excluded.at WHERE intents.state = 'stale'`,
  ).run(randomUUID(), intent.repo, intent.subjectId, intent.stateKey, intent.kind, intent.at);
}

/** The recorded facts of a delegated work order, none of them read from its text. */
export function orderFacts(db: Db, orderId: string) {
  const row = db
    .prepare("SELECT order_id, state, reason, owner_action, merged_commit, updated_at FROM orders WHERE order_id = ?")
    .get(orderId);
  if (!row) return;
  const lastAt = db
    .prepare(
      `SELECT max(at) AS at FROM (
         SELECT created_at AS at FROM events WHERE order_id = ?1
         UNION ALL SELECT coalesce(ended_at, started_at) FROM attempts WHERE order_id = ?1)`,
    )
    .get(orderId)!.at as string | null;
  const running = db
    .prepare("SELECT role FROM tasks WHERE order_id = ? AND state = 'running' AND retired_at IS NULL ORDER BY n")
    .get(orderId);
  return {
    state: row.state as Order["state"],
    commit: row.merged_commit as string | null,
    action: ownerStep(row)?.action.kind ?? null,
    held: Boolean(ownerHold(db, orderId)),
    merging: Boolean(mergeUnderWay(db, orderId)),
    runningRole: (running?.role as string | undefined) ?? null,
    foreman: Boolean(foremanRun(db, orderId)),
    queued: Boolean(db.prepare("SELECT 1 FROM queued_starts WHERE order_id = ?").get(orderId)),
    waiting: waitsFor(db, orderId).length > 0,
    unhandled: Boolean(nextEvent(db, orderId)),
    lastAt: lastAt !== null && lastAt > (row.updated_at as string) ? lastAt : (row.updated_at as string),
  };
}

export interface Intent {
  id: string;
  repo: string;
  subjectId: string;
  stateKey: string;
  kind: string;
  state: "pending" | "done" | "stale" | "refused";
}

export function intentById(db: Db, id: string): Intent | undefined {
  const row = db
    .prepare("SELECT id, repo, subject_id AS subjectId, state_key AS stateKey, kind, state FROM intents WHERE id = ?")
    .get(id);
  return row && ({ ...row } as unknown as Intent);
}

export function setIntent(db: Db, id: string, state: Intent["state"]): void {
  db.prepare("UPDATE intents SET state = ? WHERE id = ?").run(state, id);
}

export interface StoredPacket {
  id: string;
  repo: string;
  grantId: string;
  subjectId: string;
  stateKey: string;
  body: unknown;
  state: "open" | "resolved" | "stale";
  resolution: string | null;
}

/**
 * What was refused for one of these reasons is pending again, and its open packets are out of date. A project or session
 * bound narrows every grant of the repository, so it revives the work of all.
 */
export function reviveIntents(db: Db, { repo, level, grantId }: Grant, codes: string[]): void {
  const stopped = `state = 'open' AND repo = ?1 AND (?2 IS NULL OR grant_id = ?2)
    AND json_extract(body, '$.why.code') IN (SELECT value FROM json_each(?3))`;
  const of = [repo, level === "outcome" ? grantId : null, JSON.stringify(codes)];
  db.prepare(
    `UPDATE intents SET state = 'pending' WHERE state = 'refused'
     AND (subject_id, state_key) IN (SELECT subject_id, state_key FROM packets WHERE ${stopped})`,
  ).run(...of);
  db.prepare(`UPDATE packets SET state = 'stale', resolved_at = ?4 WHERE ${stopped}`).run(...of, now());
}

/**
 * One packet for a subject's state: a second one of the same is not stored, unless the first is out of date. It then has
 * a new id, so that the owner is told of it again.
 */
export function addPacket(
  db: Db,
  packet: { repo: string; grantId: string; subjectId: string; stateKey: string; body: unknown },
): void {
  db.prepare(
    `INSERT INTO packets (id, repo, grant_id, subject_id, state_key, body, state, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 'open', ?) ON CONFLICT (subject_id, state_key) DO UPDATE SET id = excluded.id,
       grant_id = excluded.grant_id, body = excluded.body, state = 'open', resolution = NULL,
       created_at = excluded.created_at, resolved_at = NULL WHERE packets.state = 'stale'`,
  ).run(randomUUID(), packet.repo, packet.grantId, packet.subjectId, packet.stateKey, JSON.stringify(packet.body), now());
}

export function packetRows(db: Db, repo: string): StoredPacket[] {
  return db
    .prepare(
      `SELECT id, repo, grant_id AS grantId, subject_id AS subjectId, state_key AS stateKey, body, state, resolution
       FROM packets WHERE repo = ? ORDER BY rowid`,
    )
    .all(repo)
    .map((row) => ({ ...row, body: JSON.parse(row.body as string) }) as unknown as StoredPacket);
}

export function packetById(db: Db, id: string): StoredPacket | undefined {
  const repo = db.prepare("SELECT repo FROM packets WHERE id = ?").get(id)?.repo as string | undefined;
  return repo === undefined ? undefined : packetRows(db, repo).find((packet) => packet.id === id);
}

export function closePacket(db: Db, id: string, state: "resolved" | "stale", resolution: string | null): void {
  db.prepare("UPDATE packets SET state = ?, resolution = ?, resolved_at = ? WHERE id = ? AND state = 'open'")
    .run(state, resolution, now(), id);
}

/** What is open of a subject and is not about `stateKey` is of a state that has passed. */
export function stalePackets(db: Db, subjectId: string, stateKey: string | null): void {
  db.prepare("UPDATE packets SET state = 'stale', resolved_at = ? WHERE subject_id = ? AND state = 'open' AND state_key IS NOT ?")
    .run(now(), subjectId, stateKey);
}

/** What a packet tells of a blocked order: recorded fields, and texts that are only data. */
export function blockFacts(db: Db, orderId: string) {
  const row = db.prepare("SELECT reason, block_cause FROM orders WHERE order_id = ?").get(orderId);
  return {
    cause: (row?.block_cause ?? null) as BlockCause | null,
    reason: (row?.reason ?? null) as string | null,
    attempts: db
      .prepare(
        `SELECT attempt_id AS attempt, result, outcome, summary, findings FROM attempts WHERE order_id = ?
         ORDER BY rowid DESC LIMIT 5`,
      )
      .all(orderId)
      .map(({ findings, ...attempt }) =>
        ({ ...attempt, summary: shownSummary({ summary: attempt.summary, findings }) }) as
          { attempt: string; result: string; outcome: string | null; summary: string | null }),
    failedChecks: db
      .prepare(
        `SELECT name, log_path AS log FROM proofs WHERE order_id = ? AND NOT passed
         AND commit_sha = (SELECT commit_sha FROM proofs WHERE order_id = ?1 ORDER BY rowid DESC LIMIT 1)`,
      )
      .all(orderId)
      .map((proof) => ({ ...proof }) as { name: string; log: string }),
  };
}

/**
 * Whether a run of supervision has something to do: a new outward event of delegated work, a pending intent, a due time
 * that has passed, or a delegated request whose run was killed.
 */
export function supervisionDue(db: Db, repo: string, now = new Date()): boolean {
  const found = db
    .prepare(
      `WITH work AS (SELECT subject_id, kind FROM delegated_work WHERE repo = ?1 AND released_at IS NULL)
       SELECT EXISTS (SELECT 1 FROM work) AS delegated,
         EXISTS (SELECT 1 FROM intents WHERE repo = ?1 AND state = 'pending')
         OR EXISTS (SELECT 1 FROM supervised WHERE repo = ?1 AND due <= ?2)
         OR EXISTS (SELECT 1 FROM outbox WHERE seq > coalesce((SELECT cursor FROM supervision WHERE repo = ?1), 0)
           AND (json_extract(data, '$.id') IN (SELECT subject_id FROM work)
             OR json_extract(data, '$.orderId') IN (SELECT subject_id FROM work))) AS changed,
         (SELECT json_group_array(runner_pid) FROM requests
          WHERE state = 'running' AND request_id IN (SELECT subject_id FROM work WHERE kind = 'request')) AS runners`,
    )
    .get(repo, now.toISOString())!;
  return Boolean(found.delegated) &&
    (Boolean(found.changed) || (JSON.parse(found.runners as string) as number[]).some((pid) => !alive(pid)));
}

export function pendingIntents(db: Db, repo: string): string[] {
  return db.prepare("SELECT id FROM intents WHERE repo = ? AND state = 'pending' ORDER BY rowid").all(repo)
    .map(({ id }) => id as string);
}

export function setDue(db: Db, subjectId: string, due: string): void {
  db.prepare("UPDATE supervised SET due = ? WHERE subject_id = ?").run(due, subjectId);
}

export function addMilestone(db: Db, repo: string, subjectId: string, name: string, at: string): void {
  db.prepare("INSERT INTO milestones (repo, subject_id, name, at) VALUES (?, ?, ?, ?) ON CONFLICT (subject_id, name) DO NOTHING")
    .run(repo, subjectId, name, at);
}

/** The milestones of all work ever delegated under a grant. */
export function milestoneRows(db: Db, grantId: string): { subject: string; name: string; at: string }[] {
  return db
    .prepare(
      `SELECT subject_id AS subject, name, at FROM milestones
       WHERE subject_id IN (SELECT subject_id FROM delegated_work WHERE grant_id = ?) ORDER BY rowid`,
    )
    .all(grantId)
    .map((row) => ({ ...row }) as { subject: string; name: string; at: string });
}
