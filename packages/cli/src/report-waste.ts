import type { reportRecords } from "./db.ts";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { priceOf, type PriceCard } from "./list-price.ts";
import { summarize } from "./run-usage.ts";
import { covered, type Interval } from "./timing.ts";

type Records = ReturnType<typeof reportRecords>;
type Attempt = Records["attempts"][number];

export interface MeasuredInput {
  orderId: string; taskId: string; role: string; attemptId: string; sessionId: string;
  requestId: string; at: string; tokens: number | null; model: string | null;
  category: "input" | "cacheRead" | null;
}
export interface MeasuredCarry extends MeasuredInput {
  resultId: string; resultTokens: number | null; resultAt: string; context: string; resultContext: string;
}
export interface MeasuredPrefix extends MeasuredInput { identity: string | null }

function measuredPrice(rows: MeasuredInput[], card: PriceCard): number | null {
  let total = 0;
  for (const row of rows) {
    if (row.tokens === null || !row.category) return null;
    const price = priceOf({ model: row.model, inputTokens: row.category === "input" ? row.tokens : 0,
      cacheReadTokens: row.category === "cacheRead" ? row.tokens : 0, cacheCreationTokens: 0, outputTokens: 0,
      cacheCreation5mTokens: null, cacheCreation1hTokens: null }, card);
    if ("unpriced" in price) return null;
    total += price.usd.input + price.usd.cacheRead;
  }
  return total;
}

/** Rules consume explicit measurements, never transcript text or aggregate request usage. */
export function transcriptFlagsOf(carries: MeasuredCarry[], prefixes: MeasuredPrefix[], from: number, to: number, card: PriceCard) {
  const valid = (row: MeasuredInput) => row.tokens !== null && Number.isSafeInteger(row.tokens) && row.tokens >= 0 &&
    Number.isFinite(Date.parse(row.at)) && !!row.sessionId && !!row.requestId && !!row.attemptId;
  const unique = <T extends MeasuredInput>(rows: T[], key: (row: T) => string) => {
    const groups = Map.groupBy(rows, key);
    return [...groups.values()].flatMap((group) => group.every((row) => JSON.stringify(row) === JSON.stringify(group[0])) ? [group[0]!] : []);
  };
  const findings: { kind: "large_tool_result" | "fixed_prefix"; orderId: string; taskId: string; role: string;
    requests: number; tokens: number; resultTokens?: number; listPriceUsd: number | null; remedy: string }[] = [];
  const distinctCarries = unique(carries, (row) => JSON.stringify([row.sessionId, row.resultId, row.requestId]));
  for (const rows of Map.groupBy(distinctCarries, (row) => JSON.stringify([row.sessionId, row.resultId])).values()) {
    const eligible = rows.filter((row) => valid(row) && row.resultId && row.resultTokens !== null &&
      Number.isSafeInteger(row.resultTokens) && row.resultTokens > 4096 && row.context && row.context === row.resultContext &&
      Date.parse(row.at) > Date.parse(row.resultAt) && Date.parse(row.at) >= from && Date.parse(row.at) < to);
    if (!eligible.length) continue;
    for (const taskRows of Map.groupBy(eligible, (row) => JSON.stringify([row.orderId, row.taskId, row.role, row.resultTokens])).values()) {
    const first = taskRows[0]!;
    findings.push({ kind: "large_tool_result", orderId: first.orderId, taskId: first.taskId, role: first.role,
      resultTokens: first.resultTokens!, requests: taskRows.length, tokens: taskRows.reduce((sum, row) => sum + row.tokens!, 0),
      listPriceUsd: measuredPrice(taskRows, card), remedy: "Reduce the tool result carried into later requests." });
    }
  }
  const distinctPrefixes = unique(prefixes, (row) => JSON.stringify([row.sessionId, row.requestId]));
  for (const rows of Map.groupBy(distinctPrefixes.filter((row) => valid(row) && row.identity && row.tokens! > 8192),
    (row) => JSON.stringify([row.role, row.identity, row.tokens])).values()) {
    for (const row of rows) {
      const at = Date.parse(row.at);
      if (at < from || at >= to || !rows.some((other) => other.attemptId !== row.attemptId && Date.parse(other.at) < at)) continue;
      findings.push({ kind: "fixed_prefix", orderId: row.orderId, taskId: row.taskId, role: row.role,
        requests: 1, tokens: row.tokens!, listPriceUsd: measuredPrice([row], card),
        remedy: "Reduce the repeated fixed input." });
    }
  }
  return findings;
}

/** The wrapper records its own start in the result, after the database claim. */
export function recordedLaunch(runDir: string, attemptId: string): string | null {
  try {
    const record = JSON.parse(readFileSync(join(runDir, "attempt.json"), "utf8"));
    const result = JSON.parse(readFileSync(join(runDir, "attempt-result.json"), "utf8"));
    return record.id === attemptId && typeof result.startedAt === "string" && Number.isFinite(Date.parse(result.startedAt))
      ? result.startedAt : null;
  } catch { return null; }
}

export function recordedImplementer(runDir: string, attemptId: string): boolean {
  try {
    const record = JSON.parse(readFileSync(join(runDir, "attempt.json"), "utf8"));
    return record.id === attemptId && record.homePatch?.makes === true;
  } catch { return false; }
}

export interface ColdStartEvidence {
  orderId: string; taskId: string; role: string; attemptId: string; predecessorId: string;
  predecessorRole: string; predecessorTaskId: string; roleKind: string | null; harness: string | null; predecessorHarness: string | null; taskNumber: number;
  eligibleRoute: boolean; resumed: number | null; launchAt: string | null;
  reason: { attemptId: string; predecessorId: string; conclusion: "missed" | "excluded" | "unreadable" } | null;
}

