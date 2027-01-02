// The six sections of a project's recap, from its records (ADR 0154). It reads nothing itself.
import { requestList } from "./curate.ts";
import { type LineRepo, type Need, needsOf } from "./dashboard-line.ts";
import { SAME } from "./landing-first-pass.ts";
import { type PriceCard, RateError } from "./list-price.ts";
import type { RecapSource } from "./recap-records.ts";
import { BASIS, reworkStarts, usageWindow } from "./report-usage.ts";
import { cancelledIn, firstPassShare, landingGroups, landingIn, leadOf } from "./report.ts";
import { roster } from "./roster.ts";
import { summarize } from "./run-usage.ts";
import { landingMetrics, titleOf } from "./timing.ts";

/** What is read here of a roster row. */
interface Row {
  order_id: string;
  state: string;
  title: string;
  slug: string;
  recordedReason: string | null;
  ownerAction: { kind: string; protectedPaths?: string[] } | null;
  waitsFor: { order: string }[];
}

interface Stop {
  kind: "order" | "request";
  id: string;
  title: string;
  at: string;
  label: "Blocked" | "Cancelled by owner" | "Request failed" | "Discarded by owner";
  reason: string | null;
}

interface Window {
  from: number;
  to: number;
  /** Null where the price card cannot be loaded. */
  card: PriceCard | null;
}

const ms = (at: string) => Date.parse(at);
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const firstLine = (text: string) => text.trim().split("\n")[0]!;
const oldestFirst = <T extends { at: string }>(items: T[]) => items.toSorted((a, b) => ms(a.at) - ms(b.at));

/** The time of the block that holds the order now, as the outbox recorded it. */
function presentBlock(source: RecapSource, orderId: string, state: string) {
  if (state !== "blocked") return;
  const last = source.groups.flatMap((group) => group.changes)
    .findLast((change) => change.orderId === orderId && change.name !== "order.merged");
  return last?.name === "order.blocked" ? last : undefined;
}

/** What waits for the owner now: orders, then requests, then home patches. */
function needsYouOf(source: RecapSource) {
  const rows = new Map((source.rows as unknown as Row[]).map((row) => [row.order_id, row]));
  const requests = source.requests.filter((request) => request.state === "asked" || request.state === "drafted");
  const needs = needsOf(roster(source.rows).repos as unknown as LineRepo[], requestList(requests));
  const isPatch = (need: Need) => need.ask === "Approve";
  const rank = (need: Need) => isPatch(need) ? 2 : need.kind === "request" ? 1 : 0;
  return needs.toSorted((a, b) => rank(a) - rank(b)).map((need) => {
    const row = need.kind === "order" ? rows.get(need.id)! : undefined;
    const patch = isPatch(need);
    return {
      kind: patch ? "homePatch" as const : need.kind,
      id: need.id,
      title: need.title,
      action: need.ask,
      reason: (row && !patch ? row.recordedReason : need.reason) || null,
      next: need.command,
      protectedPaths: (!patch && row?.ownerAction?.kind === "merge" && row.ownerAction.protectedPaths) || [],
      since: row
        ? (patch ? null : presentBlock(source, need.id, row.state)?.at ?? null)
        : requests.find((request) => request.requestId === need.id)!.updatedAt,
      dependents: [...rows.values()]
        .filter((other) => (other.state === "open" || other.state === "blocked") &&
          other.waitsFor.some(({ order }) => order === need.id))
        .map((other) => other.order_id),
    };
  });
}

/** The groups that landed in the window, and how many may have, at no recorded time. */
function landedOf(source: RecapSource, from: number, to: number, card: PriceCard) {
  const found = source.groups.map((group) => ({ group, ...landingIn(group.orders, from, to) }));
  const landed = found.filter((entry) => entry.inWindow).toSorted((a, b) => a.at! - b.at!);
  return {
    undated: found.filter((entry) => entry.undated).length,
    landed,
    items: landed.map(({ group, landing, at, restored }) => {
      const { changedLines, firstPass } = landingMetrics(landing);
      const { listPriceUsd, partial } = summarize(group.runs, card);
      return {
        id: group.key,
        order: landing!.orderId,
        title: titleOf(group.orders),
        commit: landing!.mergedCommit,
        at: new Date(at!).toISOString(),
        restored,
        changedLines,
        firstPass,
        leadMs: leadOf(landing!, at!),
        listPriceUsd,
        partial,
      };
    }),
  };
}

/** The optional findings that each review of the landed orders gave as open, also of reviews before the window. */
function reviewerNotesOf(source: RecapSource, landed: ReturnType<typeof landedOf>["landed"]) {
  const landingOf = new Map(landed.flatMap(({ group, landing }) =>
    group.orders.map(({ orderId }) => [orderId, landing!.orderId])));
  const reviews = source.reviews.filter((review) => landingOf.has(review.orderId));
  const notes = reviews.flatMap((review) => (review.findings ?? [])
    .filter((finding) => finding.required === false && finding.state === "open")
    .map(({ file, startLine, endLine, text }) =>
      ({ order: review.orderId, landing: landingOf.get(review.orderId)!, file, startLine, endLine, text })));
  const unrecorded = new Set(reviews.filter((review) => review.findings === null).map((review) => review.orderId)).size;
  return {
    items: [...new Map(notes.map((note) =>
      [JSON.stringify([note.order, note.file, note.startLine, note.endLine, note.text]), note])).values()],
    gaps: unrecorded
      ? [`${count(unrecorded, "landed order has", "landed orders have")} a review without finding records, whose notes are not listed.`]
      : [],
  };
}

