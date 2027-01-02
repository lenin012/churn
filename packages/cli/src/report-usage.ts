// The `usage` section of `churn report`: what the runs of the project used, and its list price (ADR 0101).
import { partRuns, type PriceCard } from "./list-price.ts";
import { type Run, summarize, usdText, wrongLifetime } from "./run-usage.ts";
import { minutes } from "./timing.ts";

export const BASIS = "API list-price equivalents, not a bill. An attempt counts every request in its session record, helpers " +
  "and subagents included; `lowerBoundRuns` counts those known only from the transcript, whose tokens are a lower " +
  "bound. `recordedModelRuns`, `restoredModelRuns` and `inferredModelRuns` say how the model of each priced run is " +
  "known, and `oneHourRateRuns` counts those with cache creation of unrecorded lifetime priced at the 1-hour rate. " +
  "Reasoning output is included in output and sums recorded counters only. Lead runs are not counted.";

/** What of one order's records says when its rework began. */
export interface OrderHistory {
  attempts: { orderId: string; result: string; outcome: string | null; endedAt: string | null }[];
  events: { orderId: string; kind: string; at: string }[];
}

/** When each order first had to be reworked: a review that asked for changes ended, or a merge failed. */
export function reworkStarts(histories: OrderHistory[]): Map<string, number> {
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

/** Null if any run has none, so that a part is not shown as the whole. */
const total = (values: (number | null)[]) =>
  values.every((value) => value !== null) ? values.reduce((sum, value) => sum + value, 0) : null;

function roleOf(runs: Run[], card: PriceCard) {
  const summary = summarize(runs, card);
  const refusals = runs.flatMap((run) => run.refusedCalls ?? []);
  const priced = summary.runs - summary.unpricedRuns;
  return {
    ...summary,
    tokens: summary.tokens && {
      input: summary.tokens.input,
      cacheRead: summary.tokens.cacheRead,
      cacheCreation: summary.tokens.cacheCreation,
      cacheCreation5m: total(runs.map((run) => run.cacheCreation5mTokens)),
      cacheCreation1h: total(runs.map((run) => run.cacheCreation1hTokens)),
      output: summary.tokens.output,
      ...(summary.tokens.reasoningOutput !== undefined && { reasoningOutput: summary.tokens.reasoningOutput }),
    },
    refusedCalls: refusals.length ? refusals.reduce((sum, value) => sum + value, 0) : null,
    missingRefusalRuns: runs.length - refusals.length,
    ...wrongLifetime(runs),
    perRun: {
      cacheCreation: mean(runs.map((run) => run.cacheCreationTokens)),
      cacheRead: mean(runs.map((run) => run.cacheReadTokens)),
      modelCalls: mean(runs.map((run) => run.modelCalls)),
      refusedCalls: mean(refusals),
      listPriceUsd: summary.listPriceUsd === null ? null : summary.listPriceUsd / priced,
      partial: summary.partial,
      unpricedRuns: summary.unpricedRuns,
    },
  };
}

const byName = <T>(runs: Run[], name: (run: Run) => string, of: (some: Run[]) => T) =>
  Object.fromEntries([...Map.groupBy(runs, name)].sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([key, some]) => [key, of(some)]));

/** A group that landed or was cancelled in the window, with every run of its lifetime. */
export interface SettledGroup {
  id: string;
  title: string;
  /** The order whose merge lands the group, else its first. */
  orderId: string;
  landed: boolean;
  /** Observed, else restored; NULL for a cancelled group, and where neither has a count. */
  changedLines: number | null;
  runs: Run[];
}

export interface LandingGroup {
  id: string;
  title: string;
  orderId: string;
  runs: Run[];
  firstPass: boolean | null;
  undated: boolean;
}

function landingEntries(groups: LandingGroup[], card: PriceCard) {
  return groups.map(({ runs, ...group }) => {
    const workers = runs.filter((run) => run.result !== null);
    const harnesses = new Set(workers.map((run) => run.harness));
    const harness = !workers.length || harnesses.has(null) || harnesses.has(undefined) ? "unclassified"
      : harnesses.size > 1 ? "mixed" : workers[0]!.harness!;
    return { ...group, harness, ...summarize(workers, card) };
  });
}

const TOKEN_KINDS = ["input", "cacheRead", "cacheCreation", "output"] as const;
const byKind = <T>(of: (kind: (typeof TOKEN_KINDS)[number]) => T) =>
  Object.fromEntries(TOKEN_KINDS.map((kind) => [kind, of(kind)]));

/** The median, as the midpoint of an even count, and the nearest-rank p90. */
function spread(values: number[]) {
  const sorted = values.toSorted((a, b) => a - b);
  const n = sorted.length;
  return n
    ? { median: (sorted[Math.floor((n - 1) / 2)]! + sorted[Math.floor(n / 2)]!) / 2, p90: sorted[Math.ceil((n * 9) / 10) - 1]! }
    : null;
}