/** Only normalized, attributable evidence can establish a missed resume. */
export function coldStartsOf(rows: ColdStartEvidence[], from: number, to: number) {
  const findings: { kind: "missed_resume"; orderId: string; taskId: string; role: string; remedy: string }[] = [];
  let missingReasons = 0;
  for (const row of rows) {
    const at = row.launchAt === null ? NaN : Date.parse(row.launchAt);
    if (!(at >= from && at < to) || !row.eligibleRoute || row.taskNumber <= 1 || row.roleKind !== "implement" || row.taskId === row.predecessorTaskId ||
        row.predecessorRole !== row.role || row.harness !== "claude-code" || row.predecessorHarness !== row.harness ||
        row.resumed !== 0 || !row.predecessorId || row.attemptId === row.predecessorId) continue;
    const reason = row.reason;
    if (!reason || reason.attemptId !== row.attemptId || reason.predecessorId !== row.predecessorId ||
        reason.conclusion === "unreadable") { missingReasons++; continue; }
    if (reason.conclusion === "missed") findings.push({ kind: "missed_resume", orderId: row.orderId,
      taskId: row.taskId, role: row.role, remedy: "Inspect why the eligible session was not resumed." });
  }
  return { findings, missingReasons };
}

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

export function gapFlagsOf(orders: Records["orders"], attempts: Attempt[], gates: Records["gates"], from: number, to: number) {
  const findings: { kind: "inter_task_gap"; orderId: string; taskId: string; role: string;
    durationSeconds: number; orderShare: number; remedy: string }[] = [];
  for (const order of orders) {
    const own = attempts.filter((a) => a.orderId === order.orderId && a.result !== "not_started");
    const start = Date.parse(order.createdAt);
    const terminal = order.state === "merged" ? order.mergedAt : order.state === "cancelled" ? order.updatedAt : null;
    if (order.state === "cancelled" && own.some((a) => a.stoppedBy === "cancel")) continue;
    const end = order.state === "merged" || order.state === "cancelled" ? Date.parse(terminal ?? "") : to;
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
    const intervals: Interval[] = [];
    let uncertain = false;
    for (const row of [...own, ...gates.filter((g) => g.orderId === order.orderId)]) {
      const a = Date.parse(row.startedAt);
      const b = row.endedAt ? Date.parse(row.endedAt) : ("result" in row && row.result === "running" ? end : NaN);
      if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) { uncertain = true; break; }
      intervals.push([a, b]);
    }
    if (uncertain) continue;
    const tasks = [...Map.groupBy(own, (a) => a.taskId).values()].map((rows) => {
      const sorted = rows.toSorted((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));
      return { first: sorted[0]!, start: Date.parse(sorted[0]!.startedAt),
        end: Math.max(...rows.map((a) => a.endedAt ? Date.parse(a.endedAt) : end)) };
    }).toSorted((a, b) => a.start - b.start);
    const candidates: { task: typeof tasks[number]; interval: Interval }[] = [];
    for (let i = 1; i < tasks.length; i++) {
      const task = tasks[i]!;
      const previous = tasks[i - 1]!;
      if (previous.end < task.start && previous.end >= start && task.start <= end)
        candidates.push({ task, interval: [previous.end, task.start] });
    }
    // Split overlapping candidates so that no idle instant is attributed twice.
    let countedUntil = -Infinity;
    const measured = candidates.map(({ task, interval: [a, b] }) => {
      const left = Math.max(a, countedUntil);
      countedUntil = Math.max(countedUntil, b);
      const busy = intervals.map(([x, y]): Interval => [Math.max(x, left), Math.min(y, b)]).filter(([x, y]) => y > x);
      return { task, duration: Math.max(0, b - left - covered(busy)) };
    });
    const total = measured.reduce((sum, row) => sum + row.duration, 0);
    if (total / (end - start) <= 0.25) continue;
    for (const { task, duration } of measured) if (duration > 0 && task.start >= from && task.start < to) findings.push({ kind: "inter_task_gap",
      orderId: order.orderId, taskId: task.first.taskId, role: task.first.role, durationSeconds: duration / 1000,
      orderShare: total / (end - start), remedy: "Inspect the handoff to reduce the idle gap." });
  }
  return findings;
}

export function wasteText(findings: (ReturnType<typeof wasteFlagsOf>[number] | ReturnType<typeof coldStartsOf>["findings"][number] | ReturnType<typeof gapFlagsOf>[number])[]): string[] {
  return ["", "Waste flags", ...findings.map((finding) =>
    finding.kind === "missed_resume"
      ? `  - ${finding.orderId}, task ${finding.taskId}, role ${finding.role}: a cold follow-on missed an eligible resume; ${finding.remedy}`
      : finding.kind === "inter_task_gap"
        ? `  - ${finding.orderId}, task ${finding.taskId}, role ${finding.role}: ${finding.durationSeconds}s inter-task idle, ${(finding.orderShare * 100).toFixed(2)}% of order floor time; ${finding.remedy}`
        : `  - ${finding.orderId}, task ${finding.taskId}, role ${finding.role}: ${finding.streakLength} consecutive attempts with no new commit; recorded tokens${finding.partialTokens ? " (partial)" : ""}: ${JSON.stringify(finding.recordedTokens)}; usage: ${JSON.stringify(finding.usage)}; ${finding.remedy}`)];
}
