// The feedback notes of the driver, curator, foreman and lead (ADR 0158). A worker's note stays with its attempt.
import { randomUUID } from "node:crypto";
import { readReport } from "@churn/journal";
import { type Db, now } from "./connection.ts";

export type FeedbackRole = "driver" | "curator" | "foreman" | "lead";

type NewNote = { repo: string; runId: string; orderId?: string; requestId?: string; text: string };

export type FeedbackNote = {
  noteId: string;
  role: FeedbackRole;
  runId: string;
  orderId: string | null;
  requestId: string | null;
  recordedAt: string;
  note: string;
};

/** The one description of the tool that every role gets. */
export const feedbackUse =
  "Optional. Record only friction in Churn or its setup that cost real time, not progress. Put each note on its own " +
  "line starting BLOCKED_BY:, WORKED_AROUND: or WISH:. At most 600 characters are kept. It decides nothing and asks nobody.";

/** The note of a text, under the rules of a worker's report. */
export function feedbackNote(text: string): string {
  const { feedback } = readReport(`${text}\nOUTCOME: done`);
  if (!feedback) {
    throw new Error("no feedback was recorded: give BLOCKED_BY:, WORKED_AROUND: or WISH: with text, each on its own line");
  }
  return feedback;
}

const insert = `INSERT INTO feedback_notes (note_id, repo, role, run_id, order_id, request_id, recorded_at, note)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?)`;

const values = (role: FeedbackRole, { repo, runId, orderId, requestId, text }: NewNote) => {
  const note = feedbackNote(text);
  return [randomUUID(), repo, role, runId, orderId ?? null, requestId ?? null, now(), note];
};

export function addDriverNote(db: Db, added: NewNote) {
  const row = values("driver", added);
  db.prepare(insert).run(...row);
}

/** One note per run: a later one replaces its text and keeps its id. */
export function putRunNote(db: Db, { role, ...added }: NewNote & { role: Exclude<FeedbackRole, "driver"> }) {
  const row = values(role, added);
  db.prepare(
    `${insert} ON CONFLICT (repo, role, run_id) WHERE role != 'driver'
     DO UPDATE SET note = excluded.note, recorded_at = excluded.recorded_at`,
  ).run(...row);
}

/** A database from before the table, read as it is, has none. */
const hasNotes = (db: Db) =>
  !!db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'feedback_notes'").get();

export function feedbackNotesOf(db: Db, repo: string): FeedbackNote[] {
  if (!hasNotes(db)) return [];
  return db
    .prepare(
      `SELECT note_id AS noteId, role, run_id AS runId, order_id AS orderId, request_id AS requestId,
         recorded_at AS recordedAt, note FROM feedback_notes WHERE repo = ? ORDER BY rowid`,
    )
    .all(repo)
    .map((row) => ({ ...row }) as FeedbackNote);
}

export function feedbackRepos(db: Db): string[] {
  if (!hasNotes(db)) return [];
  return db.prepare("SELECT DISTINCT repo FROM feedback_notes").all().map((row) => row.repo as string);
}
