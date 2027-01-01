// `churn timing`: where the time of a feature or of a standalone work order went. It only reads.
import { openDbForReading, timingRecords } from "./db.ts";
import { bundledCard, configuredCard } from "./list-price.ts";
import { lifetimeRuns, recordedSum, summarize, usdText, wrongLifetime } from "./run-usage.ts";
import { mainCheckout } from "./start.ts";
import { dbDirs, firstOfEach } from "./state.ts";

export type Records = ReturnType<typeof timingRecords>;
type Orders = Records["orders"];
type Attempts = Records["attempts"];
export type Interval = [start: number, end: number];

export const minutes = (ms: number) => Math.round(ms / 6_000) / 10;

/** The length of what the intervals cover together. */
export function covered(intervals: Interval[]): number {
  let total = 0;
  let end = -Infinity;
  for (const [from, to] of intervals.toSorted((a, b) => a[0] - b[0])) {
    total += Math.max(0, to - Math.max(from, end));
    end = Math.max(end, to);
  }
  return total;
}

function peak(intervals: Interval[]): number {
  // At one instant, an end comes before a start.
  const edges = intervals.flatMap(([from, to]) => [[from, 1], [to, -1]] as const).toSorted((a, b) => a[0] - b[0] || a[1] - b[1]);
  let running = 0;
  return edges.reduce((most, [, step]) => Math.max(most, (running += step)), 0);
}

/** The tokens and refused calls of the attempts that have them, and how many do not. A recorded 0 is data. */
function usageOf(attempts: Attempts) {
  const counted = attempts.filter((a) => a.inputTokens !== null);
  const refusals = attempts.flatMap((a) => a.refusedCalls ?? []);
  const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
  const reasoningOutput = recordedSum(attempts.map((a) => a.reasoningOutputTokens));
  return {
    tokens: counted.length
      ? {
        input: sum(counted.map((a) => a.inputTokens!)),
        cacheRead: sum(counted.map((a) => a.cacheReadTokens!)),
        cacheCreation: sum(counted.map((a) => a.cacheCreationTokens!)),
        output: sum(counted.map((a) => a.outputTokens!)),
        ...(reasoningOutput !== undefined && { reasoningOutput }),
      }
      : null,
    refusedCalls: refusals.length ? sum(refusals) : null,
    missingTokenRuns: attempts.length - counted.length,
    missingRefusalRuns: attempts.length - refusals.length,
  };
}

function cacheReadShare(tokens: ReturnType<typeof usageOf>["tokens"]): number | null {
  const all = tokens ? tokens.input + tokens.cacheRead + tokens.cacheCreation : 0;
  return all ? Math.round((tokens!.cacheRead / all) * 1000) / 1000 : null;
}

/** The orders of each feature together, and each standalone order alone, keyed by the feature's or order's id. */
export const timingGroups = (orders: Orders) => Map.groupBy(orders, (order) => order.featureId ?? order.orderId);

/** The order whose merge lands the group: the one that lands a feature, or else the only order. */
export const finalLanding = (group: Orders) => (group[0]!.featureId ? group.find((order) => order.landing) : group[0]);

function startedAttempts(orders: Orders, records: Records): Attempts {
  const ids = new Set(orders.map((order) => order.orderId));
  return records.attempts.filter((a) => ids.has(a.orderId) && a.result !== "not_started");
}

/** The order whose merge landed the group on the default branch, once no order of it is open or blocked. */
export function defaultLandingOf(group: Orders) {
  const final = finalLanding(group);
  const done = !group.some((order) => order.state === "open" || order.state === "blocked");
  // A home patch lands nothing.
  return done && final?.state === "merged" && !final.homePatch ? final : undefined;
}

/**
 * The metrics of the landing: what it observed, else what `churn restore-landings` found (ADR 0112). Null is unknown,
 * and 0 and false are values.
 */
export function landingMetrics(landing: Orders[number] | undefined) {
  const firstPass = landing?.firstPass ?? landing?.restoredFirstPass ?? null;
  return {
    changedLines: landing?.landedLines ?? landing?.restoredLines ?? null,
    firstPass: firstPass === null ? null : Boolean(firstPass),
    restoredChangedLines: landing !== undefined && landing.landedLines === null && landing.restoredLines !== null,
    restoredFirstPass: landing !== undefined && landing.firstPass === null && landing.restoredFirstPass !== null,
  };
}

