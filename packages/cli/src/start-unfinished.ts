import type { Db } from "./db/connection.ts";

function previousTaskAttempt(db: Db, attemptId: string) {
  const row = db.prepare(
    `SELECT before.attempt_id AS attemptId, before.result, before.outcome, before.summary, before.ended_at AS endedAt
     FROM attempts this JOIN attempts before ON before.task_id = this.task_id AND before.rowid < this.rowid
     WHERE this.attempt_id = ? AND before.result != 'not_started'
     ORDER BY before.rowid DESC LIMIT 1`,
  ).get(attemptId);
  return row as { attemptId: string; result: string; outcome: string | null; summary: string | null; endedAt: string | null } | undefined;
}

/** The unfinished section body for a retry in a dirty worktree. */
export function unfinishedRetrySection(db: Db, attemptId: string, dirty: boolean): string | undefined {
  if (!dirty) return undefined;
  const previous = previousTaskAttempt(db, attemptId);
  if (!previous) return undefined;
  const reported = previous.result === "reported" && (previous.outcome === "failed" || previous.outcome === "needs_input");
  const stopped = previous.result === "stopped" && previous.endedAt !== null;
  if (!reported && !stopped) return undefined;

  const reason = stopped ? "was stopped" : `reported \`${previous.outcome}\``;
  let body = `The previous attempt \`${previous.attemptId}\` ${reason}.`;
  if (previous.summary) {
    const points = Array.from(previous.summary);
    const excerpt = points.length > 2000 ? `${points.slice(0, 1999).join("")}…` : previous.summary;
    body += `\n\nIts stored summary:\n\n${excerpt.split("\n").map((line) => `> ${line}`).join("\n")}`;
  }
  return `${body}\n\nInspect the uncommitted changes first and continue from them rather than restart.`;
}