function settledSection(groups: SettledGroup[], undatedGroups: number, card: PriceCard, landings: ReturnType<typeof landingEntries>) {
  const settled = groups.toSorted((a, b) => (a.id < b.id ? -1 : 1))
    .map((group) => ({ ...group, summary: summarize(group.runs, card) }));
  type Settled = (typeof settled)[number];
  const landed = settled.filter((group) => group.landed);
  const unlanded = settled.filter((group) => !group.landed);
  const summaryOf = (some: Settled[]) => summarize(some.flatMap((group) => group.runs), card);
  const perLine = (value: (group: Settled) => number | undefined) => {
    const counted = landed.flatMap((group) => {
      const of = value(group);
      return of !== undefined && group.changedLines !== null && group.changedLines > 0
        ? [{ of, lines: group.changedLines }]
        : [];
    });
    return counted.length
      ? counted.reduce((sum, { of }) => sum + of, 0) / counted.reduce((sum, { lines }) => sum + lines, 0)
      : null;
  };
  const counted = landed.some((group) => group.summary.tokens);
  const { partial, unpricedRuns, missingTokenRuns, lowerBoundRuns } = summaryOf(landed);
  return {
    undatedGroups,
    orders: settled.map(({ id, title, orderId, landed, changedLines, summary }) =>
      ({ id, title, orderId, landed, changedLines, ...summary })),
    landingsByHarness: Object.fromEntries([...Map.groupBy(landings.filter((entry) => !entry.undated), (entry) => entry.harness)]
      .sort(([a], [b]) => a.localeCompare(b))),
    landed: {
      groups: landed.length,
      listPriceUsd: spread(landed.flatMap((group) => group.summary.listPriceUsd ?? [])),
      tokens: counted ? byKind((kind) => spread(landed.flatMap((group) => group.summary.tokens?.[kind] ?? []))) : null,
      listPriceUsdPerChangedLine: perLine((group) => group.summary.listPriceUsd ?? undefined),
      tokensPerChangedLine: counted ? byKind((kind) => perLine((group) => group.summary.tokens?.[kind])) : null,
      missingLineGroups: landed.filter((group) => group.changedLines === null).length,
      partial,
      unpricedRuns,
      missingTokenRuns,
      lowerBoundRuns,
    },
    withoutLanding: { groups: unlanded.length, ...summaryOf(unlanded) },
    mostExpensive: settled.filter((group) => group.summary.listPriceUsd !== null)
      // The sort is stable, so ties stay in the order of their IDs.
      .sort((a, b) => b.summary.listPriceUsd! - a.summary.listPriceUsd!)
      .slice(0, 5)
      .map(({ id, title, orderId, changedLines, summary }) => ({
        id,
        title,
        orderId,
        listPriceUsd: summary.listPriceUsd,
        runs: summary.runs,
        changedLines,
        partial: summary.partial,
        unpricedRuns: summary.unpricedRuns,
        lowerBoundRuns: summary.lowerBoundRuns,
      })),
  };
}

export const runsInWindow = (runs: Run[], from: number, to: number) => runs.filter((run) =>
  run.endedAt !== null && Date.parse(run.endedAt) >= from && Date.parse(run.endedAt) < to);

