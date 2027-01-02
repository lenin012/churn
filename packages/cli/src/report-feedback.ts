import type { reportRecords } from "./db.ts";
import { firstOfEach } from "./state.ts";

type Worker = ReturnType<typeof reportRecords>["feedback"][number];
type Note = ReturnType<typeof reportRecords>["notes"][number];
export type FeedbackEntry = Worker | Note;

const timeOf = (entry: FeedbackEntry) => Date.parse("attemptId" in entry ? entry.endedAt : entry.recordedAt);
const idOf = (entry: FeedbackEntry) => ("attemptId" in entry ? entry.attemptId : entry.noteId);

/** Worker feedback and stored notes, each once by its id. */
const ledger = (rows: Worker[], notes: Note[]): FeedbackEntry[] =>
  [...firstOfEach(rows, (row) => row.attemptId), ...firstOfEach(notes, (note) => note.noteId)];

export function feedbackIn(rows: Worker[], notes: Note[], from: number, to: number): FeedbackEntry[] {
  // Filtered before the dedupe: the first copy in the window wins.
  const within = (entry: FeedbackEntry) => timeOf(entry) >= from && timeOf(entry) < to;
  return ledger(rows.filter(within), notes.filter(within))
    .sort((a, b) => timeOf(a) - timeOf(b) || (idOf(a) < idOf(b) ? -1 : idOf(a) > idOf(b) ? 1 : 0));
}

/** How many entries no window can hold. */
export const undatedFeedback = (rows: Worker[], notes: Note[]): number =>
  ledger(rows, notes).filter((entry) => Number.isNaN(timeOf(entry))).length;

/** JSON that a terminal does not act on. It parses to the same value. */
export const inert = (json: string) => json.replace(/[\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/g,
  (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);

/** Text that a terminal shows as one line and does not act on. */
export const quote = (note: string) => inert(JSON.stringify(note));

export function feedbackLine(entry: FeedbackEntry): string {
  if ("attemptId" in entry) {
    return `  - ${entry.attemptId}, order: ${entry.orderId}, task: ${entry.taskId}, role: ${entry.role}, ` +
      `harness: ${entry.harness ?? "not recorded"}, result: ${entry.result}, ended: ${entry.endedAt}, ` +
      `refused calls: ${entry.refusedCalls ?? "not recorded"}, note: ${quote(entry.note)}`;
  }
  const target = entry.orderId !== null ? `order: ${entry.orderId}, `
    : entry.requestId !== null ? `request: ${entry.requestId}, ` : "";
  return `  - ${entry.noteId}, role: ${entry.role}, ${entry.role === "driver" ? "session" : "run"}: ${entry.runId}, ` +
    `${target}recorded: ${entry.recordedAt}, note: ${quote(entry.note)}`;
}

export function feedbackText(entries: FeedbackEntry[]): string[] {
  return ["", "Agent feedback", ...entries.map(feedbackLine)];
}
