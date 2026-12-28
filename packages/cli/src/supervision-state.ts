// Where each piece of delegated work stands, from the factory's records, and what is to be done about it (ADR 0079).
import {
  addIntent, addMilestone, alive, type Db, delegatedSubjects, type DelegatedWork, dropSupervised, latestReview,
  orderFacts, orderRevision, outboxPage, packetRows, requestRevision, requestRows, type RequestRow,
  setSupervisionCursor, staleIntents, stalePackets, type StoredPacket, storeSupervised, supervisedRows,
  supervisionCursor, taskRows, transaction, workOf,
} from "./db.ts";

export type State =
  | "intake" | "asked" | "drafted" | "failed" | "planning" | "building" | "reviewing" | "checking" | "held" | "waiting"
  | "blocked" | "ready" | "landed" | "cancelled" | "stalled";

export const STALL_MINUTES = 30;

/** Recorded fields only: no title, reason, brief, report or reply. */
export type Snapshot =
  | {
    kind: "request";
    state: Exclude<RequestRow["state"], "handed_in" | "discarded">;
    /** The curator's process lives. */
    running: boolean;
    idleMinutes: number;
  }
  | {
    kind: "order";
    state: "open" | "blocked" | "merged" | "cancelled";
    commit: string | null;
    action: "merge" | "reply" | "release" | "fix" | null;
    held: boolean;
    merging: boolean;
    runningRole: string | null;
    foreman: boolean;
    queued: boolean;
    waiting: boolean;
    unhandled: boolean;
    idleMinutes: number;
  };

/** A factory names its own roles, so this goes by the usual words for them. */
const stageOf = (role: string): State =>
  /review/i.test(role) ? "reviewing" : /plan|spec/i.test(role) ? "planning" : /test|verif/i.test(role) ? "checking" : "building";

export function classify(snapshot: Snapshot): State {
  const idle = snapshot.idleMinutes >= STALL_MINUTES;
  if (snapshot.kind === "request") {
    if (snapshot.state !== "running") return snapshot.state;
    return snapshot.running || !idle ? "intake" : "stalled";
  }
  const { state, commit, action, held, merging, runningRole, foreman, queued, waiting, unhandled } = snapshot;
  if (state === "cancelled") return "cancelled";
  // Merged without a commit landed nothing that can be named, so the owner looks.
  if (state === "merged") return commit ? "landed" : "blocked";
  if (held) return "held";
  if (merging) return "checking";
  if (runningRole !== null) return stageOf(runningRole);
  if (foreman) return "planning";
  if (state === "blocked") return action === "merge" ? "ready" : "blocked";
  if (queued || waiting) return "waiting";
  if (unhandled) return "planning";
  return idle ? "stalled" : "waiting";
}

/** What each state that needs an action asks for. */
const ACTIONS: Partial<Record<State, string>> = {
  asked: "answer",
  drafted: "hand_in",
  failed: "report",
  blocked: "report",
  held: "report",
  ready: "report",
  landed: "report",
  cancelled: "report",
  stalled: "recover",
};

const minutes = (from: string, now: Date) => (now.getTime() - new Date(from).getTime()) / 60_000;

/** The snapshot of a subject, the revision that it is read at, and since when nothing has happened to it. */
function read(db: Db, { subjectId, kind }: DelegatedWork, requests: Map<string, RequestRow>, now: Date) {
  if (kind === "request") {
    const row = requests.get(subjectId);
    // A handed-in request is done: its work orders are subjects of their own. A discarded one has none.
    if (!row || row.state === "handed_in" || row.state === "discarded") return;
    const snapshot: Snapshot = {
      kind, state: row.state, running: row.state === "running" && alive(row.runnerPid),
      idleMinutes: minutes(row.updatedAt, now),
    };
    return { snapshot, revision: requestRevision(row) ?? row.updatedAt, lastAt: row.updatedAt };
  }
  const facts = orderFacts(db, subjectId);
  if (!facts) return;
  const { lastAt, ...recorded } = facts;
  const snapshot: Snapshot = { kind, ...recorded, idleMinutes: minutes(lastAt, now) };
  return { snapshot, revision: orderRevision(db, subjectId)!, lastAt };
}