/** The title of a group: its feature's, or else its only order's. */
export const titleOf = (group: Orders) => group[0]!.featureTitle ?? group[0]!.title;

/** One feature, its slices and landing order counted together, or one standalone work order. */
export function measure(orders: Orders, records: Records, now: number, card = bundledCard()) {
  const [first] = orders;
  const ids = new Set(orders.map((order) => order.orderId));
  const states = new Set(orders.map((order) => order.state));
  const state = (["blocked", "open", "cancelled"] as const).find((s) => states.has(s)) ?? "merged";
  const started = Math.min(...orders.map((order) => Date.parse(order.createdAt)));
  const ended = state === "merged" || state === "cancelled"
    ? Math.max(...orders.map((order) => Date.parse(order.mergedAt ?? order.updatedAt)))
    : now;

  const attempts = startedAttempts(orders, records);
  const running = (a: Attempts[number]) => a.result === "running" && !a.endedAt;
  // None of an attempt that ended at an unknown time.
  const intervals = (some: Attempts) => some.filter((a) => a.endedAt || running(a)).map((a): Interval =>
    [Date.parse(a.startedAt), a.endedAt ? Date.parse(a.endedAt) : now]);
  const group = (some: Attempts) => ({
    runs: some.length,
    minutes: minutes(intervals(some).reduce((total, [from, to]) => total + to - from, 0)),
    usage: usageOf(some),
  });
  const unfinished = (some: Attempts) => ({
    running: some.filter(running).length,
    unmeasured: some.length - intervals(some).length,
  });
  const byStart = (some: Attempts) => ({
    cold: group(some.filter((a) => a.resumed === 0)),
    resumed: group(some.filter((a) => a.resumed === 1)),
  });
  const roles = Object.fromEntries([...Map.groupBy(attempts, (a) => a.role)].map(([name, some]) => {
    const sessions = some.map((a) => a.sessionId);
    return [name, {
      ...group(some),
      ...wrongLifetime(some),
      // Null sessions: some attempt ran before its session was recorded.
      sessions: sessions.includes(null) ? null : new Set(sessions).size,
      ...unfinished(some),
      // The database stores a role's name but not its kind, so the split goes by the name.
      ...(name === "implementer" ? byStart(some) : {}),
    }];
  }));
  // Only with Codex, so that the timing of Claude alone stays as it was.
  const harnesses = attempts.some((a) => a.harness === "codex")
    ? Object.fromEntries([...Map.groupBy(attempts, (a) => a.harness ?? "unclassified")].map(([name, some]) => [name, {
      ...group(some),
      ...unfinished(some),
      ...byStart(some),
      unclassifiedRuns: some.filter((a) => a.resumed !== 0 && a.resumed !== 1).length,
    }]))
    : undefined;
  const workers = intervals(attempts);
  const usage = usageOf(attempts);

  const gates = records.gates.filter((gate) => ids.has(gate.orderId)).map((gate): Interval =>
    [Date.parse(gate.startedAt), Date.parse(gate.endedAt)]);
  const busy = [...workers, ...gates].map(([from, to]): Interval => [Math.max(from, started), Math.min(to, ended)]);
  const { changedLines, firstPass } = landingMetrics(defaultLandingOf(orders));

  return {
    id: first!.featureId ?? first!.orderId,
    kind: first!.featureId ? "feature" : "order",
    title: titleOf(orders),
    orders: orders.map((order) => order.orderId),
    state,
    floorMinutes: minutes(ended - started),
    roles,
    ...(harnesses && { harnesses }),
    handoffMinutes: minutes(Math.max(0, ended - started - covered(busy.filter(([from, to]) => to > from)))),
    // Null is "not recorded" of what has merged, and "none yet" of the rest.
    gateMinutes: gates.length ? minutes(covered(gates)) : null,
    peakWorkers: peak(workers),
    changedLines,
    firstPass,
    usage: { ...usage, cacheReadShare: cacheReadShare(usage.tokens) },
    // Unlike `usage`, with the curator and foreman runs.
    lifetime: summarize(lifetimeRuns(orders, records), card),
  };
}

