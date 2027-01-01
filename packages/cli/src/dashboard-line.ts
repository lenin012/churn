// The stations of the dashboard's line and what needs the owner, from the roster, the request list and the timing groups.
// It reads nothing itself.
import { createHash } from "node:crypto";
import { approveCommand } from "./project-home.ts";

interface Task {
  n?: number;
  role: string;
  state: "waiting" | "running" | "passed" | "failed";
  attempts: { result: string; startedAt: string }[];
  /** Of a running or queued task, where the roster shows harnesses. */
  harness?: string | null;
  retiredAt?: string | null;
}

/** What is read of an order of `roster()`. */
export interface LineOrder {
  order: string;
  slug: string;
  title: string;
  state: "open" | "blocked" | "merged" | "cancelled";
  reason: string | null;
  ownerAction: { kind: "merge" | "reply" | "release" | "fix" } | null;
  hold: object | null;
  mergeable: boolean;
  merge: { doing: "waiting" | "checking" } | null;
  mergeFailure: { at: string } | null;
  foreman: object | null;
  /** A patch of the project home that waits for the owner. */
  homePatch?: object;
  /** Why the queued task cannot start on the chosen harness. */
  harnessWait?: string;
  /** In the order they were made. */
  tasks: Task[];
}

export interface LineRepo {
  repo: string;
  name: string;
  orders: LineOrder[];
}

/** What is read of a request of `requestList()`. */
export interface LineRequest {
  request: string;
  repo: string;
  name: string;
  text: string;
  state: "running" | "asked" | "drafted" | "failed" | "handed_in" | "discarded";
  updatedAt: string;
  entries: { kind: string; [field: string]: unknown }[];
}

/** What is read of an order of a group of `timingGroups`. */
export interface LineMember {
  orderId: string;
  repo: string;
  featureId: string | null;
  featureTitle: string | null;
  landing: number;
}

export interface Need {
  kind: "order" | "request";
  id: string;
  repo: string;
  project: string;
  title: string;
  ask: "Merge" | "Reply" | "Fix" | "Approve" | "Answer" | "Hand in";
  reason: string;
  command: string;
}

export type StationName = "request" | "plan" | "build" | "review" | "test" | "gate";

export interface Station {
  state: "pending" | "running" | "waiting" | "done" | "failed";
  /** Only of build: its passed tasks, and all of its tasks that are known. */
  done?: number;
  of?: number;
}

export type Tone = "attention" | "running" | "held" | "waiting";

export interface LineRow {
  id: string;
  kind: "order" | "feature" | "request";
  repo: string;
  project: string;
  title: string;
  since: string | null;
  tone: Tone;
  stations: Record<StationName, Station>;
  anchor: string;
  /** Of every order of the row, also the merged and cancelled ones. */
  slugs: string[];
  /** Of the running and queued tasks of a project that shows harnesses. `wait` is the order's `harnessWait`. */
  harnesses?: { role: string; state: Task["state"]; harness: string | null; wait?: string }[];
}

/** Every role that is not here builds. */
const ROLE_STATIONS: Record<string, StationName> = { planner: "plan", spiker: "plan", reviewer: "review", "tester-fixer": "test" };
const TONES: Tone[] = ["attention", "running", "held", "waiting"];

const firstLine = (text: string) => text.trim().split("\n")[0]!;
const anchorFor = (repo: string, id: string) =>
  `line-${createHash("sha256").update(`${repo}\n${id}`).digest("hex").slice(0, 8)}`;

/** The anchor of the row that has this order, or null. */
export const anchorOf = (rows: LineRow[], repo: string, slug: string) =>
  rows.find((row) => row.repo === repo && row.slugs.includes(slug))?.anchor ?? null;

const started = (order: LineOrder) =>
  order.tasks.flatMap((task) => task.attempts.filter((a) => a.result !== "not_started").map((a) => a.startedAt));

/** Whether a merge failed and no worker has started since. */
const awaitsFix = (order: LineOrder) =>
  order.mergeFailure !== null && !started(order).some((at) => at >= order.mergeFailure!.at);