/** What the runs that ended in the window `[from, to)` used. */
export function usageWindow(
  runs: Run[],
  starts: Map<string, number>,
  ordersLanded: number | null,
  restoredLandingTimes: number,
  from: number,
  to: number,
  card: PriceCard,
  landingGroups: LandingGroup[],
) {
  const ended = runsInWindow(runs, from, to);
  const summary = summarize(ended, card);
  const summaryOf = (some: Run[]) => summarize(some, card);
  // By model, a split run counts once in each model that it used, with that part's tokens and price.
  const parts = ended.flatMap((run) => partRuns(run).map((part) =>
    run.modelParts && run.modelParts.length > 1 ? { ...part, reasoningOutputTokens: null } : part));
  // Only an attempt has a result, and a harness of its own.
  const attempts = ended.filter((run) => run.result !== null);
  const landings = landingEntries(landingGroups, card);
  const names = [...new Set([...attempts.map((run) => run.harness ?? "unclassified"), ...landings.map((entry) => entry.harness)])].sort();
  return {
    ...summary,
    ordersLanded,
    restoredLandingTimes,
    listPriceUsdPerLanding: ordersLanded && summary.listPriceUsd !== null ? summary.listPriceUsd / ordersLanded : null,
    byRole: byName(ended, (run) => run.role, (some) => roleOf(some, card)),
    byModel: byName(parts.filter((run) => run.model !== null), (run) => run.model!, summaryOf),
    withoutModel: summaryOf(parts.filter((run) => run.model === null)),
    failedAttempts: summaryOf(attempts.filter((run) => run.result !== "reported" || run.outcome === "failed")),
    // A curator run has no order, so it is never rework.
    rework: summaryOf(ended.filter((run) =>
      run.orderId !== null && Date.parse(run.startedAt) > (starts.get(run.orderId) ?? Infinity))),
    byHarness: Object.fromEntries(names.map((name) => {
      const some = attempts.filter((run) => (run.harness ?? "unclassified") === name);
      const cohort = landings.filter((entry) => entry.harness === name);
      const dated = cohort.filter((entry) => !entry.undated);
      const passes = dated.flatMap((entry) => entry.firstPass === null ? [] : [entry.firstPass]);
      const prices = dated.flatMap((entry) => entry.listPriceUsd === null ? [] : [entry.listPriceUsd]);
      const refusals = some.flatMap((run) => run.refusedCalls === null ? [] : [run.refusedCalls]);
      return [name, {
        ...(name === "mixed" ? {} : { ...summaryOf(some),
        minutes: minutes(some.reduce((sum, run) => sum + Date.parse(run.endedAt!) - Date.parse(run.startedAt), 0)),
        coldRuns: some.filter((run) => run.resumed === 0).length,
        resumedRuns: some.filter((run) => run.resumed === 1).length,
        unclassifiedRuns: some.filter((run) => run.resumed !== 0 && run.resumed !== 1).length,
        runsByTask: Object.fromEntries([...Map.groupBy(some.filter((run) => run.taskId !== undefined), (run) => run.taskId!)]
          .sort(([a], [b]) => a.localeCompare(b)).map(([task, rows]) => [task, rows.length])),
        refusedCalls: refusals.length ? refusals.reduce((sum, value) => sum + value, 0) : null,
        missingRefusalRuns: some.length - refusals.length }),
        ordersLanded: cohort.some((entry) => entry.undated) ? null : dated.length,
        firstPassYield: passes.length ? Math.round(passes.filter(Boolean).length / passes.length * 10_000) / 10_000 : null,
        firstPassUnknownGroups: dated.length - passes.length,
        listPriceUsdPerLanding: cohort.some((entry) => entry.undated) ? null : mean(prices),
        partialPriceLandings: dated.filter((entry) => entry.partial).length,
        unpricedLandings: dated.length - prices.length,
        undatedGroups: cohort.length - dated.length,
      }];
    })),
  };
}

/** The runs that ended in the window `[from, to)`, and the orders that landed or were cancelled in it. */
export function usageSection(
  runs: Run[],
  starts: Map<string, number>,
  ordersLanded: number | null,
  restoredLandingTimes: number,
  from: number,
  to: number,
  card: PriceCard,
  settled: SettledGroup[],
  undatedGroups: number,
  landingGroups: LandingGroup[],
) {
  return {
    basis: BASIS,
    window: usageWindow(runs, starts, ordersLanded, restoredLandingTimes, from, to, card, landingGroups),
    settledOrders: settledSection(settled, undatedGroups, card, landingEntries(landingGroups, card)),
  };
}

/** One value as indented lines under its JSON name; dollars and averages are rounded here and nowhere else. */
function textOf(key: string, value: unknown, indent: string, dollars = false, label = ""): string[] {
  const inDollars = dollars || key.startsWith("listPriceUsd");
  if (value === null) return [`${indent}${key}: not recorded`];
  // A list holds names, or entries that are told apart by their `id`.
  if (Array.isArray(value)) {
    if (typeof value[0] !== "object") return [`${indent}${key}: ${value.join(", ") || "none"}`];
    return [`${indent}${key}:`, ...value.flatMap(({ id, ...rest }) => textOf(id, rest, `${indent}  `, inDollars))];
  }
  if (typeof value !== "object") {
    const shown = typeof value !== "number" ? value : inDollars ? usdText(value) : Math.round(value * 100) / 100;
    return [`${indent}${key}: ${shown}${label}`];
  }
  const { partial, unpricedRuns, partialPriceLandings, unpricedLandings } = value as {
    partial?: boolean; unpricedRuns?: number; partialPriceLandings?: number; unpricedLandings?: number;
  };
  const without = partial ? ` (partial: ${unpricedRuns} run${unpricedRuns === 1 ? "" : "s"} without a price)` : "";
  const landingLabel = partialPriceLandings || unpricedLandings
    ? ` (partial: ${partialPriceLandings} partially priced, ${unpricedLandings} unpriced landings)` : "";
  const inner = Object.entries(value).flatMap(([name, v]) =>
    textOf(name, v, `${indent}  `, inDollars, name.startsWith("listPriceUsd") && v !== null
      ? name === "listPriceUsdPerLanding" && partialPriceLandings !== undefined ? landingLabel : without : ""));
  return inner.length ? [`${indent}${key}:${label}`, ...inner] : [`${indent}${key}: none`];
}

export const usageText = (usage: ReturnType<typeof usageSection>): string[] =>
  ["", "Usage", ...Object.entries(usage).flatMap(([key, value]) => textOf(key, value, "  "))];

export const previousText = (
  { from, to, usage }: { from: string; to: string; usage: { window: ReturnType<typeof usageWindow> } },
): string[] =>
  ["", "Previous window", ...Object.entries({ from, to, ...usage }).flatMap(([key, value]) => textOf(key, value, "  "))];