/** Each attempt of the group and its recorded tokens. A null lifetime is not recorded, which is not zero. */
const attemptsOf = (orders: Orders, records: Records) =>
  startedAttempts(orders, records).map((a) => ({
    id: a.attemptId,
    role: a.role,
    tokens: a.inputTokens === null ? null : {
      input: a.inputTokens,
      cacheRead: a.cacheReadTokens!,
      cacheCreation: a.cacheCreationTokens!,
      cacheCreation5m: a.cacheCreation5mTokens,
      cacheCreation1h: a.cacheCreation1hTokens,
      output: a.outputTokens!,
      ...(a.reasoningOutputTokens !== null && { reasoningOutput: a.reasoningOutputTokens }),
    },
  }));

/** `attempts` is there only when one feature or order is named. */
type Timing = ReturnType<typeof measure> & { attempts?: ReturnType<typeof attemptsOf> };

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

const partial = (missing: number, what = "data") =>
  missing ? ` (partial: ${count(missing, "run")} without ${what})` : "";

const tokensText = (tokens: ReturnType<typeof usageOf>["tokens"], missing: number) =>
  tokens
    ? `${tokens.input} fresh input + ${tokens.cacheRead} cache read + ${tokens.cacheCreation} cache creation + ` +
      `${tokens.output} output tokens${tokens.reasoningOutput !== undefined
        ? ` (${tokens.reasoningOutput} recorded reasoning output, included in output)` : ""}${partial(missing)}`
    : "tokens unavailable";

function usageText({ tokens, refusedCalls, missingTokenRuns, missingRefusalRuns }: ReturnType<typeof usageOf>): string {
  return [
    tokensText(tokens, missingTokenRuns),
    refusedCalls !== null
      ? `${count(refusedCalls, "refused call")}${partial(missingRefusalRuns)}`
      : "refused calls unavailable",
  ].join("; ");
}

function priceText(t: Timing["lifetime"]): string {
  return [
    t.listPriceUsd !== null
      ? `${usdText(t.listPriceUsd)}${t.partial ? partial(t.unpricedRuns, "a price") : ""}`
      : "not recorded",
    ...(t.missingPriceModels.length ? [`no price for ${t.missingPriceModels.join(", ")}`] : []),
    ...(t.listPriceUsd !== null
      ? [`models: ${t.recordedModelRuns} recorded, ${t.restoredModelRuns} restored, ${t.inferredModelRuns} inferred`]
      : []),
    ...(t.fiveMinuteRateRuns
      ? [`${count(t.fiveMinuteRateRuns, "run")} with cache creation priced at the 5-minute rate`]
      : []),
    ...(t.oneHourRateRuns
      ? [`${count(t.oneHourRateRuns, "run")} with cache creation priced at the 1-hour rate`]
      : []),
    "API list-price equivalent, not a bill",
  ].join("; ");
}

function attemptText({ id, role, tokens }: ReturnType<typeof attemptsOf>[number]): string {
  if (!tokens) return `    ${id}  ${role}; tokens not recorded`;
  const lifetime = (created: number | null) => created ?? "not recorded";
  return `    ${id}  ${role}; ${tokensText(tokens, 0)}; cache creation: ` +
    `${lifetime(tokens.cacheCreation5m)} for 5 minutes, ${lifetime(tokens.cacheCreation1h)} for 1 hour` +
    (tokens.reasoningOutput === undefined ? "; reasoning output not recorded" : "");
}

