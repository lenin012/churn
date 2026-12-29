// Command keys, which make a repeated command run once, and the outward events of the outbox.
import { type Db, now, transaction } from "./connection.ts";

export type KeyedCommand = "say" | "curate new" | "curate answer" | "curate hand-in" | "curate discard";

/** What the first call of a command with this key printed. */
export function savedResult(db: Db, command: KeyedCommand, key: string): unknown {
  const row = db.prepare("SELECT result FROM command_keys WHERE command = ? AND key = ?").get(command, key);
  return row && JSON.parse(row.result as string);
}

/**
 * Runs `work` once for a command and key, and returns the first result to a repeat (ADR 0044). The key is stored in the
 * transaction of the work, so a call that is killed or refused leaves neither.
 */
export function once<T>(
  db: Db,
  command: KeyedCommand,
  key: string | undefined,
  work: () => T,
): { result: T; repeated: boolean } {
  return transaction(db, () => {
    if (key !== undefined) {
      const saved = savedResult(db, command, key);
      if (saved !== undefined) return { result: saved as T, repeated: true };
    }
    const result = work();
    if (key !== undefined) {
      db.prepare("INSERT INTO command_keys (command, key, result, at) VALUES (?, ?, ?, ?)").run(
        command, key, JSON.stringify(result), now());
    }
    return { result, repeated: false };
  });
}

type OutboxName =
  | "attempt.started" | "attempt.ended"
  | "order.blocked" | "order.reopened" | "order.merged"
  | "request.asked" | "request.drafted" | "request.failed";

/** Ids and states only: never a title, reason, brief, report or reply. Call inside the transaction of the change. */
export function addOutbox(
  db: Db,
  name: OutboxName,
  data: { repo: string; id: string; state: string; orderId?: string; lane?: string },
) {
  const lane = name.startsWith("order.")
    ? (db.prepare("SELECT lane FROM orders WHERE order_id = ?").get(data.id)?.lane as string | null | undefined)
    : undefined;
  db.prepare("INSERT INTO outbox (name, data, at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING")
    .run(name, JSON.stringify(lane ? { ...data, lane } : data), now());
}

/** The attempt's result is the event's state. Call inside the transaction of the change. */
export function addAttemptOutbox(db: Db, attemptId: string, name: "attempt.started" | "attempt.ended") {
  const { repo, order_id, result, lane } = db
    .prepare("SELECT repo, order_id, result, lane FROM attempts JOIN orders USING (order_id) WHERE attempt_id = ?")
    .get(attemptId)!;
  addOutbox(db, name, {
    repo: repo as string, id: attemptId, state: result as string, orderId: order_id as string,
    ...(lane !== null && { lane: lane as string }),
  });
}

/**
 * The outward events after `after`, in order, of one repository if `repo` is given: repositories with the same factory id
 * share a database. `cursor` is the `after` of the next call.
 */
export function outboxAfter(db: Db, after: number, repo?: string) {
  const events = db
    .prepare(`SELECT seq, name, at, data FROM outbox
      WHERE seq > ?1 AND (?2 IS NULL OR json_extract(data, '$.repo') = ?2) ORDER BY seq`)
    .all(after, repo ?? null)
    .map((row) => ({
      seq: row.seq as number,
      name: row.name as OutboxName,
      at: row.at as string,
      data: JSON.parse(row.data as string),
    }));
  return { events, cursor: events.at(-1)?.seq ?? after };
}

/**
 * At most `limit` of the outward events after `after` of the repositories in `repos`, and no events without `after`.
 * `more` says that others follow `cursor`. `reset` says that `after` is beyond every number that was ever given, so the
 * cursor is of another database. It only reads.
 */
export function outboxPage(db: Db, after: number | undefined, repos: string[], limit = 200) {
  const highest = Number(db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'outbox'").get()?.seq ?? 0);
  const reset = after !== undefined && after > highest;
  if (after === undefined || reset) return { cursor: highest, events: [], more: false, reset };
  const rows = db
    .prepare(`SELECT seq, name, at, data FROM outbox
      WHERE seq > ? AND json_extract(data, '$.repo') IN (SELECT value FROM json_each(?)) ORDER BY seq LIMIT ?`)
    .all(after, JSON.stringify(repos), limit + 1);
  const events = rows.slice(0, limit).map((row) => ({
    seq: row.seq as number,
    name: row.name as OutboxName,
    at: row.at as string,
    data: JSON.parse(row.data as string),
  }));
  const more = rows.length > limit;
  return { cursor: more ? events.at(-1)!.seq : highest, events, more, reset };
}
