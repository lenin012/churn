// `sf timing`: where the time of a feature or of a standalone work order went. It only reads.
import { execFileSync } from "node:child_process";
import { openDbForReading, timingRecords } from "./db.ts";
import { mainCheckout } from "./start.ts";
import { dbDirs, firstOfEach } from "./state.ts";

type Records = ReturnType<typeof timingRecords>;
type Orders = Records["orders"];
type Attempts = Records["attempts"];
type Interval = [start: number, end: number];

const minutes = (ms: number) => Math.round(ms / 6_000) / 10;

/** The length of what the intervals cover together. */
function covered(intervals: Interval[]): number {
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

/**
 * The lines that the feature or order changed, as it landed: from below its own commits at the top of `commit` to
 * `commit`. Null when its commits do not show where it starts, as after a conflict folded some of them into one.
 */
function changedLines(repo: string, commit: string, slugs: Set<string>, attempts: Attempts): number | null {
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", maxBuffer: Infinity, stdio: ["ignore", "pipe", "ignore"] });
  try {
    const landed = new Set<string>();
    let base: string | undefined;
    for (const entry of git("log", "-z", "--first-parent", "--max-count=1000", "--format=%H%n%B", commit).split("\0")) {
      const trailer = /^Work order (\S+), attempt (\S+)\.$/m.exec(entry);
      if (!trailer || !slugs.has(trailer[1]!)) {
        base = entry.slice(0, entry.indexOf("\n"));
        break;
      }
      landed.add(trailer[2]!);
    }
    const committed = attempts.filter((a) => a.headCommit && a.headCommit !== a.baseCommit);
    if (!base || !landed.size || committed.some((a) => !landed.has(a.attemptId))) return null;
    return git("diff", "--numstat", "--no-ext-diff", "--no-textconv", base, commit, "--")
      .split("\n")
      .reduce((lines, row) => {
        const [added, removed] = row.split("\t");
        return lines + (Number(added) || 0) + (Number(removed) || 0);
      }, 0);
  } catch {
    // The repository or the commit is gone.
    return null;
  }
}

/** One feature, its slices and landing order counted together, or one standalone work order. */
function measure(orders: Orders, records: Records, now: number) {
  const [first] = orders;
  const ids = new Set(orders.map((order) => order.orderId));
  const states = new Set(orders.map((order) => order.state));
  const state = (["blocked", "open", "cancelled"] as const).find((s) => states.has(s)) ?? "merged";
  const started = Math.min(...orders.map((order) => Date.parse(order.createdAt)));
  const ended = state === "merged" || state === "cancelled"
    ? Math.max(...orders.map((order) => Date.parse(order.mergedAt ?? order.updatedAt)))
    : now;

  const attempts = records.attempts.filter((a) => ids.has(a.orderId) && a.result !== "not_started");
  // Null sessions: some attempt ran before its session was recorded.
  const roles: Record<string, { runs: number; sessions: number | null; minutes: number; running: number; unmeasured: number }> =
    {};
  const workers: Interval[] = [];
  const worked: Record<string, number> = {};
  for (const attempt of attempts) {
    const role = (roles[attempt.role] ??= { runs: 0, sessions: null, minutes: 0, running: 0, unmeasured: 0 });
    role.runs++;
    const running = attempt.result === "running" && !attempt.endedAt;
    if (running) role.running++;
    if (!running && !attempt.endedAt) {
      role.unmeasured++;
      continue;
    }
    const interval: Interval = [Date.parse(attempt.startedAt), attempt.endedAt ? Date.parse(attempt.endedAt) : now];
    workers.push(interval);
    worked[attempt.role] = (worked[attempt.role] ?? 0) + interval[1] - interval[0];
  }
  for (const [name, role] of Object.entries(roles)) {
    role.minutes = minutes(worked[name] ?? 0);
    const sessions = attempts.filter((a) => a.role === name).map((a) => a.sessionId);
    role.sessions = sessions.includes(null) ? null : new Set(sessions).size;
  }

  const gates = records.gates.filter((gate) => ids.has(gate.orderId)).map((gate): Interval =>
    [Date.parse(gate.startedAt), Date.parse(gate.endedAt)]);
  const busy = [...workers, ...gates].map(([from, to]): Interval => [Math.max(from, started), Math.min(to, ended)]);
  const landing = first!.featureId ? orders.find((order) => order.landing) : first;

  return {
    id: first!.featureId ?? first!.orderId,
    kind: first!.featureId ? "feature" : "order",
    title: first!.featureTitle ?? first!.title,
    orders: orders.map((order) => order.orderId),
    state,
    floorMinutes: minutes(ended - started),
    roles,
    handoffMinutes: minutes(Math.max(0, ended - started - covered(busy.filter(([from, to]) => to > from)))),
    // Null is "not recorded" of what has merged, and "none yet" of the rest.
    gateMinutes: gates.length ? minutes(covered(gates)) : null,
    peakWorkers: peak(workers),
    changedLines: state === "merged" && landing?.mergedCommit
      ? changedLines(landing.repo, landing.mergedCommit, new Set(orders.map((order) => order.slug)), attempts)
      : null,
  };
}

type Timing = ReturnType<typeof measure>;

function text(t: Timing): string {
  const merged = t.state === "merged";
  const soFar = t.state === "open" || t.state === "blocked" ? " so far" : "";
  const row = (name: string, value: string) => `  ${name.padEnd(16)}${value}`;
  return [
    `${t.title}  (${t.kind === "feature" ? "feature" : "work order"} ${t.id}), ${t.state}`,
    row("floor time", `${t.floorMinutes} min${soFar}`),
    ...Object.entries(t.roles).map(([name, role]) =>
      row(name, [
        `${role.minutes} min in ${role.runs} run${role.runs === 1 ? "" : "s"}`,
        ...(role.sessions === null ? [] : [`${role.sessions} session${role.sessions === 1 ? "" : "s"}`]),
        ...(role.running ? [`${role.running} still running`] : []),
        ...(role.unmeasured ? [`${role.unmeasured} of unknown length`] : []),
      ].join(", ")),
    ),
    row("handoffs", `${t.handoffMinutes} min${soFar}${merged && t.gateMinutes === null ? ", final gate included" : ""}`),
    row("final gate", t.gateMinutes !== null ? `${t.gateMinutes} min` : merged ? "unavailable: not recorded" : "none yet"),
    row("peak workers", String(t.peakWorkers)),
    row("changed lines", t.changedLines !== null ? String(t.changedLines) : merged ? "unavailable" : "not landed"),
  ].join("\n");
}

/** Without `id`, every feature and standalone order of the current project. With it, the one that it names or is in. */
export function timing(id: string | undefined, json = false): void {
  const repo = id === undefined ? mainCheckout(process.cwd()) : undefined;
  const now = Date.now();
  const found = dbDirs().flatMap((paths) => {
    const db = openDbForReading(paths.db);
    try {
      const records = timingRecords(db);
      const orders = records.orders.filter((order) => repo === undefined || order.repo === repo);
      return [...Map.groupBy(orders, (order) => order.featureId ?? order.orderId)]
        .filter(([key, group]) => id === undefined || key === id || group.some((order) => order.orderId === id))
        .map(([, group]) => measure(group, records, now));
    } finally {
      db.close();
    }
  });
  const timings = firstOfEach(found, (t) => t.id);
  if (id !== undefined && !timings.length) throw new Error(`no feature or work order ${id}`);
  console.log(json ? JSON.stringify({ timings }) : timings.map(text).join("\n\n"));
}