/** What the driver's shell carried (ADR 0157). Only the text shows it, so `recapOf` does not hold it. */
export function carriedOf(source: RecapSource, { from, to }: { from: number; to: number }) {
  const undated = source.carried.filter(({ at }) => Number.isNaN(ms(at)));
  return {
    items: oldestFirst(source.carried.filter(({ at }) => ms(at) >= from && ms(at) < to)),
    gaps: [
      ...source.gaps,
      ...(undated.length
        ? [`${count(undated.length, "carried action has", "carried actions have")} no valid time.`]
        : []),
    ],
    undated,
  };
}

function doneOf(source: RecapSource, from: number, to: number) {
  const operations = source.operations.map(({ at, action, target, justification }) =>
    ({ at, action, target, justification }));
  const undated = operations.filter(({ at }) => Number.isNaN(ms(at)));
  return {
    items: oldestFirst(operations.filter(({ at }) => ms(at) >= from && ms(at) < to)),
    gaps: undated.length
      ? [`${count(undated.length, "driver action has", "driver actions have")} no valid time.`]
      : [],
    undated,
  };
}

/** What was blocked, cancelled, failed or discarded in the window. A reason is shown only where the records tie it to that stop. */
function stoppedOf(source: RecapSource, from: number, to: number) {
  const rows = new Map((source.rows as unknown as Row[]).map((row) => [row.order_id, row]));
  const within = (at: string) => ms(at) >= from && ms(at) < to;
  const items: Stop[] = [];
  let uncertain = 0;
  for (const group of source.groups) {
    const ran = group.attempts.filter((a) => a.result !== "not_started");
    for (const order of group.orders) {
      const stop = { kind: "order" as const, id: order.orderId, title: order.title };
      const present = presentBlock(source, order.orderId, order.state);
      for (const block of group.changes) {
        if (block.orderId !== order.orderId || block.name !== "order.blocked" || !within(block.at)) continue;
        const current = block.at === present?.at && Math.abs(ms(order.updatedAt) - ms(block.at)) <= SAME;
        items.push({ ...stop, at: block.at, label: "Blocked",
          reason: current ? rows.get(order.orderId)?.recordedReason ?? null : null });
      }
      const cancelled = cancelledIn([order], ran, from, to);
      if (cancelled === null) uncertain++;
      else if (cancelled) items.push({ ...stop, at: order.updatedAt, label: "Cancelled by owner", reason: null });
    }
  }
  const requests = new Map(source.requests.map((request) => [request.requestId, request]));
  for (const { requestId, at } of source.failures) {
    const request = requests.get(requestId);
    if (!request || !within(at)) continue;
    const current = request.state === "failed" && Math.abs(ms(request.updatedAt) - ms(at)) <= SAME;
    items.push({ kind: "request", id: requestId, title: firstLine(request.text), at, label: "Request failed",
      reason: current ? request.reason ?? null : null });
  }
  for (const request of source.requests) {
    if (request.state !== "discarded" || !within(request.updatedAt)) continue;
    // Its stored reason is that of an earlier failure.
    items.push({ kind: "request", id: request.requestId, title: firstLine(request.text), at: request.updatedAt,
      label: "Discarded by owner", reason: null });
  }
  return {
    items: oldestFirst(items),
    gaps: uncertain
      ? [`${count(uncertain, "cancelled order")} may or may not have been cancelled in this window, and is not listed.`]
      : [],
  };
}

/** The window is `[from, to)`, in ms. A card with a bad rate for one of the runs is taken as unavailable. */
export function recapOf(source: RecapSource, window: Window) {
  try {
    return sectionsOf(source, window);
  } catch (error) {
    if (!(error instanceof RateError)) throw error;
    return sectionsOf(source, { ...window, card: null });
  }
}

function sectionsOf(source: RecapSource, { from, to, card }: Window) {
  // A card that lists no model prices nothing.
  const prices = card ?? { path: "", models: {} };
  const { landed, undated, items } = landedOf(source, from, to, prices);
  const undatedGaps = undated
    ? [`${count(undated, "landing has", "landings have")} no recorded time, may belong to this window and is not listed.`]
    : [];
  const cardGaps = card ? [] : ["The price card is unavailable, so no price is shown."];
  const ordersLanded = undated ? null : landed.length;
  const window = usageWindow(source.runs, reworkStarts(source.groups), ordersLanded,
    landed.filter((entry) => entry.restored).length, from, to, prices, landingGroups(source.groups, from, to));
  const passes = items.flatMap((item) => item.firstPass ?? []);
  const section = <T extends { gaps: string[] }>(found: T): T => ({ ...found, gaps: [...source.gaps, ...found.gaps] });
  return {
    repo: source.project,
    from: new Date(from).toISOString(),
    to: new Date(to).toISOString(),
    needsYou: section({ items: needsYouOf(source), gaps: source.patchGaps }),
    landed: section({ items, gaps: [...undatedGaps, ...cardGaps] }),
    reviewerNotes: section(reviewerNotesOf(source, landed)),
    doneInYourName: section(doneOf(source, from, to)),
    stopped: section(stoppedOf(source, from, to)),
    spend: section({
      listPriceUsd: window.listPriceUsd,
      listPriceUsdPerLanding: window.listPriceUsdPerLanding,
      ordersLanded,
      firstPassShare: firstPassShare(passes),
      firstPassUnknown: items.length - passes.length,
      partial: window.partial,
      unpricedRuns: window.unpricedRuns,
      basis: `${BASIS} Driver sessions are not counted.`,
      gaps: [...undatedGaps, ...cardGaps],
    }),
  };
}
