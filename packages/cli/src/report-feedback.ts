import type { reportRecords } from "./db.ts";
import { firstOfEach } from "./state.ts";

type Feedback = ReturnType<typeof reportRecords>["feedback"][number];

export function feedbackIn(rows: Feedback[], from: number, to: number): Feedback[] {
  return firstOfEach(rows.filter(({ endedAt }) => Date.parse(endedAt) >= from && Date.parse(endedAt) < to),
    (row) => row.attemptId).sort((a, b) => Date.parse(a.endedAt) - Date.parse(b.endedAt) ||
      (a.attemptId < b.attemptId ? -1 : a.attemptId > b.attemptId ? 1 : 0));
}

/** Text that a terminal shows as one line and does not act on. */
export const quote = (note: string) => JSON.stringify(note).replace(/[\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/g,
  (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);

export function feedbackText(rows: Feedback[]): string[] {
  return ["", "Agent feedback", ...rows.map((row) =>
    `  - ${row.attemptId}, order: ${row.orderId}, task: ${row.taskId}, role: ${row.role}, ` +
    `harness: ${row.harness ?? "not recorded"}, result: ${row.result}, ended: ${row.endedAt}, ` +
    `refused calls: ${row.refusedCalls ?? "not recorded"}, note: ${quote(row.note)}`)];
}
