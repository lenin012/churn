import type { reportRecords } from "./db.ts";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type PriceCard } from "./list-price.ts";
import { summarize, usdText } from "./run-usage.ts";
import { covered, type Interval } from "./timing.ts";
import { SAME } from "./landing-first-pass.ts";
import { firstOfEach } from "./state.ts";

type Records = ReturnType<typeof reportRecords>;
type Attempt = Records["attempts"][number];
type WasteGroup = Pick<Records, "attempts" | "gates" | "ownerGates" | "changes" | "events"> & {
  key: string; started: Set<string>;
};
type WasteRecords = Pick<Records, "orders" | "attempts" | "attemptArtifacts" | "holdCoverage" | "holdIntervals"> & {
  groups: WasteGroup[];
};

function orderEnd(order: Records["orders"][number], to: number) {
  return order.state === "merged" ? Date.parse(order.mergedAt ?? "")
    : order.state === "cancelled" ? Date.parse(order.updatedAt) : to;
}

export function wasteOf(found: WasteRecords[], from: number, to: number, card: PriceCard) {
  const orders = firstOfEach(found.flatMap((records) => records.orders), (order) => order.orderId);
  const attempts = firstOfEach(found.flatMap((records) => records.attempts), (attempt) => attempt.attemptId);
  const commitFlags = wasteFlagsOf(orders, attempts, from, to, card);
  const evidence = firstOfEach(found.flatMap((records) => records.attemptArtifacts), (row) => row.attemptId);
  const histories = firstOfEach(found.flatMap((records) => records.groups), (group) => group.key);
  const notices: { orderId: string; reason: string }[] = [];
  const unknown: { orderId: string; interval: Interval; reason: string }[] = [];
  const coverage = found.flatMap((records) => records.holdCoverage.filter((row) =>
    found.find((item) => item.orders.some((order) => order.orderId === row.orderId)) === records));
  for (const order of orders) {
    const since = coverage.find((row) => row.orderId === order.orderId)?.since;
    const boundary = since ? Date.parse(since) : NaN;
    unknown.push({ orderId: order.orderId, interval: [-Infinity, Number.isFinite(boundary) ? boundary : Infinity],
      reason: "historical hold coverage is incomplete" });
  }
  for (const group of histories) for (const attempt of group.attempts) {
    if (!group.started.has(attempt.attemptId)) {
      const end = Date.parse(attempt.endedAt ?? "");
      const next = group.attempts.filter((row) => row.orderId === attempt.orderId && group.started.has(row.attemptId))
        .map((row) => Date.parse(row.startedAt)).filter((start) => Number.isFinite(end) && start > end);
      unknown.push({ orderId: attempt.orderId, interval: [-Infinity, next.length ? Math.min(...next) : Infinity],
        reason: "historical owner blocks may be missing" });
    }
  }
  const flags = [...commitFlags,
    ...gapFlagsOf(orders, attempts.filter((attempt) => {
      const order = orders.find((item) => item.orderId === attempt.orderId);
      const end = order ? orderEnd(order, to) : to;
      return !(Date.parse(attempt.startedAt) >= end);
    }).map((attempt) => {
      const row = evidence.find((item) => item.attemptId === attempt.attemptId);
      const launch = row ? recordedLaunch(row.runDir, row.attemptId) : null;
      const time = launch ? Date.parse(launch) : NaN;
      const claim = Date.parse(attempt.startedAt);
      const end = attempt.endedAt ? Date.parse(attempt.endedAt) : to;
      return { ...attempt, startedAt: Number.isFinite(time) && time >= claim && time <= end ? launch! : attempt.startedAt };
    }), histories.flatMap((group) => group.gates), from, to, ownerCoverageOf({
      ownerGates: histories.flatMap((group) => group.ownerGates),
      changes: histories.flatMap((group) => group.changes),
      events: histories.flatMap((group) => group.events),
      holdCoverage: coverage,
      holdIntervals: found.flatMap((records) => records.holdIntervals.filter((hold) =>
        found.find((item) => item.orders.some((order) => order.orderId === hold.orderId)) === records)),
    }, to, unknown), unknown, notices)];
  return { flags, notices };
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

export function wasteFlagsOf(orders: Records["orders"], attempts: Attempt[], from: number, to: number, card: PriceCard) {
  const ids = new Set(orders.map((order) => order.orderId));
  const successors = new Map<Attempt, Attempt>();
  for (const own of Map.groupBy(attempts.filter((attempt) => ids.has(attempt.orderId)), (attempt) => attempt.orderId).values()) {
    const sorted = own.toSorted((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));
    for (let i = 0; i + 1 < sorted.length; i++) successors.set(sorted[i]!, sorted[i + 1]!);
  }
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
      // A rebase onto a moved target can change the next base and make this miss a streak; never guess.
      const successor = successors.get(attempt);
      const head = attempt.headCommit ?? (successor && Date.parse(successor.startedAt) > end ? successor.baseCommit : null);
      if (Number.isFinite(end) && end >= from && end < to && attempt.baseCommit?.trim() &&
          head?.trim() && attempt.baseCommit === head) streak.push(attempt);
      else { emit(); streak = []; }
    }
    emit();
  }
  return findings;
}