/** Where a delegated subject stands now, and the key and revision of that state; nothing for one that is not followed. */
export function currentState(db: Db, subjectId: string, now = new Date()) {
  const work = workOf(db, subjectId);
  const found = work && read(db, work, new Map(requestRows(db).map((row) => [row.requestId, row])), now);
  if (!work || !found) return;
  const state = classify(found.snapshot);
  return { work, state, stateKey: `${state}:${found.revision}`, revision: found.revision };
}

/** What the records say a subject has reached. */
function reached(db: Db, { subjectId, kind }: DelegatedWork, requests: Map<string, RequestRow>, packets: StoredPacket[]) {
  const names = packets.filter((packet) => packet.subjectId === subjectId).map(({ id }) => `packet ${id}`);
  if (kind === "request") {
    const row = requests.get(subjectId);
    if (!row) return names;
    names.push("submitted");
    if (row.entries.some((entry) => entry.kind === "order" || entry.kind === "feature")) names.push("drafted");
    if (row.state === "handed_in") names.push("handed in");
    return names;
  }
  const facts = orderFacts(db, subjectId);
  if (!facts) return names;
  const tasks = taskRows(db, subjectId);
  const passed = (stage: State) => tasks.some(({ role, state }) => state === "passed" && stageOf(role) === stage);
  if (tasks.length) names.push("planned");
  if (passed("building")) names.push("built");
  if (latestReview(db, subjectId)) names.push("reviewed");
  if (facts.state === "merged" && facts.commit) names.push("landed");
  if (facts.state === "cancelled") names.push("cancelled");
  return names;
}

/**
 * Brings the stored states of a repository's delegated work up to date, with a pending intent for each that needs one.
 * The outbox is read only as a sign of change: the records decide, so a missed or repeated event changes nothing.
 */
export function project(db: Db, repo: string, now = new Date()): void {
  transaction(db, () => {
    let cursor = supervisionCursor(db, repo);
    for (let more = true; more;) {
      const page = outboxPage(db, cursor, [repo]);
      cursor = page.reset ? 0 : page.cursor;
      more = page.reset || page.more;
    }

    const stored = new Map(supervisedRows(db, repo).map((row) => [row.subjectId, row]));
    const requests = new Map(requestRows(db).map((row) => [row.requestId, row]));
    const packets = packetRows(db, repo);
    for (const work of delegatedSubjects(db, repo)) {
      for (const name of reached(db, work, requests, packets)) {
        addMilestone(db, repo, work.subjectId, name, now.toISOString());
      }
      const found = read(db, work, requests, now);
      if (!found) continue;
      const { subjectId, grantId } = work;
      const { snapshot, revision, lastAt } = found;
      const state = classify(snapshot);
      const stateKey = `${state}:${revision}`;
      const before = stored.get(subjectId);
      stored.delete(subjectId);
      // When it would count as stalled, if nothing happens until then.
      let due = state !== "stalled" && classify({ ...snapshot, idleMinutes: STALL_MINUTES }) === "stalled"
        ? new Date(new Date(lastAt).getTime() + STALL_MINUTES * 60_000).toISOString()
        : null;
      // A stall that was woken and is one still when that is due goes to the owner.
      if (state === "stalled" && before?.stateKey === stateKey && before.due !== null) {
        if (before.due > now.toISOString()) due = before.due;
        else addIntent(db, { repo, subjectId, stateKey, kind: "escalate", at: now.toISOString() });
      }
      const since = before?.state === state ? before.since : now.toISOString();
      storeSupervised(db, { subjectId, repo, grantId, state, stateKey, since, due });
      staleIntents(db, subjectId, stateKey);
      stalePackets(db, subjectId, stateKey);
      const kind = ACTIONS[state];
      if (kind) addIntent(db, { repo, subjectId, stateKey, kind, at: now.toISOString() });
    }
    // Released by the owner, or finished as a request.
    for (const subjectId of stored.keys()) {
      dropSupervised(db, subjectId);
      staleIntents(db, subjectId, null);
      stalePackets(db, subjectId, null);
    }
    setSupervisionCursor(db, repo, cursor);
  });
}
