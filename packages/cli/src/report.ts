// `churn report`: what one project produced in a window of time. It only reads.
import { driverSessionsOf, hasRecords, migrations, openAsIs, openDbForReading, readSnapshot, reportRecords, SchemaMismatch } from "./db.ts";
import { SAME } from "./landing-first-pass.ts";
import { bundledCard, configuredCard } from "./list-price.ts";
import { priceChangeOf, priceChangeText } from "./report-price-change.ts";
import { previousText, reworkStarts, usageSection, usageText, usageWindow } from "./report-usage.ts";
import { driverSection, driverText } from "./report-driver.ts";
import { feedbackIn, feedbackText } from "./report-feedback.ts";
import { gapFlagsOf, ownerCoverageOf, recordedLaunch, wasteFlagsOf, wasteText } from "./report-waste.ts";
import { lifetimeRuns, runsOf } from "./run-usage.ts";
import { mainCheckout } from "./start.ts";
import { dbDirs, firstOfEach } from "./state.ts";
import { TOO_LARGE } from "./review.ts";
import {
  covered, defaultLandingOf, finalLanding, type Interval, landingMetrics, timingGroups, titleOf,
} from "./timing.ts";

type Records = ReturnType<typeof reportRecords>;
type Group = ReturnType<typeof recordsIn>["groups"][number];
const gapNotices = Symbol("gap notices");

const DAY = 86_400_000;
const ms = (at: string) => Date.parse(at);
const rounded = (share: number) => Math.round(share * 10_000) / 10_000;
const tally = (values: string[]) =>
  Object.fromEntries([...Map.groupBy(values, (value) => value)].map(([value, all]) => [value, all.length]));

const KINDS = ["wrong-behavior", "missing-test", "weakened-check", "outside-plan", "other"];

