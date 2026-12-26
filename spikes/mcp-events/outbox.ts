import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";

export const names = [
  "order.started",
  "order.merged",
  "order.blocked",
  "order.waits_for_owner",
  "request.asked",
  "request.drafted",
] as const;

export const payload = z.strictObject({
  repo: z.string(),
  id: z.string(),
  title: z.string(),
  state: z.string(),
  reason: z.string().optional(),
});

export interface Occurrence {
  eventId: string;
  name: string;
  timestamp: string;
  data: z.infer<typeof payload>;
}

export function openOutbox(dir: string) {
  mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(join(dir, "outbox.db"), { timeout: 5_000 });
  db.exec("PRAGMA journal_mode = WAL");
  // AUTOINCREMENT never hands out a pruned seq again, so a cursor keeps its meaning.
  db.exec(`CREATE TABLE IF NOT EXISTS outbox (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    event_id TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    data TEXT NOT NULL,
    at TEXT NOT NULL
  )`);
  const head = () => Number(db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'outbox'").get()?.seq ?? 0);

  return {
    append(name: string, data: unknown): string {
      if (!(names as readonly string[]).includes(name)) throw new Error(`unknown event ${name}`);
      const eventId = randomUUID();
      db.prepare("INSERT INTO outbox (event_id, name, data, at) VALUES (?, ?, ?, ?)").run(
        eventId, name, JSON.stringify(payload.parse(data)), new Date().toISOString());
      return eventId;
    },

    /** A null cursor means from now. `truncated` says that events after the cursor are gone. */
    after(cursor: number | null, limit: number) {
      db.exec("BEGIN");
      try {
        const newest = head();
        if (cursor === null) return { events: [], cursor: newest, truncated: false, hasMore: false };
        const oldest = Number(db.prepare("SELECT MIN(seq) AS seq FROM outbox").get()!.seq ?? newest + 1);
        // A cursor past the newest event is from another outbox.
        const truncated = cursor < oldest - 1 || cursor > newest;
        const from = cursor > newest ? newest : cursor;
        const rows = db.prepare("SELECT * FROM outbox WHERE seq > ? ORDER BY seq LIMIT ?").all(from, limit);
        const next = Number(rows.at(-1)?.seq ?? (truncated ? newest : from));
        const events = rows.map((row): Occurrence => ({
          eventId: row.event_id as string,
          name: row.name as string,
          timestamp: row.at as string,
          data: JSON.parse(row.data as string),
        }));
        return { events, cursor: next, truncated, hasMore: next < newest };
      } finally {
        db.exec("COMMIT");
      }
    },

    prune(keep: number) {
      db.prepare("DELETE FROM outbox WHERE seq <= ?").run(head() - keep);
    },

    close: () => db.close(),
  };
}
