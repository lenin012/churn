// What one open console watches for (ADR 0075). The snapshot says what is unresolved; the outbox only gives the order
// of what happened and what to catch up on. It only reads, and it never acts on what it sees.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Floor } from "./client.ts";

const REFRESH_MS = 15_000;
const PAGES = 5;
const NOTICES = 5;

/** A condition that needs the owner. Its key changes when the condition does, and never with its age. */
export interface Notice {
  key: string;
  label: string;
}

export const needsOwner = (order: Floor["orders"][number]) => order.cause === "owner" || order.status === "blocked";

type Request = Floor["requests"][number];

/** Whether the curator is still at work on it. */
export const curating = ({ state, runnerGone }: Request) => state === "running" && !runnerGone;

/** The state as the owner sees it. */
export const shownState = ({ state, runnerGone }: Request) => (runnerGone ? "run ended" : state);

export function unresolved(floor: Floor): Notice[] {
  const first = (text: string) => text.trim().split("\n")[0]!.slice(0, 60);
  return [
    ...floor.requests
      .filter((row) => !curating(row))
      .map((row) => ({
        key: `request:${row.request}:${row.revision ?? row.updatedAt}`,
        label: `${shownState(row)}: ${first(row.text)} [${row.request.slice(0, 8)}]`,
      })),
    ...floor.orders.filter(needsOwner).map(({ order, status, title, updatedAt }) => ({
      key: `order:${order}:${status}:${updatedAt}`,
      label: `${status === "held" || status === "blocked" ? status : "needs you"}: ${first(title)} [${order}]`,
    })),
    ...floor.homePatches.map(({ order, title, updatedAt }) => ({
      key: `home:${order}:${updatedAt}`,
      label: `home approval: ${first(title)} [${order}]`,
    })),
    ...(floor.delegation?.grants ?? []).flatMap(({ milestones, packets }) => [
      // A packet has a notice of its own.
      ...milestones.filter(({ name }) => !name.startsWith("packet ")).map(({ subject, name }) => ({
        key: `milestone:${subject}:${name}`,
        label: `${name} [${subject.slice(0, 8)}]`,
      })),
      ...packets.map(({ id, subject }) => ({
        key: `packet:${id}`,
        label: `decision needed: [${subject.slice(0, 8)}], under Autopilot in /churn`,
      })),
    ]),
  ];
}

/** All that is kept of a terminal between runs of its extension. */
interface Saved {
  store: string | null;
  cursor: number;
  acknowledged: string[];
}

function load(file: string): Saved | undefined {
  try {
    const saved = JSON.parse(readFileSync(file, "utf8"));
    return Number.isInteger(saved.cursor) && Array.isArray(saved.acknowledged) ? saved : undefined;
  } catch {
    return undefined;
  }
}

export interface Watch {
  /** This terminal's own file, so that no terminal consumes another's items. */
  file: string;
  read(after: number | undefined, signal: AbortSignal): Promise<Floor>;
  notify(message: string, type: "info" | "warning"): void;
  /** Given the floor, or why it could not be read. */
  draw(floor: Floor | Error, lines: string[]): void;
}

export function monitor({ file, read, notify, draw }: Watch) {
  const abort = new AbortController();
  const { signal } = abort;
  /** The keys that this monitor has notified of. */
  const notified = new Set<string>();
  const progress = { "attempt.started": 0, "attempt.ended": 0, "order.merged": 0 };
  let state = load(file);
  let shown: Floor | undefined;
  let lost = false;
  let checking = false;
  let timer: ReturnType<typeof setInterval> | undefined;

  const save = () => {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    writeFileSync(`${file}.tmp`, JSON.stringify(state), { mode: 0o600 });
    renameSync(`${file}.tmp`, file);
  };

  const waiting = (floor: Floor) => unresolved(floor).filter(({ key }) => !state?.acknowledged.includes(key));

  /** Notifies of what is newly actionable, and draws the floor with what is not acknowledged. */
  function show(floor: Floor): void {
    if (signal.aborted) return;
    shown = floor;
    const notices = waiting(floor);
    for (const { key, label } of notices) {
      if (notified.has(key)) continue;
      notify(label, "info");
      notified.add(key);
    }
    const counted = [
      [progress["attempt.started"], "attempts started"],
      [progress["attempt.ended"], "ended"],
      [progress["order.merged"], "orders merged"],
    ].flatMap(([count, what]) => (count ? [`${count} ${what}`] : []));
    draw(floor, [
      ...(counted.length ? [`since opening: ${counted.join(" · ")}`] : []),
      ...notices.slice(0, NOTICES).map(({ label }) => `• ${label}`),
      ...(notices.length > NOTICES ? [`• ${notices.length - NOTICES} more in /churn`] : []),
    ]);
  }

  /** One batch. The cursor is saved only after all of it was handled, so that an interrupted one is read again. */
  async function batch(): Promise<void> {
    const saved = state;
    let after = saved && !lost ? saved.cursor : undefined;
    let missing = saved !== undefined && lost;
    const events: Floor["outbox"]["events"] = [];
    let floor: Floor;
    let cursor: number;
    let more = false;
    try {
      floor = await read(after, signal);
      const { store, reset } = floor.outbox;
      // A cursor of another database says nothing of this one.
      if (after !== undefined && (reset || (saved!.store !== null && store !== saved!.store))) {
        missing = true;
        after = undefined;
        floor = await read(undefined, signal);
      }
      cursor = after ?? floor.outbox.cursor;
      for (let page = 1; ; page++) {
        for (const event of floor.outbox.events) {
          if (event.seq <= cursor) continue;
          events.push(event);
          cursor = event.seq;
        }
        cursor = Math.max(cursor, floor.outbox.cursor);
        more = floor.outbox.more;
        if (!more || page === PAGES) break;
        floor = await read(cursor, signal);
      }
    } catch (error) {
      if (signal.aborted) return;
      lost = true;
      return draw(error as Error, []);
    }
    if (signal.aborted) return;

    if (missing) notify("history may be missing; this is the floor as it is now", "warning");
    if (more) notify(`read ${PAGES} pages of history and there is more: the rest follows`, "info");
    const merged = events.filter(({ name }) => name === "order.merged").map(({ data }) => data.id);
    if (merged.length) notify(`merged: ${merged.join(", ")}`, "info");
    for (const { name } of events) if (name in progress) progress[name as keyof typeof progress]++;

    const open = new Set(unresolved(floor).map(({ key }) => key));
    state = {
      store: floor.outbox.store,
      cursor,
      acknowledged: (state?.acknowledged ?? []).filter((key) => open.has(key)),
    };
    lost = false;
    show(floor);
    save();
  }

  async function check(): Promise<void> {
    if (checking || signal.aborted) return;
    checking = true;
    try {
      await batch();
    } finally {
      checking = false;
    }
  }

  return {
    check,
    show,

    /** Checks now, and then every while until `stop`. */
    async start(): Promise<void> {
      // A batch that fails is read again at the next one.
      timer = setInterval(() => void check().catch(() => {}), REFRESH_MS);
      timer.unref?.();
      await check();
    },

    stop(): void {
      abort.abort();
      clearInterval(timer);
    },

    /** How many notices `acknowledge` would hide. */
    unacknowledged: (floor: Floor) => (state ? waiting(floor).length : 0),

    /** Hides the notices. The items stay in the inbox for as long as the floor has them. */
    acknowledge(floor: Floor): void {
      if (!state) return;
      state.acknowledged.push(...waiting(floor).map(({ key }) => key));
      save();
      if (shown) show(floor);
    },
  };
}
