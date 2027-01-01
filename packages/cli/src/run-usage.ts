// What the runs behind features and work orders used, and its list price (ADR 0100, 0101). Workers, curator and foreman.
import type { TokenCounts } from "@churn/contracts";
import { partRuns, type PriceCard, priceOf, type RunTokens } from "./list-price.ts";
import type { Records } from "./timing.ts";

/** An attempt, or a curator or foreman run. */
export type Run = RunTokens & {
  runId: string;
  role: string;
  taskId?: string;
  orderId: string | null;
  requestId: string | null;
  startedAt: string;
  endedAt: string | null;
  modelCalls: number | null;
  refusedCalls: number | null;
  reasoningOutputTokens?: number | null;
  /** Of an attempt; NULL for a curator or foreman run. */
  result: string | null;
  outcome: string | null;
  /** Of an attempt: 1 where it resumed a session, 0 where it started cold. */
  resumed?: number | null;
  /** 1 where an attempt's tokens are the transcript's alone, so at least what it used (ADR 0103). */
  tokensLowerBound?: number | null;
  /** The cache lifetime that an attempt's launch asked for (ADR 0108). A curator or foreman run has none. */
  promptCacheTtl?: "5m" | "1h" | null;
};

type CacheWrites = Pick<
  Run,
  "promptCacheTtl" | "cacheCreationTokens" | "cacheCreation5mTokens" | "cacheCreation1hTokens"
>;

/**
 * A run's cache writes against the lifetime that its launch asked for, from the attempt's own counts alone. `unknown`
 * where those cannot tell, which is not `clean`.
 */
export function cacheLifetimeOf(run: CacheWrites): { is: "clean" | "unknown" } | { is: "wrong"; tokens: number } {
  const { promptCacheTtl, cacheCreationTokens: total, cacheCreation5mTokens: five, cacheCreation1hTokens: hour } = run;
  if (!promptCacheTtl) return { is: "unknown" };
  const opposite = (promptCacheTtl === "5m" ? hour : five) ?? 0;
  if (opposite > 0) return { is: "wrong", tokens: opposite };
  if (total === null || (five === null && hour === null)) return { is: "unknown" };
  return { is: (five ?? 0) + (hour ?? 0) >= total ? "clean" : "unknown" };
}

/** The runs known to have written at the wrong lifetime, and what they wrote at it. */
export function wrongLifetime(runs: CacheWrites[]) {
  const wrong = runs.map(cacheLifetimeOf).flatMap((found) => (found.is === "wrong" ? [found.tokens] : []));
  return { wrongLifetimeRuns: wrong.length, wrongLifetimeTokens: wrong.reduce((sum, tokens) => sum + tokens, 0) };
}

export function runsOf(records: Pick<Records, "attempts" | "piRuns">): Run[] {
  return [
    ...records.attempts.filter((a) => a.result !== "not_started")
      .map((a) => ({ ...a, runId: a.attemptId, requestId: null })),
    ...records.piRuns.map((run) => ({ ...run, role: run.kind, refusedCalls: null, result: null, outcome: null })),
  ];
}

/** The runs of the group's orders, and the curator runs of the requests whose first order the group holds. */
export function lifetimeRuns(group: Records["orders"], records: Records): Run[] {
  const orders = new Set(group.map((order) => order.orderId));
  // Another group may hold a later order of the same request.
  const requests = new Set(
    group.flatMap(({ orderId, requestId }) =>
      requestId !== null && records.orders.find((o) => o.requestId === requestId)!.orderId === orderId ? [requestId] : []),
  );
  return runsOf(records).filter((run) => (run.orderId !== null ? orders.has(run.orderId) : requests.has(run.requestId!)));
}

/** Sum recorded counters, retaining zero and leaving wholly missing readings absent. */
export function recordedSum(values: (number | null | undefined)[]): number | undefined {
  const recorded = values.flatMap((value) => value ?? []);
  return recorded.length ? recorded.reduce((sum, value) => sum + value, 0) : undefined;
}

/** Null is "not recorded": no run has tokens, or none can be priced. */
export function summarize(runs: Run[], card: PriceCard) {
  let tokens: TokenCounts | null = null;
  let byKind: TokenCounts | null = null;
  let unpricedRuns = 0;
  let missingTokenRuns = 0;
  let fiveMinuteRateRuns = 0;
  let oneHourRateRuns = 0;
  // The priced runs by how their model is known.
  const models = { recorded: 0, restored: 0, inferred: 0 };
  const missingPriceModels = new Set<string>();
  const add = (sum: TokenCounts | null, more: TokenCounts): TokenCounts => ({
    input: (sum?.input ?? 0) + more.input,
    cacheRead: (sum?.cacheRead ?? 0) + more.cacheRead,
    cacheCreation: (sum?.cacheCreation ?? 0) + more.cacheCreation,
    output: (sum?.output ?? 0) + more.output,
  });
  for (const run of runs) {
    const price = priceOf(run, card);
    if ("unpriced" in price && price.unpriced === "no tokens") missingTokenRuns++;
    else {
      tokens = add(tokens, {
        input: run.inputTokens!,
        cacheRead: run.cacheReadTokens!,
        cacheCreation: run.cacheCreationTokens!,
        output: run.outputTokens!,
      });
    }
    if ("usd" in price) {
      byKind = add(byKind, price.usd);
      if (price.fiveMinuteRate) fiveMinuteRateRuns++;
      if (price.oneHourRate) oneHourRateRuns++;
      models[run.modelSource ?? "recorded"]++;
    } else {
      unpricedRuns++;
      for (const part of partRuns(run)) {
        const why = priceOf(part, card);
        if ("unpriced" in why && (why.unpriced === "model not on the card" || why.unpriced === "no rate")) {
          missingPriceModels.add(part.model!);
        }
      }
    }
  }
  const reasoningOutput = recordedSum(runs.map((run) => run.reasoningOutputTokens));
  return {
    runs: runs.length,
    tokens: tokens && { ...tokens, ...(reasoningOutput !== undefined && { reasoningOutput }) },
    listPriceUsd: byKind && byKind.input + byKind.cacheRead + byKind.cacheCreation + byKind.output,
    listPriceUsdByKind: byKind,
    partial: byKind !== null && unpricedRuns > 0,
    unpricedRuns,
    missingTokenRuns,
    lowerBoundRuns: runs.filter((run) => run.tokensLowerBound === 1).length,
    missingModelRuns: runs.filter((run) => partRuns(run).some((part) => part.model === null)).length,
    fiveMinuteRateRuns,
    oneHourRateRuns,
    recordedModelRuns: models.recorded,
    restoredModelRuns: models.restored,
    inferredModelRuns: models.inferred,
    missingPriceModels: [...missingPriceModels].sort(),
  };
}

export const usdText = (usd: number) => `$${usd.toFixed(usd < 1 ? 4 : 2)}`;
