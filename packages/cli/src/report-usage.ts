// The `usage` section of `churn report`: what the runs of the project used, and its list price (ADR 0101).
import type { PriceCard } from "./list-price.ts";
import { type Run, summarize, usdText } from "./run-usage.ts";

const BASIS = "API list-price equivalents, not a bill; subagents and lead runs are not counted.";

/** What of one order's records says when its rework began. */
export interface OrderHistory {
  attempts: { orderId: string; result: string; outcome: string | null; endedAt: string | null }[];
  events: { orderId: string; kind: string; at: string }[];
}

/** When each order first had to be reworked: a review that asked for changes ended, or a merge failed. */
function reworkStarts(histories: OrderHistory[]): Map<string, number> {
  const starts = new Map<string, number>();
  const note = (orderId: string, at: string) =>
    starts.set(orderId, Math.min(starts.get(orderId) ?? Infinity, Date.parse(at)));
  for (const { attempts, events } of histories) {
    for (const a of attempts) {
      if (a.result === "reported" && a.outcome === "changes_requested" && a.endedAt) note(a.orderId, a.endedAt);
    }
    for (const event of events) if (event.kind === "merge_failed") note(event.orderId, event.at);
  }
  return starts;
}

const mean = (values: (number | null)[]) => {
  const known = values.filter((value) => value !== null);
  return known.length ? known.reduce((sum, value) => sum + value, 0) / known.length : null;
};

function roleOf(runs: Run[], card: PriceCard) {
  const summary = summarize(runs, card);
  const refusals = runs.flatMap((run) => run.refusedCalls ?? []);
  const priced = summary.runs - summary.unpricedRuns;
  return {
    ...summary,
    refusedCalls: refusals.length ? refusals.reduce((sum, value) => sum + value, 0) : null,
    missingRefusalRuns: runs.length - refusals.length,
    perRun: {
      cacheCreation: mean(runs.map((run) => run.cacheCreationTokens)),
      cacheRead: mean(runs.map((run) => run.cacheReadTokens)),
      modelCalls: mean(runs.map((run) => run.modelCalls)),
      refusedCalls: mean(refusals),
      listPriceUsd: summary.listPriceUsd === null ? null : summary.listPriceUsd / priced,
    },
  };
}

const byName = <T>(runs: Run[], name: (run: Run) => string, of: (some: Run[]) => T) =>
  Object.fromEntries([...Map.groupBy(runs, name)].sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([key, some]) => [key, of(some)]));

/** The runs that ended in the window `[from, to)`, and the orders that landed in it. */
export function usageSection(
  runs: Run[],
  histories: OrderHistory[],
  ordersLanded: number | null,
  from: number,
  to: number,
  card: PriceCard,
) {
  const ended = runs.filter((run) =>
    run.endedAt !== null && Date.parse(run.endedAt) >= from && Date.parse(run.endedAt) < to);
  const starts = reworkStarts(histories);
  const summary = summarize(ended, card);
  const summaryOf = (some: Run[]) => summarize(some, card);
  return {
    basis: BASIS,
    window: {
      ...summary,
      ordersLanded,
      listPriceUsdPerLanding: ordersLanded && summary.listPriceUsd !== null ? summary.listPriceUsd / ordersLanded : null,
      byRole: byName(ended, (run) => run.role, (some) => roleOf(some, card)),
      byModel: byName(ended.filter((run) => run.model !== null), (run) => run.model!, summaryOf),
      withoutModel: summaryOf(ended.filter((run) => run.model === null)),
      // Only an attempt has a result.
      failedAttempts: summaryOf(ended.filter((run) =>
        run.result !== null && (run.result !== "reported" || run.outcome === "failed"))),
      // A curator run has no order, so it is never rework.
      rework: summaryOf(ended.filter((run) =>
        run.orderId !== null && Date.parse(run.startedAt) > (starts.get(run.orderId) ?? Infinity))),
    },
  };
}

/** One value as indented lines under its JSON name; dollars are rounded here and nowhere else. */
function textOf(key: string, value: unknown, indent: string, dollars = false, label = ""): string[] {
  const inDollars = dollars || key.startsWith("listPriceUsd");
  if (value === null) return [`${indent}${key}: not recorded`];
  if (Array.isArray(value)) return [`${indent}${key}: ${value.join(", ") || "none"}`];
  if (typeof value !== "object") {
    const shown = inDollars && typeof value === "number" ? usdText(value) : String(value);
    return [`${indent}${key}: ${shown}${label}`];
  }
  const { partial, unpricedRuns } = value as { partial?: boolean; unpricedRuns?: number };
  const without = partial ? ` (partial: ${unpricedRuns} run${unpricedRuns === 1 ? "" : "s"} without a price)` : "";
  const inner = Object.entries(value).flatMap(([name, v]) =>
    textOf(name, v, `${indent}  `, inDollars, name.startsWith("listPriceUsd") && v !== null ? without : ""));
  return inner.length ? [`${indent}${key}:${label}`, ...inner] : [`${indent}${key}: none`];
}

export const usageText = (usage: ReturnType<typeof usageSection>): string[] =>
  ["", "Usage", ...Object.entries(usage).flatMap(([key, value]) => textOf(key, value, "  "))];
