// `churn report`: what one project produced in a window of time. It only reads.
import { hasRecords, openAsIs, openDbForReading, readSnapshot, reportRecords } from "./db.ts";
import { mainCheckout } from "./start.ts";
import { dbDirs, firstOfEach } from "./state.ts";
import { changedLines, finalLanding, timingGroups } from "./timing.ts";

type Records = ReturnType<typeof reportRecords>;

const DAY = 86_400_000;

/**
 * The groups of the repository in one database; none, at any schema version, if it has no records there. A database
 * that is not asked stays as it is.
 */
function groupsIn(path: string, repo: string) {
  try {
    const asIs = openAsIs(path);
    try {
      if (!hasRecords(asIs, repo)) return [];
    } finally {
      asIs.close();
    }
    const db = openDbForReading(path);
    try {
      const records = readSnapshot(db, () => reportRecords(db, repo));
      return [...timingGroups(records.orders)].map(([key, orders]) => {
        const ids = new Set(orders.map((order) => order.orderId));
        const attempts = records.attempts.filter((a) => ids.has(a.orderId) && a.result !== "not_started");
        return { key, orders, attempts };
      });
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

function closureOf({ orders, attempts }: ReturnType<typeof groupsIn>[number], from: number, to: number) {
  const open = orders.some((order) => order.state === "open" || order.state === "blocked");
  const final = finalLanding(orders);
  const merged = !open && final?.state === "merged";
  // A home patch lands nothing.
  const landing = merged && !final.homePatch ? final : undefined;
  const at = landing?.mergedAt ? Date.parse(landing.mergedAt) : undefined;
  let landed: { changedLines: number | null; leadMs: number | null } | undefined;
  if (landing && at !== undefined && at >= from && at < to) {
    const handedIn = landing.requestId === null ? landing.createdAt : landing.handedInAt;
    const lead = handedIn === null ? NaN : at - Date.parse(handedIn);
    landed = {
      changedLines: landing.mergedCommit
        ? changedLines(landing.repo, landing.mergedCommit, new Set(orders.map((order) => order.slug)), attempts)
        : null,
      leadMs: lead >= 0 ? lead : null,
    };
  }
  return {
    lane: (final ?? orders[0]!).lane,
    open,
    landed,
    undated: landing !== undefined && at === undefined && Date.parse(landing.updatedAt) >= from,
    cancelled: open || merged ? false : cancelledIn(orders, attempts, from, to),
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
  };
}

/** The report of the repository for the window `[from, to)`, in ms. */
export function reportOf(repo: string, from: number, to: number) {
  // A killed `move-state` leaves copies.
  const found = firstOfEach(dbDirs().flatMap(({ db }) => groupsIn(db, repo)), (group) => group.key);
  const groups = found.map((group) => closureOf(group, from, to));
  const lanes = [...new Set(groups.map((group) => group.lane))]
    .sort((a, b) => (a === null ? -1 : b === null ? 1 : a < b ? -1 : 1));
  return {
    repo,
    from: new Date(from).toISOString(),
    to: new Date(to).toISOString(),
    overall: summaryOf(groups),
    lanes: lanes.map((lane) => ({ lane, ...summaryOf(groups.filter((group) => group.lane === lane)) })),
  };
}

export function report({ repo, days = "7" }: { repo?: string; days?: string; json?: boolean }): void {
  const to = Date.now();
  const count = Number(days);
  const from = to - count * DAY;
  if (!/^[1-9]\d*$/.test(days) || !Number.isSafeInteger(count) || Number.isNaN(new Date(from).getTime())) {
    throw new Error(`--days must be a positive whole number, not "${days}"`);
  }
  console.log(JSON.stringify(reportOf(mainCheckout(repo ?? process.cwd()), from, to)));
}