export function ownerCoverageOf(records: Pick<Records, "ownerGates" | "changes" | "events" | "holdIntervals"> & Partial<Pick<Records, "holdCoverage">>, end: number,
  unknown: { orderId: string; interval: Interval; reason: string }[] = []) {
  const coverage: { orderId: string; interval: Interval }[] = [];
  const add = (orderId: string, start: string, finish: string | null) => {
    const a = Date.parse(start), b = finish === null ? end : Date.parse(finish);
    if (Number.isFinite(a) && Number.isFinite(b) && b >= a) coverage.push({ orderId, interval: [a, b] });
  };
  for (const gate of records.ownerGates) add(gate.orderId, gate.openedAt, gate.answeredAt);
  for (const [index, block] of records.changes.entries()) {
    if (block.name !== "order.blocked") continue;
    const next = records.changes.slice(index + 1).find((change) => change.orderId === block.orderId);
    if (next?.name !== "order.reopened") {
      unknown.push({ orderId: block.orderId, interval: [Date.parse(block.at), end], reason: "the end of an owner block is unknown" });
      continue;
    }
    const near = records.events.filter((event) => event.orderId === block.orderId &&
      Math.abs(Date.parse(event.at) - Date.parse(next.at)) <= SAME);
    const input = near[0];
    if (near.length === 1 && input!.kind === "input" && input!.delegated === null &&
        Date.parse(input!.at) >= Date.parse(next.at)) add(block.orderId, block.at, input!.at);
    else if (!(near.length === 1 && input!.kind === "input" && input!.delegated !== null &&
        Date.parse(input!.at) >= Date.parse(next.at)))
      unknown.push({ orderId: block.orderId, interval: [Date.parse(block.at), Date.parse(next.at) + SAME],
        reason: "the owner block's reopening evidence is ambiguous" });
  }
  for (const hold of records.holdIntervals) {
    if (hold.endKnown) add(hold.orderId, hold.startedAt, hold.endedAt);
    else unknown.push({ orderId: hold.orderId, interval: [Date.parse(hold.startedAt),
      Math.min(end, Date.parse(records.holdCoverage?.find((row) => row.orderId === hold.orderId)?.since ?? "") || end)],
      reason: "a hold's end is unknown" });
  }
  return coverage;
}

