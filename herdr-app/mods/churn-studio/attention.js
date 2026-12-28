// What waits for the owner, as one list: the badges and the actions both come from it. No Herdr imports.
import { awaitsOwnerMerge, isBlocked, isUnsatisfied } from "./work.js";

const DAY = 24 * 60 * 60_000;
// The curator hands an owner's order without assumptions in itself, so it gets this long first.
const HAND_IN_GRACE = 60_000;
const BLOCKED_ACTIONS = { merge: "Merge", reply: "Reply", fix: "Fix" };
const BLOCKED_NEXT = {
  Merge: "Read the diff, then merge the order.",
  Reply: "Reply with what it should do.",
  Fix: "Fix what stopped it, then follow the reason.",
};

const firstLine = (text) => (text ?? "").trim().split("\n")[0];

function blocked({ order }) {
  if (!isBlocked(order)) return null;
  const action = BLOCKED_ACTIONS[order.ownerAction?.kind] ?? "Reply";
  return { action, why: order.reason || "The order is blocked.", next: BLOCKED_NEXT[action] };
}

function ready({ order }) {
  if (!awaitsOwnerMerge(order)) return null;
  return { action: "Merge", why: "The order is ready to merge.", next: "Read the diff, then merge the order." };
}

function patch({ order }) {
  if (!order.homePatch) return null;
  return {
    action: "Approve",
    why: "Its patch of the project home is ready to review.",
    next: "Read the diff in a terminal, and answer it there.",
  };
}

function request({ request }, now) {
  if (request.state === "asked") {
    return { action: "Answer", why: "The curator has questions.", next: "Answer them, and the curator goes on." };
  }
  if (request.state === "failed") {
    return { action: "Retry", why: request.reason || "The curator failed.", next: "Answer it to try again." };
  }
  if (request.state !== "drafted") return null;
  const draft = request.entries?.findLast((entry) => entry.kind === "order" || entry.kind === "feature");
  const handsItselfIn = request.origin === "owner" && draft?.kind === "order" && !draft.order.assumptions?.length;
  if (handsItselfIn && now - Date.parse(request.updatedAt) < HAND_IN_GRACE) return null;
  return { action: "Hand in", why: "A draft waits for you.", next: "Read the draft, then hand it in." };
}

function release({ order, orders }) {
  if (!isUnsatisfied(order, orders)) return null;
  return {
    action: "Release",
    why: `It is held until ${order.hold.until}, which is cancelled.`,
    next: "Release the hold.",
  };
}

function lateReply({ order }, now) {
  if (order.state !== "merged" || !order.unreadReply || !(now - Date.parse(order.updatedAt) < DAY)) return null;
  return {
    action: "Start new work",
    why: "Your reply was not read: the order had already merged.",
    next: "Hand what you wrote in as new work.",
  };
}

const SENT = {
  Merge: "Merged",
  Release: "Released",
  Reply: "Reply sent for",
  Answer: "Answer sent for",
  Retry: "Retry sent for",
  "Hand in": "Handed in",
};

// `what` may end with its own full stop.
export const sentMessage = (action, what) => `${SENT[action]} “${what.replace(/[.\s]+$/, "")}”.`;

// In the order they are listed.
const ORDER_RULES = [blocked, ready, patch];
const LATER_ORDER_RULES = [release, lateReply];

export function attentionOf(projects, now) {
  const orders = projects.flatMap((project) =>
    project.orders.map((order) => ({ repo: project.repo, project, order, orders: project.orders })));
  const requests = projects.flatMap((project) =>
    project.requests.map((record) => ({ repo: project.repo, project, request: record })));
  const items = new Map();
  const add = (entries, rule) => {
    const newestFirst = entries.toSorted((a, b) =>
      ((b.order ?? b.request).updatedAt ?? "").localeCompare((a.order ?? a.request).updatedAt ?? ""));
    for (const entry of newestFirst) {
      const found = rule(entry, now);
      if (!found) continue;
      const record = entry.order ?? entry.request;
      const kind = entry.order ? "order" : "request";
      const id = entry.order ? record.order : record.request;
      const key = `${entry.repo}\n${id}\n${found.action}`;
      if (items.has(key)) continue;
      const what = entry.order ? record.title || record.slug || id : firstLine(record.text) || "Untitled request";
      items.set(key, { key, kind, repo: entry.repo, project: entry.project.label, id, what, ...found, record });
    }
  };
  for (const rule of ORDER_RULES) add(orders, rule);
  add(requests, request);
  for (const rule of LATER_ORDER_RULES) add(orders, rule);
  return [...items.values()];
}

// Without `repo`, the whole list.
export const badgeOf = (items, repo) => items.filter((item) => !repo || item.repo === repo).length;

// Whether what the owner was shown is still what an action would act on.
export const sameRecord = (shown, current) =>
  Boolean(shown && current) &&
  shown.state === current.state &&
  shown.updatedAt === current.updatedAt &&
  (shown.reason ?? null) === (current.reason ?? null);
