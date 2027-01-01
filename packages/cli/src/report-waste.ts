import type { reportRecords } from "./db.ts";
import type { PriceCard } from "./list-price.ts";
import { summarize } from "./run-usage.ts";

type Records = ReturnType<typeof reportRecords>;
type Attempt = Records["attempts"][number];

export function wasteFlagsOf(orders: Records["orders"], attempts: Attempt[], from: number, to: number, card: PriceCard) {
  const ids = new Set(orders.map((order) => order.orderId));
  const tasks = Map.groupBy(attempts.filter((attempt) => ids.has(attempt.orderId)),
    (attempt) => JSON.stringify([attempt.orderId, attempt.taskId]));
  const findings: { kind: "no_new_commit"; orderId: string; taskId: string; role: string; streakLength: number;
    usage: ReturnType<typeof summarize>; recordedTokens: Record<string, number | null>; partialTokens: boolean; remedy: string }[] = [];
  for (const task of tasks.values()) {
    const sorted = task.toSorted((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));
    let streak: Attempt[] = [];
    const emit = () => {
      if (streak.length < 2) return;
      const first = streak[0]!;
      const usage = summarize(streak.map((a) => ({ ...a, runId: a.attemptId, requestId: null })), card);
      if (usage.unpricedRuns) usage.listPriceUsd = null;
      const fields = ["inputTokens", "outputTokens", "cacheReadTokens", "cacheCreationTokens"] as const;
      const recordedTokens = Object.fromEntries(fields.map((field) => {
        const values = streak.flatMap((a) => a[field] === null ? [] : [a[field]]);
        return [field, values.length ? values.reduce((sum, value) => sum + value, 0) : null];
      }));
      findings.push({ kind: "no_new_commit", orderId: first.orderId, taskId: first.taskId, role: first.role,
        streakLength: streak.length, usage, recordedTokens,
        partialTokens: streak.some((a) => fields.some((field) => a[field] === null)),
        remedy: "Inspect the repeated attempts and address what prevents progress." });
    };
    for (const attempt of sorted) {
      const end = attempt.endedAt === null ? NaN : Date.parse(attempt.endedAt);
      if (Number.isFinite(end) && end >= from && end < to && attempt.baseCommit?.trim() &&
          attempt.headCommit?.trim() && attempt.baseCommit === attempt.headCommit) streak.push(attempt);
      else { emit(); streak = []; }
    }
    emit();
  }
  return findings;
}

export function wasteText(findings: ReturnType<typeof wasteFlagsOf>): string[] {
  return ["", "Waste flags", ...findings.map((finding) =>
    `  - ${finding.orderId}, task ${finding.taskId}, role ${finding.role}: ${finding.streakLength} consecutive attempts with no new commit; recorded tokens${finding.partialTokens ? " (partial)" : ""}: ${JSON.stringify(finding.recordedTokens)}; usage: ${JSON.stringify(finding.usage)}; ${finding.remedy}`)];
}