/** The kind of each finding line of a review report that records a required finding with a known kind (ADR 0096). */
export function requiredKinds(summary: string): string[] {
  const lines = summary.matchAll(/^[-+#\d.)*_` \t]*(?:new[*_` \t:]*)?[Rr]equired[*_` \t:]*\[([a-z-]+)\]/gm);
  return [...lines].map((line) => line[1]!).filter((kind) => KINDS.includes(kind));
}

/**
 * The groups, full runs and runs of the repository in one database; none, at any schema version, if it has no records
 * there. A database that is not asked stays as it is.
 */
function recordsIn(path: string, repo: string) {
  try {
    const asIs = openAsIs(path);
    try {
      const table = asIs.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'driver_sessions'").get();
      if (!hasRecords(asIs, repo) && !(table && asIs.prepare("SELECT 1 FROM driver_sessions WHERE repo = ? LIMIT 1").get(repo)) &&
          !(asIs.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'codex_driver_sessions'").get() &&
            asIs.prepare("SELECT 1 FROM codex_driver_sessions WHERE repo = ? LIMIT 1").get(repo))) {
        return { groups: [], fullRuns: [], runs: [], sessions: [], feedback: [], orders: [], attempts: [], attemptArtifacts: [] };
      }
    } finally {
      asIs.close();
    }
    let db;
    try {
      db = openDbForReading(path);
    } catch (error) {
      if (!(error instanceof SchemaMismatch) || error.version !== migrations.length - 1) throw error;
      db = openAsIs(path);
    }
    try {
      const { records, sessions } = readSnapshot(db, () => ({ records: reportRecords(db, repo), sessions: driverSessionsOf(db, repo) }));
      const groups = [...timingGroups(records.orders)].map(([key, orders]) => {
        const ids = new Set(orders.map((order) => order.orderId));
        const own = <T extends { orderId: string }>(rows: T[]) => rows.filter((row) => ids.has(row.orderId));
        return {
          key,
          orders,
          attempts: own(records.attempts),
          gates: own(records.gates),
          reviewReports: own(records.reviewReports),
          changes: own(records.changes),
          events: own(records.events),
          ownerGates: own(records.ownerGates),
          started: new Set(records.startedAttempts),
          runs: lifetimeRuns(orders, records),
        };
      });
      return { groups, fullRuns: records.fullRuns, runs: runsOf(records), sessions, feedback: records.feedback,
        orders: records.orders, attempts: records.attempts, attemptArtifacts: records.attemptArtifacts,
        holdCoverage: records.holdCoverage, holdIntervals: records.holdIntervals };
    } finally {
      db.close();
    }
  } catch (error) {
    const { message } = error as Error;
    throw new Error(message.includes(path) ? message : `cannot read ${path}: ${message}`);
  }
}

/** Whether the group was cancelled in the window; null when the time of the cancellation cannot tell. */
function cancelledIn(orders: Records["orders"], attempts: Records["attempts"], from: number, to: number): boolean | null {
  const cancelled = orders.filter((order) => order.state === "cancelled");
  if (!cancelled.length) return false;
  const last = cancelled.reduce((a, b) => (Date.parse(b.updatedAt) > Date.parse(a.updatedAt) ? b : a));
  const latest = Date.parse(last.updatedAt);
  // A stopped attempt that settles later moves `updatedAt`, so the cancel is only known to follow its start.
  const starts = attempts.filter((a) => a.orderId === last.orderId && a.stoppedBy === "cancel")
    .map((a) => Date.parse(a.startedAt));
  const earliest = starts.length ? Math.max(...starts) : latest;
  if (latest < from || earliest >= to) return false;
  return earliest >= from && latest < to ? true : null;
}

/** The waits for the owner; null when the records do not show when each one ended, or may lack one. */
function ownerWaits({ attempts, started, changes, events, ownerGates }: Group): Interval[] | null {
  // An attempt from before the outbox: blocks of that time are not recorded.
  if (attempts.some((a) => !started.has(a.attemptId))) return null;
  const waits: Interval[] = [];
  for (const gate of ownerGates) {
    if (gate.answeredAt === null) return null;
    waits.push([ms(gate.openedAt), ms(gate.answeredAt)]);
  }
  for (const [index, block] of changes.entries()) {
    if (block.name !== "order.blocked") continue;
    const next = changes.slice(index + 1).find((change) => change.orderId === block.orderId);
    if (next?.name !== "order.reopened") return null;
    const near = events.filter((e) => e.orderId === block.orderId && Math.abs(ms(e.at) - ms(next.at)) <= SAME);
    const [input] = near;
    // A reopening writes its input after its outbox row. A failed merge means the owner ran the merge, at no kept time.
    if (near.length !== 1 || input!.kind !== "input" || ms(input!.at) < ms(next.at)) return null;
    if (input!.delegated === null) waits.push([ms(block.at), ms(input!.at)]);
  }
  return waits;
}

/** What the landed group adds to the measures; each time is what it covers from `start` to `end`. */
function measuresOf(group: Group, orderId: string, start: number, end: number) {
  const within = (intervals: Interval[]) => covered(intervals
    .map(([a, b]): Interval => [Math.max(a, start), Math.min(b, end)]).filter(([a, b]) => b > a));
  const ran = group.attempts.filter((a) => a.result !== "not_started");
  const roles = new Map([...Map.groupBy(ran, (a) => a.role)].map(([role, some]) => [
    role,
    some.some((a) => !a.endedAt && ms(a.startedAt) < end)
      ? null
      : within(some.flatMap((a): Interval[] => (a.endedAt ? [[ms(a.startedAt), ms(a.endedAt)]] : []))),
  ]));
  const waits = ownerWaits(group);
  const reviews = group.attempts.filter((a) =>
    a.result === "reported" && (a.outcome === "changes_requested" || a.outcome === TOO_LARGE)).length;
  return {
    orderId,
    roles,
    gate: group.gates.length ? within(group.gates.map((g): Interval => [ms(g.startedAt), ms(g.endedAt)])) : null,
    waiting: waits && within(waits),
    reviews,
  };
}

/**
 * The orders blocked now, and the kinds of the blocks begun in the window. A block's kind is kept only while it is the
 * present one, so an older block has a known kind only if an owner gate opened with it.
 */
function blocksOf({ orders, changes, ownerGates }: Group, from: number, to: number) {
  const blockedNow: { orderId: string; kind: string | null; ageSeconds: number | null }[] = [];
  const kinds: (string | null)[] = [];
  for (const order of orders) {
    const gates = ownerGates.filter((gate) => gate.orderId === order.orderId);
    const own = changes.filter((change) => change.orderId === order.orderId && change.name !== "order.merged");
    const last = own.at(-1);
    const present = order.state === "blocked" && last?.name === "order.blocked" ? last : undefined;
    const unanswered = gates.length > 0 && gates.at(-1)!.answeredAt === null;
    const recorded = unanswered ? "owner_gate" : (order.blockCause ?? order.ownerActionKind);
    if (order.state === "blocked") {
      const ageSeconds = present ? Math.max(0, to - ms(present.at)) / 1000 : null;
      blockedNow.push({ orderId: order.orderId, kind: recorded, ageSeconds });
    }
    for (const block of own) {
      if (block.name !== "order.blocked" || ms(block.at) < from || ms(block.at) >= to) continue;
      if (gates.some((gate) => Math.abs(ms(gate.openedAt) - ms(block.at)) <= SAME)) kinds.push("owner_gate");
      // A later update of the order may have replaced the kind.
      else kinds.push(block === present && Math.abs(ms(order.updatedAt) - ms(block.at)) <= SAME ? recorded : null);
    }
  }
  return { blockedNow, kinds };
}

const restoredIn = (groups: { restored: boolean }[]) => groups.filter((group) => group.restored).length;

/** The group's final landing, and whether it is in the window `[from, to)` or, undated, may be. */
function landingIn(orders: Records["orders"], from: number, to: number) {
  const open = orders.some((order) => order.state === "open" || order.state === "blocked");
  const final = finalLanding(orders);
  const merged = !open && final?.state === "merged";
  const landing = defaultLandingOf(orders);
  // An observed time wins over a restored one (ADR 0110).
  const time = landing?.mergedAt ?? landing?.restoredLandedAt;
  const at = time ? Date.parse(time) : undefined;
  const inWindow = at !== undefined && at >= from && at < to;
  return {
    open,
    final,
    merged,
    landing,
    at,
    inWindow,
    /** In the window by its restored time alone. */
    restored: inWindow && !landing!.mergedAt,
    undated: landing !== undefined && at === undefined && Date.parse(landing.updatedAt) >= from,
  };
}

function closureOf(group: Group, from: number, to: number) {
  const { orders } = group;
  const attempts = group.attempts.filter((a) => a.result !== "not_started");
  const inWindow = (at: string) => ms(at) >= from && ms(at) < to;
  const { open, final, merged, landing, at, ...found } = landingIn(orders, from, to);
  let landed: (ReturnType<typeof measuresOf> & ReturnType<typeof landingMetrics> & { leadMs: number | null }) | undefined;
  if (landing && at !== undefined && found.inWindow) {
    const handedIn = landing.requestId === null ? landing.createdAt : landing.handedInAt;
    const lead = handedIn === null ? NaN : at - Date.parse(handedIn);
    landed = {
      // An unknown lead leaves every share unknown, whatever its start is taken to be.
      ...measuresOf(group, landing.orderId, lead >= 0 ? at - lead : at, at),
      ...landingMetrics(landing),
      leadMs: lead >= 0 ? lead : null,
    };
  }
  return {
    id: group.key,
    title: titleOf(orders),
    orderId: (final ?? orders[0]!).orderId,
    runs: group.runs,
    lane: (final ?? orders[0]!).lane,
    open,
    landed,
    undated: found.undated,
    restored: found.restored,
    cancelled: open || merged ? false : cancelledIn(orders, attempts, from, to),
    failures: group.events.filter((e) => e.kind === "merge_failed" && inWindow(e.at)).map((e) => String(e.cause)),
    results: group.attempts.filter((a) => a.endedAt && inWindow(a.endedAt)).map((a) => a.result),
    blocks: blocksOf(group, from, to),
    reviewKinds: group.reviewReports.filter((review) => inWindow(review.endedAt))
      .map((review) => requiredKinds(review.summary ?? "")),
  };
}

function summaryOf(groups: ReturnType<typeof closureOf>[]) {
  // A landing at an unknown time may belong to the window, and a total without it would be of a part.
  const undated = groups.some((group) => group.undated);
  const landed = groups.flatMap((group) => group.landed ?? []);
  const lines = landed.map((group) => group.changedLines);
  const known = !undated && landed.length > 0 && landed.every((group) => group.leadMs !== null);
  const leads = known ? landed.map((group) => group.leadMs! / 1000).toSorted((a, b) => a - b) : [];
  const n = leads.length;
  const total = leads.reduce((sum, seconds) => sum + seconds * 1000, 0);
  const share = (times: (number | null)[]) =>
    total && !times.includes(null) ? rounded(times.reduce<number>((sum, time) => sum + time!, 0) / total) : null;
  const roles = [...new Set(landed.flatMap((group) => [...group.roles.keys()]))].sort();
  const passes = landed.flatMap((group) => group.firstPass ?? []);
  const results = groups.flatMap((group) => group.results);
  const reviews = groups.flatMap((group) => group.reviewKinds);
  const required = reviews.flat();
  const kinds = groups.flatMap((group) => group.blocks.kinds);
  const topKinds = Object.entries(tally(kinds.filter((kind) => kind !== null)))
    .sort(([a, m], [b, n]) => n - m || (a < b ? -1 : 1))
    .slice(0, 5)
    .map(([kind, count]) => ({ kind, count }));
  return {
    output: {
      landed: undated ? null : landed.length,
      cancelled: groups.some((group) => group.cancelled === null) ? null : groups.filter((group) => group.cancelled).length,
      openNow: groups.filter((group) => group.open).length,
      changedLines: undated || lines.includes(null) ? null : lines.reduce<number>((sum, value) => sum + value!, 0),
    },
    leadTime: {
      medianSeconds: n ? (leads[Math.floor((n - 1) / 2)]! + leads[Math.floor(n / 2)]!) / 2 : null,
      p90Seconds: n ? leads[Math.ceil((n * 9) / 10) - 1]! : null,
    },
    timeShares: {
      // A group without the role adds no time to it.
      workersByRole: Object.fromEntries(roles.map((role) =>
        [role, share(landed.map((group) => (group.roles.has(role) ? group.roles.get(role)! : 0)))])),
      mergeGate: share(landed.map((group) => group.gate)),
      waitingForOwner: share(landed.map((group) => group.waiting)),
      // Queue reasons are ambiguous, a new hold replaces the last, and ended dependencies are deleted.
      waitingForWorker: null,
      waitingForOrder: null,
      held: null,
    },
    // Of the known results of the landings dated into the window.
    firstPassYield: passes.length ? rounded(passes.filter(Boolean).length / passes.length) : null,
    firstPassUnknownGroups: landed.length - passes.length,
    restoredFirstPassGroups: landed.filter((group) => group.restoredFirstPass).length,
    restoredChangedLinesGroups: landed.filter((group) => group.restoredChangedLines).length,
    rework: {
      reviewChangesByOrder: landed.map(({ orderId, reviews }) => ({ orderId, count: reviews })),
      requiredFindingsByKind: reviews.length && !required.length ? null : tally(required),
      reviewsWithoutRecordedKinds: reviews.filter((found) => !found.length).length,
      mergeFailuresByCause: tally(groups.flatMap((group) => group.failures)),
      attemptsByResult: tally(results),
      abnormalAttemptsByResult: tally(results.filter((result) => result !== "reported")),
    },
    ownerBlocks: {
      topKinds,
      unknownKindCount: kinds.filter((kind) => kind === null).length,
      blockedNow: groups.flatMap((group) => group.blocks.blockedNow),
    },
  };
}

/**
 * The report of the repository for the window `[from, to)`, in ms. `previous` adds the usage of the window of the same
 * length that ends at `from`.
 */
export function reportOf(repo: string, from: number, to: number, card = bundledCard(), previous = false) {
  // A killed `move-state` leaves copies.
  const found = dbDirs().map(({ db }) => recordsIn(db, repo));
  return assembleReport(repo, from, to, found, card, previous);
}

export function assembleReport(repo: string, from: number, to: number, found: ReturnType<typeof recordsIn>[], card = bundledCard(), previous = false) {
  const orders = firstOfEach(found.flatMap((records) => records.orders ?? records.groups.flatMap((group) => group.orders)), (order) => order.orderId);
  const attempts = firstOfEach(found.flatMap((records) => records.attempts ?? records.groups.flatMap((group) => group.attempts)), (attempt) => attempt.attemptId);
  const commitFlags = wasteFlagsOf(orders, attempts, from, to, card);
  const evidence = firstOfEach(found.flatMap((records) => records.attemptArtifacts ?? []), (row) => row.attemptId);
  const histories = firstOfEach(found.flatMap((records) => records.groups), (group) => group.key);
  const notices: { orderId: string; reason: string }[] = [];
  const unknown: { orderId: string; interval: Interval; reason: string }[] = [];
  const coverage = firstOfEach(found.flatMap((records) => records.holdCoverage ?? []), (row) => row.orderId);
  for (const order of orders) {
    const since = coverage.find((row) => row.orderId === order.orderId)?.since;
    const boundary = since ? Date.parse(since) : NaN;
    unknown.push({ orderId: order.orderId, interval: [-Infinity, Number.isFinite(boundary) ? boundary : Infinity],
      reason: "historical hold coverage is incomplete" });
  }
  for (const group of histories) for (const attempt of group.attempts) {
    if (!group.started.has(attempt.attemptId)) unknown.push({ orderId: attempt.orderId,
      interval: [-Infinity, Infinity], reason: "historical owner blocks may be missing" });
  }
  const wasteFlags = [...commitFlags,
    ...gapFlagsOf(orders, attempts.filter((attempt) => {
      const order = orders.find((item) => item.orderId === attempt.orderId);
      const terminal = order?.state === "merged" ? order.mergedAt : order?.state === "cancelled" ? order.updatedAt : null;
      const end = order?.state === "merged" || order?.state === "cancelled" ? Date.parse(terminal ?? "") : to;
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
      holdIntervals: found.flatMap((records) => records.holdIntervals ?? []),
    }, to, unknown), unknown, notices)];
  const sessions = firstOfEach(found.flatMap((records) => records.sessions), (session) => JSON.stringify([session.repo, session.harness ?? "claude-code", session.sessionId]));
  const driver = driverSection(sessions, from, to, card);
  const feedback = feedbackIn(found.flatMap((records) => records.feedback), from, to);
  const groups = histories.map((group) => closureOf(group, from, to));
  const runs = firstOfEach(found.flatMap((records) => records.runs),
    (run) => JSON.stringify([run.role, run.orderId, run.requestId, run.runId]));
  const overall = summaryOf(groups);
  const settled = groups.filter((group) => group.landed || group.cancelled === true)
    .map(({ id, title, orderId, landed, runs }) =>
      ({ id, title, orderId, landed: !!landed, changedLines: landed?.changedLines ?? null, runs }));
  const undatedGroups = groups.filter((group) => group.undated || group.cancelled === null).length;
  const fullRuns = firstOfEach(found.flatMap((records) => records.fullRuns), (run) => run.runId)
    .filter((run) => ms(run.askedAt) >= from && ms(run.askedAt) < to)
    .sort((a, b) => ms(a.askedAt) - ms(b.askedAt));
  const lanes = [...new Set(groups.map((group) => group.lane))]
    .sort((a, b) => (a === null ? -1 : b === null ? 1 : a < b ? -1 : 1));
  const starts = reworkStarts(histories);
  const landingGroups = (start: number, end: number) => histories.flatMap((group) => {
    const found = landingIn(group.orders, start, end);
    if (!found.inWindow && !found.undated) return [];
    return [{ id: group.key, title: titleOf(group.orders), orderId: found.landing!.orderId,
      runs: group.runs, firstPass: landingMetrics(found.landing).firstPass, undated: found.undated }];
  });
  /** Only the usage of the window before. */
  const before = () => {
    const start = from - (to - from);
    const found = histories.map((group) => landingIn(group.orders, start, from));
    const landed = found.some((group) => group.undated) ? null : found.filter((group) => group.inWindow).length;
    return {
      from: new Date(start).toISOString(),
      to: new Date(from).toISOString(),
      usage: { window: usageWindow(runs, starts, landed, restoredIn(found), start, from, card, landingGroups(start, from)) },
    };
  };
  const usage = usageSection(runs, starts, overall.output.landed, restoredIn(groups), from, to, card, settled, undatedGroups,
    landingGroups(from, to));
  const prior = previous ? before() : undefined;
  const report = {
    repo,
    from: new Date(from).toISOString(),
    to: new Date(to).toISOString(),
    overall,
    lanes: lanes.map((lane) => ({ lane, ...summaryOf(groups.filter((group) => group.lane === lane)) })),
    fullRuns,
    ...(feedback.length && { feedback }),
    usage,
    ...(wasteFlags.length && { wasteFlags }),
    ...(driver && { driver }),
    ...(prior && { previous: prior, priceChange: priceChangeOf(runs, card,
      { from: from - (to - from), to: from, ...prior.usage.window },
      { from, to, ...usage.window }) }),
  };
  return Object.defineProperty(report, gapNotices, { value: notices }) as typeof report & { [gapNotices]: typeof notices };
}

const shown = (key: string, value: unknown) =>
  value === null ? "not recorded" : `${value}${key.endsWith("Seconds") ? "s" : ""}`;

/** A value of the report as indented lines under its JSON name. A list holds only flat objects. */
function textOf(key: string, value: unknown, indent: string): string[] {
  if (value === null || typeof value !== "object") return [`${indent}${key}: ${shown(key, value)}`];
  const inner = Array.isArray(value)
    ? value.map((item: object) =>
      `${indent}  - ${Object.entries(item).map(([name, v]) => `${name}: ${shown(name, v)}`).join(", ")}`)
    : Object.entries(value).flatMap(([name, v]) => textOf(name, v, `${indent}  `));
  return inner.length ? [`${indent}${key}:`, ...inner] : [`${indent}${key}: none`];
}

export function reportText(
  { repo, from, to, overall, lanes, fullRuns, usage, previous, priceChange, driver, feedback, wasteFlags, [gapNotices]: notices }: ReturnType<typeof reportOf>,
): string {
  const section = (title: string, summary: object) =>
    ["", title, ...Object.entries(summary).flatMap(([key, value]) => textOf(key, value, "  "))];
  return [
    `repo: ${repo}`, `from: ${from}`, `to: ${to}`,
    ...usageText(usage),
    ...(wasteFlags || notices?.length ? [...wasteText(wasteFlags ?? []),
      ...(notices ?? []).map(({ orderId, reason }) => `  - ${orderId}: handoff gaps cannot be measured because ${reason}.`)] : []),
    ...(driver ? driverText(driver) : []),
    ...(previous ? previousText(previous) : []),
    ...(priceChange ? priceChangeText(priceChange) : []),
    ...section("Project", overall),
    ...lanes.length
      ? lanes.flatMap(({ lane, ...summary }) => section(lane === null ? "no lane" : `Lane ${lane}`, summary))
      : ["", "lanes: none"],
    "", ...textOf("fullRuns", fullRuns, ""),
    ...(feedback ? feedbackText(feedback) : []),
  ].join("\n");
}

export async function report(
  { repo, days = "7", json, previous }: { repo?: string; days?: string; json?: boolean; previous?: boolean },
): Promise<void> {
  const to = Date.now();
  const count = Number(days);
  const from = to - count * DAY;
  const earliest = previous ? from - count * DAY : from;
  if (!/^[1-9]\d*$/.test(days) || !Number.isSafeInteger(count) || Number.isNaN(new Date(earliest).getTime())) {
    throw new Error(`--days must be a positive whole number, not "${days}"`);
  }
  const found = reportOf(mainCheckout(repo ?? process.cwd()), from, to, await configuredCard(), previous);
  console.log(json ? JSON.stringify(found) : reportText(found));
}