function text(t: Timing): string {
  const merged = t.state === "merged";
  const soFar = t.state === "open" || t.state === "blocked" ? " so far" : "";
  const row = (name: string, value: string) => `  ${name.padEnd(16)}${value}`;
  const sub = (label: string, value: string) => `    ${label.padEnd(14)}${value}`;
  type Role = Timing["roles"][string];
  type Part = NonNullable<Role["cold"]>;
  const runsText = (some: Pick<Role, "minutes" | "runs" | "running" | "unmeasured">, sessions: number | null = null) => [
    `${some.minutes} min in ${count(some.runs, "run")}`,
    ...(sessions === null ? [] : [count(sessions, "session")]),
    ...(some.running ? [`${some.running} still running`] : []),
    ...(some.unmeasured ? [`${some.unmeasured} of unknown length`] : []),
  ].join(", ");
  const startLines = (runs: number, cold: Part, resumed: Part) => {
    const lines = ([["cold", cold], ["resumed", resumed]] as const).map(([label, some]) => sub(label, some.runs
      ? `${some.minutes} min in ${count(some.runs, "run")}; ${usageText(some.usage)}`
      : "no runs"));
    const unclassified = runs - cold.runs - resumed.runs;
    if (unclassified) lines.push(sub("unclassified", `${count(unclassified, "run")}, cold or resumed not recorded`));
    return lines;
  };
  return [
    `${t.title}  (${t.kind === "feature" ? "feature" : "work order"} ${t.id}), ${t.state}`,
    row("floor time", `${t.floorMinutes} min${soFar}`),
    ...Object.entries(t.roles).flatMap(([name, role]) => [
      row(name, runsText(role, role.sessions)),
      sub("usage", usageText(role.usage)),
      sub("cache writes",
        `${count(role.wrongLifetimeRuns, "run")} with ${count(role.wrongLifetimeTokens, "token")} at the wrong lifetime`),
      ...(role.cold && role.resumed ? startLines(role.runs, role.cold, role.resumed) : []),
    ]),
    ...Object.entries(t.harnesses ?? {}).flatMap(([name, harness]) => [
      row(`on ${name}`, runsText(harness)),
      sub("usage", usageText(harness.usage)),
      ...startLines(harness.runs, harness.cold, harness.resumed),
    ]),
    row("handoffs", `${t.handoffMinutes} min${soFar}${merged && t.gateMinutes === null ? ", final gate included" : ""}`),
    row("final gate", t.gateMinutes !== null ? `${t.gateMinutes} min` : merged ? "unavailable: not recorded" : "none yet"),
    row("peak workers", String(t.peakWorkers)),
    row("changed lines", t.changedLines !== null ? String(t.changedLines) : merged ? "unavailable" : "not landed"),
    row("first pass", t.firstPass !== null ? (t.firstPass ? "yes" : "no") : merged ? "unavailable" : "not landed"),
    row("usage", usageText(t.usage)),
    row("cache reads", t.usage.cacheReadShare !== null
      ? `${(t.usage.cacheReadShare * 100).toFixed(1)} % of input tokens`
      : "share unavailable"),
    row("lifetime", `${count(t.lifetime.runs, "run")} with intake and foreman; ` +
      tokensText(t.lifetime.tokens, t.lifetime.missingTokenRuns) +
      (t.lifetime.lowerBoundRuns ? `; ${count(t.lifetime.lowerBoundRuns, "run")} with lower-bound tokens` : "")),
    row("list price", priceText(t.lifetime)),
    ...(t.attempts ? ["  attempts", ...t.attempts.map(attemptText)] : []),
  ].join("\n");
}

/** Without `id`, every feature and standalone order of the current project. With it, the one that it names or is in. */
export async function timing(id: string | undefined, json = false): Promise<void> {
  const repo = id === undefined ? mainCheckout(process.cwd()) : undefined;
  const card = await configuredCard();
  const now = Date.now();
  const found = dbDirs().flatMap((paths): Timing[] => {
    const db = openDbForReading(paths.db);
    try {
      const records = timingRecords(db);
      const orders = records.orders.filter((order) => repo === undefined || order.repo === repo);
      return [...timingGroups(orders)]
        .filter(([key, group]) => id === undefined || key === id || group.some((order) => order.orderId === id))
        .map(([, group]) => ({
          ...measure(group, records, now, card),
          ...(id !== undefined && { attempts: attemptsOf(group, records) }),
        }));
    } finally {
      db.close();
    }
  });
  const timings = firstOfEach(found, (t) => t.id);
  if (id !== undefined && !timings.length) throw new Error(`no feature or work order ${id}`);
  console.log(json ? JSON.stringify({ timings }) : timings.map(text).join("\n\n"));
}
