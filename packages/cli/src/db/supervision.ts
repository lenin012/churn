// What supervision has stored of each repository: its cursor, the states it watches, and its intents.
import { randomUUID } from "node:crypto";
import type { Db } from "./connection.ts";
import { alive } from "./locks.ts";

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
