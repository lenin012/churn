import type { Db } from "./db/connection.ts";
import { allowanceEndedBefore, previousAttempt } from "./db/attempts.ts";

function previousTaskAttempt(db: Db, attemptId: string) {
  const row = db.prepare(
    `SELECT before.attempt_id AS attemptId, before.result, before.outcome, before.summary, before.ended_at AS endedAt
     FROM attempts this JOIN attempts before ON before.task_id = this.task_id AND before.rowid < this.rowid
     WHERE this.attempt_id = ? AND before.result != 'not_started'
     ORDER BY before.rowid DESC LIMIT 1`,
  ).get(attemptId);
  return row as { attemptId: string; result: string; outcome: string | null; summary: string | null; endedAt: string | null } | undefined;
}

/** The unfinished section and harness handover for a dirty worktree. */
export function unfinishedRetrySection(db: Db, attemptId: string, dirty: boolean, harness: string) {
  if (!dirty) return { body: undefined, handover: undefined };
  const ended = allowanceEndedBefore(db, attemptId);
  const before = previousAttempt(db, attemptId);
  const handover = before?.harness && before.harness !== harness && before.taskState !== "passed" ? before : undefined;
  const selected = handover && handover.attemptId !== ended ? handover : undefined;
  const why = selected && ({
    stopped: "the owner stopped it", lost: "its terminal was lost", over_minutes: "it ran over its minutes",
    over_diff: "it changed more lines than its limit", no_report: "it ended without a report",
    reported: `it reported the outcome \`${selected.outcome}\``,
  } as Record<string, string>)[selected.result];
  let body = selected
    ? `The attempt \`${selected.attemptId}\` ran on ${selected.harness}, and this one runs on ${harness}. The work is unfinished because ${why ?? `it ended with the result \`${selected.result}\``}. Its uncommitted changes are in this worktree.`
    : ended ? `The Claude allowance ended the attempt \`${ended}\` before it finished. Its uncommitted changes are in this worktree.` : "";
  if (selected && ended) body += `\n\nThe Claude allowance ended the attempt \`${ended}\` before it finished.`;
  const previous = previousTaskAttempt(db, attemptId);
  const reported = previous?.result === "reported" && (previous.outcome === "failed" || previous.outcome === "needs_input");
  const stopped = previous?.result === "stopped" && previous.endedAt !== null;
  if (previous && (reported || stopped)) {
    if (selected?.attemptId !== previous.attemptId) {
      const reason = stopped ? "was stopped" : `reported \`${previous.outcome}\``;
      body += `${body ? "\n\n" : ""}The previous attempt \`${previous.attemptId}\` ${reason}.`;
    }
    if (previous.summary) {
      const points = Array.from(previous.summary);
      const excerpt = points.length > 2000 ? `${points.slice(0, 1999).join("")}…` : previous.summary;
      body += `\n\nThe stored summary of attempt \`${previous.attemptId}\`:\n\n${excerpt.split(/\r\n|\r|\n/).map((line) => `> ${line}`).join("\n")}`;
    }
  }
  return { body: body ? `${body}\n\nInspect the uncommitted changes first and continue from them rather than restart. Do not stash, reset, rebase or commit unfinished changes.` : undefined, handover };
}
