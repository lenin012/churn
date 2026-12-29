// `churn report`: what one project produced in a window of time. It only reads.
import { hasRecords, openAsIs, openDbForReading, readSnapshot, reportRecords } from "./db.ts";
import { bundledCard, configuredCard } from "./list-price.ts";
import { previousText, reworkStarts, usageSection, usageText, usageWindow } from "./report-usage.ts";
import { lifetimeRuns, runsOf } from "./run-usage.ts";
import { mainCheckout } from "./start.ts";
import { dbDirs, firstOfEach } from "./state.ts";
import { TOO_LARGE } from "./review.ts";
import {
  changedLinesOf, covered, defaultLandingOf, finalLanding, type Interval, type Landing, timingGroups, titleOf,
} from "./timing.ts";

type Records = ReturnType<typeof reportRecords>;
type Group = ReturnType<typeof recordsIn>["groups"][number];

const DAY = 86_400_000;
/** Statements of one transaction each read the clock, so what they record may differ by this much. */
const SAME = 1000;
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
      if (!hasRecords(asIs, repo)) return { groups: [], fullRuns: [], runs: [] };
    } finally {
      asIs.close();
    }
    const db = openDbForReading(path);
    try {
      const records = readSnapshot(db, () => reportRecords(db, repo));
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
      return { groups, fullRuns: records.fullRuns, runs: runsOf(records) };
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

/** Whether the group went through at the first try; null when a failed merge may have left no record. */
function firstPass({ attempts, started, changes, events, ownerGates }: Group, reviews: number): boolean | null {
  const retried = attempts.some((a) => a.result !== "not_started" && attempts.some((earlier) =>
    earlier !== a && earlier.taskId === a.taskId && !["not_started", "stopped"].includes(earlier.result) &&
    earlier.endedAt !== null && ms(earlier.endedAt) <= ms(a.startedAt)));
  if (reviews || retried || events.some((e) => e.kind === "merge_failed")) return false;
  // A failed merge that records no event blocks the order, so only the blocks of owner gates rule one out.
  const atGate = (block: Records["changes"][number]) =>
    ownerGates.some((gate) => gate.orderId === block.orderId && Math.abs(ms(gate.openedAt) - ms(block.at)) <= SAME);
  const known = attempts.every((a) => started.has(a.attemptId)) &&
    changes.every((change) => change.name !== "order.blocked" || atGate(change));
  return known ? true : null;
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
    firstPass: firstPass(group, reviews),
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
  let landed: (ReturnType<typeof measuresOf> & { changedLines: number | null; leadMs: number | null }) | undefined;
  /** What Git is asked for `changedLines`, which `reportOf` fills for all landings together. */
  let toCount: (Landing & { at: number }) | undefined;
  if (landing && at !== undefined && found.inWindow) {
    const handedIn = landing.requestId === null ? landing.createdAt : landing.handedInAt;
    const lead = handedIn === null ? NaN : at - Date.parse(handedIn);
    landed = {
      // An unknown lead leaves every share unknown, whatever its start is taken to be.
      ...measuresOf(group, landing.orderId, lead >= 0 ? at - lead : at, at),
      changedLines: null,
      leadMs: lead >= 0 ? lead : null,
    };
    if (landing.mergedCommit) {
      toCount = { at, commit: landing.mergedCommit, slugs: new Set(orders.map((order) => order.slug)), attempts };
    }
  }
  return {
    id: group.key,
    title: titleOf(orders),
    orderId: (final ?? orders[0]!).orderId,
    runs: group.runs,
    toCount,
    storedLines: landed ? landing!.landedLines : null,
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
  const passes = landed.map((group) => group.firstPass);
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
    firstPassYield: undated || !passes.length || passes.includes(null)
      ? null
      : rounded(passes.filter(Boolean).length / passes.length),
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
  const histories = firstOfEach(found.flatMap((records) => records.groups), (group) => group.key);
  const groups = histories.map((group) => closureOf(group, from, to));
  // Newest first, so that one reading of the history holds most of the older landings.
  const counting = groups.flatMap(({ landed, toCount }) => (landed && toCount ? [{ ...toCount, landed }] : []))
    .sort((a, b) => b.at - a.at);
  changedLinesOf(repo, counting).forEach((lines, i) => { counting[i]!.landed.changedLines = lines; });
  const runs = firstOfEach(found.flatMap((records) => records.runs),
    (run) => JSON.stringify([run.role, run.orderId, run.requestId, run.runId]));
  const overall = summaryOf(groups);
  const settled = groups.filter((group) => group.landed || group.cancelled === true)
    .map(({ id, title, orderId, landed, storedLines, runs }) =>
      ({ id, title, orderId, landed: !!landed, changedLines: storedLines, runs }));
  const undatedGroups = groups.filter((group) => group.undated || group.cancelled === null).length;
  const fullRuns = firstOfEach(found.flatMap((records) => records.fullRuns), (run) => run.runId)
    .filter((run) => ms(run.askedAt) >= from && ms(run.askedAt) < to)
    .sort((a, b) => ms(a.askedAt) - ms(b.askedAt));
  const lanes = [...new Set(groups.map((group) => group.lane))]
    .sort((a, b) => (a === null ? -1 : b === null ? 1 : a < b ? -1 : 1));
  const starts = reworkStarts(histories);
  /** Only the usage of the window before, so it asks Git nothing. */
  const before = () => {
    const start = from - (to - from);
    const found = histories.map((group) => landingIn(group.orders, start, from));
    const landed = found.some((group) => group.undated) ? null : found.filter((group) => group.inWindow).length;
    return {
      from: new Date(start).toISOString(),
      to: new Date(from).toISOString(),
      usage: { window: usageWindow(runs, starts, landed, restoredIn(found), start, from, card) },
    };
  };
  return {
    repo,
    from: new Date(from).toISOString(),
    to: new Date(to).toISOString(),
    overall,
    lanes: lanes.map((lane) => ({ lane, ...summaryOf(groups.filter((group) => group.lane === lane)) })),
    fullRuns,
    usage: usageSection(runs, starts, overall.output.landed, restoredIn(groups), from, to, card, settled, undatedGroups),
    ...(previous && { previous: before() }),
  };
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
  { repo, from, to, overall, lanes, fullRuns, usage, previous }: ReturnType<typeof reportOf>,
): string {
  const section = (title: string, summary: object) =>
    ["", title, ...Object.entries(summary).flatMap(([key, value]) => textOf(key, value, "  "))];
  return [
    `repo: ${repo}`, `from: ${from}`, `to: ${to}`,
    ...usageText(usage),
    ...(previous ? previousText(previous) : []),
    ...section("Project", overall),
    ...lanes.length
      ? lanes.flatMap(({ lane, ...summary }) => section(lane === null ? "no lane" : `Lane ${lane}`, summary))
      : ["", "lanes: none"],
    "", ...textOf("fullRuns", fullRuns, ""),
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