const isBlocked = (order: LineOrder) => order.state === "blocked" && !order.hold && !order.merge;
const isReady = (order: LineOrder) =>
  order.state === "open" && order.mergeable && !order.hold && !order.merge && !order.foreman && !awaitsFix(order);

function orderNeed(repo: LineRepo, order: LineOrder): Need {
  const action = order.state === "blocked" ? (order.ownerAction?.kind ?? "reply") : "merge";
  const reason = order.reason ?? "";
  const say = `churn say ${order.order} --text-file <file>`;
  const [ask, command] =
    action === "merge"
      ? (["Merge", `churn merge ${order.order}`] as const)
      : action === "fix"
        ? (["Fix", [...reason.matchAll(/`(churn (?:merge|say) [^`]*)`/g)].at(-1)?.[1] ?? say] as const)
        : (["Reply", say] as const);
  return { kind: "order", id: order.order, repo: repo.repo, project: repo.name, title: order.title || order.slug, ask, reason, command };
}

function patchNeed(repo: LineRepo, order: LineOrder): Need {
  return {
    kind: "order",
    id: order.order,
    repo: repo.repo,
    project: repo.name,
    title: order.title || order.slug,
    ask: "Approve",
    reason: "Its patch of the project home is ready to review",
    command: approveCommand(repo.repo),
  };
}

function requestNeed(request: LineRequest): Need {
  const asked = request.state === "asked";
  const questions = (request.entries.findLast((entry) => entry.kind === "questions")?.questions ?? []) as { question: string }[];
  const entry = request.entries.findLast((entry) => entry.kind === "order" || entry.kind === "feature");
  const draft = (entry?.order ?? entry?.feature) as { title: string } | undefined;
  return {
    kind: "request",
    id: request.request,
    repo: request.repo,
    project: request.name,
    title: (!asked && draft?.title) || firstLine(request.text),
    ask: asked ? "Answer" : "Hand in",
    reason: asked ? questions.map(({ question }, i) => `${i + 1}. ${question}`).join("\n") : firstLine(request.text),
    command: asked
      ? `churn curate answer ${request.request} --text-file <file>`
      : `churn curate hand-in ${request.request}`,
  };
}

/** What waits for the owner: blocked orders, then orders ready to merge, then home patches, then requests. */
export function needsOf(repos: LineRepo[], requests: LineRequest[]): Need[] {
  const orders = repos.flatMap((repo) => repo.orders.map((order) => ({ repo, order })));
  return [
    ...[...orders.filter(({ order }) => isBlocked(order)), ...orders.filter(({ order }) => isReady(order))]
      .map(({ repo, order }) => orderNeed(repo, order)),
    ...orders.filter(({ order }) => order.homePatch).map(({ repo, order }) => patchNeed(repo, order)),
    ...requests.filter((request) => request.state === "asked" || request.state === "drafted").map(requestNeed),
  ];
}

function roleState(tasks: Task[]): Station["state"] {
  if (tasks.some((task) => task.state === "running")) return "running";
  if (tasks.findLastIndex((task) => task.state === "failed") > tasks.findLastIndex((task) => task.state === "passed")) {
    return "failed";
  }
  const passed = tasks.some((task) => task.state === "passed");
  return passed && !tasks.some((task) => task.state === "waiting") ? "done" : "pending";
}

/** `slices` are those of `members` that are slices of a feature. */
function stationOf(name: StationName, members: LineOrder[], slices: LineOrder[]): Station {
  const here = (order: LineOrder) => order.tasks.filter((task) => task.retiredAt == null && (ROLE_STATIONS[task.role] ?? "build") === name);
  const states = members.flatMap((order) => [...Map.groupBy(here(order), (task) => task.role).values()].map(roleState));
  const missing = (name === "build" || name === "review") &&
    slices.some((slice) => slice.state !== "merged" && !here(slice).length);
  const state = states.includes("failed")
    ? "failed"
    : states.includes("running")
      ? "running"
      : states.length && states.every((state) => state === "done") && !missing
        ? "done"
        : "pending";
  const tasks = name === "build" ? members.flatMap(here) : [];
  return tasks.length ? { state, done: tasks.filter((task) => task.state === "passed").length, of: tasks.length } : { state };
}

function gateOf(members: LineOrder[]): Station {
  const doing = members.flatMap((order) => order.merge?.doing ?? []);
  if (doing.includes("checking")) return { state: "running" };
  if (doing.length) return { state: "waiting" };
  return { state: members.some(awaitsFix) ? "failed" : "pending" };
}

/** A row for each feature or standalone order that is open or blocked, and for each running request. */
export function lineOf(repos: LineRepo[], requests: LineRequest[], groups: Iterable<LineMember[]>): LineRow[] {
  const key = (repo: string, orderId: string) => `${repo}\n${orderId}`;
  const groupOf = new Map<string, LineMember[]>();
  for (const group of groups) {
    for (const member of group) {
      // Records of a killed move are in two databases, and the first one counts.
      if (!groupOf.has(key(member.repo, member.orderId))) groupOf.set(key(member.repo, member.orderId), group);
    }
  }
  const needed = new Set(needsOf(repos, requests).map((need) => key(need.repo, need.id)));

  const rows: LineRow[] = [];
  for (const repo of repos) {
    const grouped = Map.groupBy(repo.orders, (order) => {
      const member = groupOf.get(key(repo.repo, order.order))?.[0];
      return member?.featureId ?? order.order;
    });
    for (const [id, orders] of grouped) {
      const members = orders.filter((order) => order.state !== "cancelled");
      const open = members.filter((order) => order.state !== "merged");
      if (!open.length) continue;
      const group = groupOf.get(key(repo.repo, open[0]!.order)) ?? [];
      const own = (order: LineOrder) => group.find((member) => member.orderId === order.order);
      const feature = group.find((member) => member.featureId !== null);
      const slices = feature ? members.filter((order) => !own(order)?.landing) : [];
      const stations: LineRow["stations"] = {
        request: { state: "done" },
        plan: stationOf("plan", members, slices),
        build: stationOf("build", members, slices),
        review: stationOf("review", members, slices),
        test: stationOf("test", members, slices),
        gate: gateOf(members),
      };
      const running = open.some((order) => order.foreman) ||
        Object.values(stations).some((station) => station.state === "running");
      const harnesses = members.flatMap((order) => order.tasks.flatMap(({ role, state, harness }) =>
        harness === undefined
          ? []
          : [{ role, state, harness, ...(state !== "running" && order.harnessWait && { wait: order.harnessWait }) }]));
      rows.push({
        id,
        kind: feature ? "feature" : "order",
        repo: repo.repo,
        project: repo.name,
        title: feature?.featureTitle ?? (open[0]!.title || open[0]!.slug),
        since: members.flatMap(started).toSorted()[0] ?? null,
        tone: open.some((order) => needed.has(key(repo.repo, order.order)))
          ? "attention"
          : running
            ? "running"
            : open.some((order) => order.hold)
              ? "held"
              : "waiting",
        stations,
        anchor: anchorFor(repo.repo, id),
        slugs: orders.map((order) => order.slug),
        ...(harnesses.length > 0 && { harnesses }),
      });
    }
  }
  for (const request of requests.filter((request) => request.state === "running")) {
    rows.push({
      id: request.request,
      kind: "request",
      repo: request.repo,
      project: request.name,
      title: firstLine(request.text),
      since: request.updatedAt,
      tone: "running",
      stations: {
        request: { state: "running" },
        plan: { state: "pending" },
        build: { state: "pending" },
        review: { state: "pending" },
        test: { state: "pending" },
        gate: { state: "pending" },
      },
      anchor: anchorFor(request.repo, request.request),
      slugs: [],
    });
  }
  return rows.toSorted((a, b) => TONES.indexOf(a.tone) - TONES.indexOf(b.tone));
}