export function gapFlagsOf(orders: Records["orders"], attempts: Attempt[], gates: Records["gates"], from: number, to: number,
  ownerCoverage: { orderId: string; interval: Interval }[] = [],
  unknown: { orderId: string; interval: Interval; reason: string }[] = [],
  notices: { orderId: string; reason: string }[] = []) {
  const findings: { kind: "inter_task_gap"; orderId: string; taskId: string; role: string;
    durationSeconds: number; orderShare: number; remedy: string }[] = [];
  for (const order of orders) {
    const notice = (reason: string) => { if (!notices.some((row) => row.orderId === order.orderId && row.reason === reason))
      notices.push({ orderId: order.orderId, reason }); };
    const own = attempts.filter((a) => a.orderId === order.orderId && a.result !== "not_started");
    const start = Date.parse(order.createdAt);
    if (Number.isFinite(start) && start >= to) continue;
    if (order.state === "cancelled" && own.some((a) => a.stoppedBy === "cancel")) { notice("the cancellation time is uncertain"); continue; }
    const end = orderEnd(order, to);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) { notice("the order's time bounds are unknown or invalid"); continue; }
    const intervals: Interval[] = ownerCoverage.filter((row) => row.orderId === order.orderId).map((row) => row.interval);
    let uncertain = false;
    for (const row of [...own, ...gates.filter((g) => g.orderId === order.orderId)]) {
      const a = Date.parse(row.startedAt);
      const b = row.endedAt ? Date.parse(row.endedAt) : ("result" in row && row.result === "running" ? end : NaN);
      if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) { uncertain = true; break; }
      intervals.push([a, b]);
    }
    if (uncertain) { notice("an attempt or merge gate has unknown or invalid time bounds"); continue; }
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
    const measured = candidates.flatMap(({ task, interval: [a, b] }) => {
      const left = Math.max(a, countedUntil);
      countedUntil = Math.max(countedUntil, b);
      const affected = unknown.filter((row) => row.orderId === order.orderId && row.interval[0] < b && row.interval[1] > left);
      if (affected.length) { for (const row of affected) notice(row.reason); return []; }
      const busy = intervals.map(([x, y]): Interval => [Math.max(x, left), Math.min(y, b)]).filter(([x, y]) => y > x);
      return [{ task, duration: Math.max(0, b - left - covered(busy)) }];
    });
    const total = measured.reduce((sum, row) => sum + row.duration, 0);
    if (total / (end - start) <= 0.25) continue;
    for (const { task, duration } of measured) if (duration > 0 && task.start >= from && task.start < to) findings.push({ kind: "inter_task_gap",
      orderId: order.orderId, taskId: task.first.taskId, role: task.first.role, durationSeconds: duration / 1000,
      orderShare: total / (end - start), remedy: "Inspect the handoff to reduce the idle gap." });
  }
  return findings;
}

export function wasteText(findings: (ReturnType<typeof wasteFlagsOf>[number] | ReturnType<typeof gapFlagsOf>[number])[]): string[] {
  const count = (value: number | null) => value === null ? "not recorded" : value.toLocaleString("en-US");
  return ["", "Waste flags", ...findings.map((finding) => {
    if (finding.kind === "inter_task_gap") {
      return `  - ${finding.orderId}, task ${finding.taskId}, role ${finding.role}: ${finding.durationSeconds / 60} minutes inter-task idle, ${(finding.orderShare * 100).toFixed(2)}% of order floor time; ${finding.remedy}`;
    }
    const { usage, recordedTokens } = finding;
    const tokens = Object.entries(recordedTokens).map(([key, value]) => `${key}: ${count(value)}`).join(", ");
    const subtotal = usage.listPriceUsdByKind && Object.values(usage.listPriceUsdByKind).reduce((sum, value) => sum + value, 0);
    const price = usage.listPriceUsd !== null ? usdText(usage.listPriceUsd)
      : subtotal !== null ? `${usdText(subtotal)} (partial)` : "not recorded";
    return `  - ${finding.orderId}, task ${finding.taskId}, role ${finding.role}: ${finding.streakLength} consecutive attempts with no new commit; recorded tokens${finding.partialTokens ? " (partial)" : ""}: ${tokens}; missing token runs: ${usage.missingTokenRuns}, lower-bound runs: ${usage.lowerBoundRuns}; USD API list-price equivalent: ${price}; unpriced runs: ${usage.unpricedRuns}; ${finding.remedy}`;
  })];
}
