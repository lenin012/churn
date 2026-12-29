// Every statement that reads or writes `<state>/churn.sqlite` is here.
import { randomUUID } from "node:crypto";
import type { SQLOutputValue } from "node:sqlite";
import type { AdrNumbering, ModelPart } from "@churn/contracts";
import {
  findingsOf, isCharged, isPendingStop, latestReview, reviewState, shownSummary, type StopCause, unfinished,
} from "./db/attempts.ts";
import { type Db, now, transaction } from "./db/connection.ts";
import { nextEvent, wasDecided } from "./db/events.ts";
import { type DraftFeature, type DraftOrder, isLanding, landingOf, oneOrderFeature } from "./db/features.ts";
import { type RunResult, runningFullRun } from "./db/full-runs.ts";
import { homePatchOf } from "./db/home-patches.ts";
import { alive } from "./db/locks.ts";
import { foremanRun, type MergeFailure, mergeLives, mergeRefusal, mergeUnderWay, reviewRefusal } from "./db/merges.ts";
import {
  type BlockCause, insertOrder, isOwnerInput, type Order, orderById, orderRevision, type OwnerAction,
  type OwnerStep, ownerStep, type Provenance, waitsFor, withStep,
} from "./db/orders.ts";
import { openRevision, ownerGateRefusal, revisionRefusal } from "./db/owner-gates.ts";
import { ownerHold } from "./db/owner-stops.ts";
import { fileProof } from "./db/proofs.ts";
import { queuedTasks, startable } from "./db/queue.ts";
import { isMoved, recordTables } from "./db/repository-records.ts";
import {
  type Request, requestById, requestEntries, requestRevision, type RequestRow, requestRows,
} from "./db/requests.ts";
import { dropSupervised, staleIntents } from "./db/supervision.ts";
import { addTask } from "./db/tasks.ts";
import { groupState, lineTickets, occupies, projectedLine, type Ticket } from "./db/test-line.ts";
import type { Grant } from "./delegation.ts";
import { type Finding, findingLines } from "./review-findings.ts";
import { TOO_LARGE } from "./review.ts";

export { migrations } from "./db/migrations.ts";
export {
  type Db, openAsIs, openDb, openDbForReading, openDbToResolve, readSnapshot, SchemaMismatch, schemaVersion, transaction,
} from "./db/connection.ts";
export { type KeyedCommand, once, outboxAfter, outboxPage, savedResult } from "./db/outbox.ts";
export { attemptByEvent, type Claim, claimAttempt, type Claimed, type StartAllowance } from "./db/attempt-claims.ts";
export {
  allowanceEndedBefore, addPiRun, attemptOrder, endedReview, failRun, finishAttempt, isLaunched, isStopped, latestReview,
  markStopped, newestAttempt, newestPassedReport, newestPassedRun, orderTitle, type PiRun, recordResult, setAttemptGroup,
  setBaseCommit, setHeadCommit, setLaunched, setNotStarted, setPreTurn, setStarter, setTerminal, settleLost,
  settleNotStarted, settleRejected, settleStopped, settleUnbegun, stageReports, type StopCause, type Usage,
  pendingStops, unfinishedAttempts,
} from "./db/attempts.ts";
export {
  failedChecks, fileProof, findPass, hasPassingProof, type Proof, recordGateRun, recordPass, recordProof, requiredChecks,
} from "./db/proofs.ts";
export {
  type BlockCause, blockOrder, createOrder, foremanOrder, hasOrder, hasRecords, mergedCommit, type Order, orderById,
  orderFiles, orderOfAttempt, orderPin, orderRevision, ordersInLane, type OwnerAction, type OwnerStep, type Provenance,
  repairStep, replyStep, unfinishedOrders, waitsFor,
} from "./db/orders.ts";
export {
  type DefaultLanding, defaultLanding, firstPassEvidence, type RestoredMetric, setDefaultLanding, setRestoredLanding,
  setRestoredMetric, setRestoredUsage, usageToRestore,
} from "./db/metrics.ts";
export {
  adrNumbersOf, type DraftFeature, type DraftOrder, type FeatureBrief, featureOf, isLanding, landingOf, oneOrderFeature,
  type ReservedAdr, setFeatureBase, setLanding, setOneOrderFeature,
} from "./db/features.ts";
export {
  claimLeadRun, endLeadRun, heldForLead, leadRuns, passLeadRun, queueDigest, releasedOrders, setLeadWaits, unhandledOrders,
} from "./db/lead.ts";
export { cancelOrder, cancelTargets, HELD, holdOrder, ownerHold, releaseOrder, retireTask } from "./db/owner-stops.ts";
export {
  addInput, approvedOwnerGate, hasOwnerGateRecord, isRevision, openOwnerGate, openRevision, ownerDirections,
  ownerRevisions, pendingOwnerGate, reopenDelegated,
} from "./db/owner-gates.ts";
export {
  type Event, type GateInput, nextEvent, originEvent, recordDecision, settleEvent, wasDecided,
} from "./db/events.ts";
export { alive, lock, locked, startTime } from "./db/locks.ts";
export {
  grantOrder, grantTurn, groupState, joinLine, lineRepos, lineTickets, projectedLine, removeTicket, runnerLives,
  setTicketGroup, type Ticket,
} from "./db/test-line.ts";
export {
  approveHomePatch, completeHomePatch, homePatchOf, isLastTask, proposeHomePatch, readyHomePatches,
} from "./db/home-patches.ts";
export { addReviewedTask, addTask, blockRejected, REJECTIONS, taskRows } from "./db/tasks.ts";
export {
  claimTask, putBack, type QueuedCandidate, queuedCandidates, queuedStart, recheckClaim, runningFactories,
  unstartedAttempt,
} from "./db/queue.ts";
export {
  addAnswer, createRequest, type DelegatedAnswer, failRequest, finishRequest, hasRequest, laneDefinitionOf, refreshDraft,
  type Request, requestById, requestEntries, requestRevision, type RequestRow, requestRows, setRunner,
  storeTakenDefaults, takenDefaults,
} from "./db/requests.ts";
export {
  boundGrants, confirmationById, countRetries, delegatedLandings, delegatedRepos, delegatedSubjects, type DelegatedWork,
  grantById, grantOperations, grantRows, grantWork, insertConfirmation, insertGrant, insertOperation, insertReservation,
  landedFacts, linkWork, operationById, releaseWork, reservationById, reservedBy, settleReservation,
  type StoredOperation, unfinishedWork, updateGrant, useConfirmation, workOf,
} from "./db/delegation.ts";
export {
  addIntent, dropSupervised, type Intent, intentById, pendingIntents, setDue, setIntent, setSupervisionCursor,
  staleIntents, storeSupervised, type Supervised, supervisedRows, supervisionCursor, supervisionDue,
} from "./db/supervision.ts";
export { recordTables } from "./db/repository-records.ts";
export {
  addForemanRun, addMerge, deadMerges, fixStep, foremanRun, hasMerge, mergeDecided, type MergeFailure, type Merger,
  mergeRefusal, mergeUnderWay, newestCheckFailure, recordMergeFailure, removeForemanRun, removeMerge, restartMerge,
  setMergeChecking, unverified, blockIfIdle, mergeRecord, setMerged, settleUnlessHeld,
} from "./db/merges.ts";
export {
  addPendingLanding, addRuntimeWait, dropPendingLanding, dropRuntimeWait, pendingLandings, pendingRuntimeWaits,
  type RuntimeWait, runtimeWait, runtimeWaits, runtimeWaitsAsIs, setLandingLanded, setRuntimeWaitLanded,
  setRuntimeWaitReason,
} from "./db/runtime-waits.ts";
export {
  applyFullFailure, applyFullPass, claimRun, endRun, fullCheckProject, fullCheckRecords, fullCheckRepos, fullRun,
  isFullRunDue, isRepairRequest, optInFullChecks, optOutFullChecks, recoverRun, type RunResult, runningFullRun,
  setPeriodRequest, setRunCommit, setRunGroup, spendLanding, unspentLandings,
} from "./db/full-runs.ts";

/** Everything the roster shows, newest work order first. */
export function rosterRows(db: Db) {
  const orders = db.prepare(
    `SELECT order_id, repo, slug, title, state, reason, owner_action, branch, merged_commit, created_at, updated_at,
       home_commit, lane
     FROM orders
     ORDER BY created_at DESC, rowid DESC`,
  );
  const tasks = db.prepare("SELECT task_id, n, role, brief, state, checks FROM tasks WHERE order_id = ? ORDER BY n");
  const attempts = db.prepare(
    `SELECT attempt_id, terminal, result, stopped_by, outcome, summary, findings, changed_lines, minutes, started_at,
       ended_at, head_commit
     FROM attempts WHERE task_id = ? ORDER BY rowid`,
  );
  const proofs = db.prepare(
    "SELECT name, passed, timed_out, commit_sha, ran_at, log_path FROM proofs WHERE order_id = ? AND commit_sha = ?",
  );
  const queued = db.prepare("SELECT 1 FROM queued_starts WHERE order_id = ?");
  const startableRole = db.prepare(`SELECT role FROM ${queuedTasks} WHERE order_id = ? AND ${startable}`);
  const failed = db.prepare(
    `SELECT json_extract(payload, '$.cause') AS cause, created_at AS at FROM events
     WHERE order_id = ? AND kind = 'merge_failed' ORDER BY rowid DESC LIMIT 1`,
  );
  // A merge holds wake.lock until it ends, so a reply settled after it landed was never put to the model.
  const lateReplies = db.prepare(
    `SELECT event_id FROM events WHERE order_id = ? AND ${isOwnerInput} AND (settled_at IS NULL OR settled_at > ?)`,
  );
  const lines = new Map<string, Ticket[]>();
  /** The order's lowest place in its repository's line, from 1. A ticket that a sweep would remove holds none. */
  const linePlace = (repo: string, orderId: string) => {
    let line = lines.get(repo);
    if (!line) lines.set(repo, (line = projectedLine(db, repo)));
    const at = line.findIndex((ticket) => ticket.orderId === orderId);
    return at < 0 ? null : at + 1;
  };
  // One transaction, so that the parts agree with each other.
  return transaction(db, () =>
    orders.all().map((order) => {
      const hold = ownerHold(db, order.order_id as string) ?? null;
      // Only here: what the stored step says still decides what a reply may do.
      const step: OwnerStep | undefined = hold
        ? { action: { kind: "release" }, next: order.reason === null ? undefined : `\`churn release ${order.order_id}\`` }
        : ownerStep(order);
      return {
        ...order,
        home_patch: homePatchOf(db, order.order_id as string) ?? null,
        hold,
        reason: step?.next ? withStep(order.reason as string, step.next) : order.reason,
        // The two parts of `reason`, apart, for `driver-floor --details`.
        recordedReason: order.reason,
        next: step?.next ?? null,
        ownerAction: step?.action ?? null,
        linePlace: linePlace(order.repo as string, order.order_id as string),
        mergeable: !mergeRefusal(db, order.order_id as string, "owner"),
        queued: Boolean(queued.get(order.order_id!)),
        queuedRole: (startableRole.get(order.order_id!)?.role as string | undefined) ?? null,
        waitsFor: waitsFor(db, order.order_id as string),
        merge: mergeUnderWay(db, order.order_id as string) ?? null,
        mergeFailure: (order.state === "open" && failed.get(order.order_id!)) || null,
        unreadReply:
          order.state === "merged" &&
          lateReplies.all(order.order_id!, order.updated_at!).some((reply) => !wasDecided(db, reply.event_id as string)),
        foreman: foremanRun(db, order.order_id as string) ?? null,
        feature: landingOf(db, order.order_id as string) ?? null,
        tasks: tasks.all(order.order_id!).map((task) => {
          const own: Record<string, SQLOutputValue>[] = attempts.all(task.task_id!).map(({ findings, ...attempt }) => (
            { ...attempt, summary: shownSummary({ summary: attempt.summary, findings }) }
          ));
          const head = own.findLast((attempt) => attempt.head_commit)?.head_commit;
          const names: string[] = JSON.parse(task.checks as string);
          const current = head ? proofs.all(order.order_id!, head) : [];
          return {
            ...task,
            attempts: own,
            proofs: names.flatMap((name) =>
              current.filter((proof) =>
                proof.name === name || (String(proof.name).startsWith(fileProof(name, "")) && !names.includes(String(proof.name))),
              ),
            ),
          };
        }),
      };
    }),
  );
}

/**
 * Creates the work orders of a waiting draft, and marks the request handed in. One that already is gives none.
 * `ordersOf` must list an order after those it waits for. With `featureOfDraft`, the orders are slices of the feature
 * that it gives, and the last order returned lands the feature once every slice has merged.
 */
export function handIn(
  db: Db,
  requestId: string,
  factory: {
    id: string;
    hash: string;
    leadPid?: number;
    homeCommit?: string | null;
    lane?: string | null;
    homePatch?: boolean;
    reviewedPatch?: boolean;
    provenance?: Provenance;
    /** `highest` is the highest ADR number on the default branch. It is read only for an order that writes an ADR. */
    adrNumbering?: AdrNumbering & { highest: () => number };
  },
  ordersOf: (entries: RequestRow["entries"]) => DraftOrder[],
  featureOfDraft?: (entries: RequestRow["entries"]) => DraftFeature | undefined,
): { orderId: string; slug: string; waits: boolean }[] {
  return transaction(db, () => {
    const { repo, state } = requestById(db, requestId);
    if (state === "handed_in") return [];
    if (state !== "drafted") throw new Error(`request ${requestId} is ${state}`);
    const made = new Map<string, string>();
    const entries = requestEntries(db, requestId);
    const feature = featureOfDraft?.(entries);
    if (feature) {
      db.prepare("INSERT INTO features (request_id, repo, title, target, brief, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(
        requestId, repo, feature.title, feature.target, JSON.stringify(feature.brief), now());
    }
    let highest: number | undefined;
    const reserveAdrs = (orderId: string, adrs: string[]) => {
      // A draft that was stored before blank descriptions were refused takes no number for one.
      const decisions = adrs.filter((decision) => decision.trim());
      if (!factory.adrNumbering || !decisions.length) return;
      const { directory, filenamePattern } = factory.adrNumbering;
      highest ??= factory.adrNumbering.highest();
      // By the factory and not the repository's path, which a moved checkout changes.
      const { reserved } = db
        .prepare("SELECT MAX(number) AS reserved FROM adr_numbers JOIN orders USING (order_id) WHERE factory = ?")
        .get(factory.id)!;
      const first = Math.max(highest, Number(reserved ?? 0)) + 1;
      const insert = db.prepare(
        `INSERT INTO adr_numbers (order_id, number, decision, directory, filename_pattern, reserved_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      );
      decisions.forEach((decision, index) => {
        insert.run(orderId, first + index, decision, directory, filenamePattern, now());
      });
    };
    const orders = ordersOf(entries).map(({ id, after, adrs = [], ...order }) => {
      const dependsOn = [...new Set(after)].map((other) => made.get(other)!);
      const { orderId, slug } = insertOrder(db, {
        ...order, factory: factory.id, repo, direct: false, definitionHash: factory.hash, dependsOn, leadPid: factory.leadPid,
        homeCommit: factory.homeCommit, lane: factory.lane, homePatch: factory.homePatch, reviewedPatch: factory.reviewedPatch,
        provenance: factory.provenance,
      });
      made.set(id, orderId);
      reserveAdrs(orderId, adrs);
      if (feature) {
        db.prepare("INSERT INTO feature_slices (order_id, feature_id, slice_id) VALUES (?, ?, ?)").run(orderId, requestId, id);
      }
      return { orderId, slug, waits: dependsOn.length > 0 };
    });
    if (feature) {
      const { role, brief, checks, ...order } = feature.landing;
      const { orderId, slug, eventId } = insertOrder(db, {
        ...order, factory: factory.id, repo, direct: false, definitionHash: factory.hash, dependsOn: [...made.values()],
        kind: "feat", need: feature.brief.need, leadPid: factory.leadPid, homeCommit: factory.homeCommit, lane: factory.lane,
        provenance: factory.provenance,
      });
      const n = addTask(db, orderId, { role, brief, checks });
      // Its first task starts once the slices have merged, without asking the foreman.
      db.prepare("INSERT INTO queued_starts (order_id, n, event_id, queued_at) VALUES (?, ?, ?, ?)").run(
        orderId, n, eventId, now());
      db.prepare("UPDATE features SET landing_order_id = ? WHERE request_id = ?").run(orderId, requestId);
      orders.push({ orderId, slug, waits: true });
    }
    const link = db.prepare("INSERT INTO request_orders (order_id, request_id) VALUES (?, ?)");
    for (const { orderId } of orders) link.run(orderId, requestId);
    db.prepare("UPDATE requests SET state = 'handed_in', lane = ?, updated_at = ? WHERE request_id = ?")
      .run(factory.lane ?? null, now(), requestId);
    return orders;
  });
}

/** What the foreman is told about a work order. */
export function orderHistory(db: Db, orderId: string, { gate = false } = {}) {
  return transaction(db, () => {
    const first = db
      .prepare("SELECT event_id, payload, created_at FROM events WHERE order_id = ? AND kind = 'input' ORDER BY rowid LIMIT 1")
      .get(orderId);
    const input = first
      ? (JSON.parse(first.payload as string) as { direct?: boolean; provenance?: Provenance })
      : undefined;
    // A handed-in request is never updated again, so this is when it was handed in.
    const request = db
      .prepare(
        `SELECT origin, updated_at AS at, requests.lane FROM request_orders JOIN requests USING (request_id)
         WHERE order_id = ?`,
      )
      .get(orderId);
    const attempts = db
      .prepare(
        `SELECT attempt_id, task_id, result, outcome, summary, findings, head_commit, ${isCharged} AS charged
         FROM attempts WHERE order_id = ? ORDER BY rowid`,
      )
      .all(orderId);
    const commit = attempts.findLast((attempt) => attempt.head_commit)?.head_commit as string | undefined;
    return {
      order: orderById(db, orderId),
      firstInput: first?.event_id as string | undefined,
      direct: Boolean(input?.direct),
      provenance: input?.provenance,
      createdAt: first?.created_at as string | undefined,
      request: request && ({ ...request } as { origin: Request["origin"]; at: string; lane: string | null }),
      tasks: db
        .prepare(
          `SELECT task_id, n, role, stage, state, brief, retired_by, retired_at, retired_reason FROM tasks
           WHERE order_id = ? ORDER BY n`,
        )
        .all(orderId)
        .map((task) => ({
          n: task.n as number,
          role: task.role as string,
          stage: task.stage as string | null,
          state: task.state as string,
          retired: task.retired_at === null
            ? null
            : { by: task.retired_by as string, at: task.retired_at as string, reason: task.retired_reason as string },
          brief: task.brief as string,
          used: attempts.filter((a) => a.task_id === task.task_id && a.charged).length,
          attempts: attempts
            .filter((a) => a.task_id === task.task_id)
            .map((a) => ({
              attemptId: a.attempt_id as string,
              result: a.result as string,
              outcome: a.outcome as string | null,
              summary: shownSummary(a),
            })),
        })),
      newestAttempt: attempts.at(-1)?.attempt_id as string | undefined,
      ...reviewState(db, orderId),
      revision: openRevision(db, orderId),
      approvalCounts: !openRevision(db, orderId) && !reviewRefusal(db, orderId),
      ungated: ownerGateRefusal(db, orderId, gate) ?? revisionRefusal(db, orderId, true),
      landing: isLanding(db, orderId),
      verifier: oneOrderFeature(db, orderId)?.verifier,
      commit,
      proofs: db
        .prepare("SELECT name, passed FROM proofs WHERE order_id = ? AND commit_sha = ? ORDER BY rowid")
        .all(orderId, commit ?? "")
        .map((proof) => ({ name: proof.name as string, passed: Boolean(proof.passed) })),
    };
  });
}

/**
 * Ends a request that was not handed in. Its record stays. Returns the process group of its runner, unless that is this
 * process. One without a start time is never signalled, so it is returned only for a request that was running, whose
 * curator may still run.
 */
export function discardRequest(db: Db, requestId: string): Pick<Ticket, "group" | "groupStarted"> | undefined {
  return transaction(db, () => {
    const { state } = requestById(db, requestId);
    if (state === "handed_in") {
      const orders = db.prepare(
        `SELECT order_id FROM request_orders WHERE request_id = ?1
         UNION SELECT order_id FROM one_order_features WHERE request_id = ?1
         UNION SELECT landing_order_id FROM features WHERE request_id = ?1 AND landing_order_id IS NOT NULL
         UNION SELECT order_id FROM feature_slices WHERE feature_id = ?1`,
      ).all(requestId).map((row) => row.order_id as string);
      throw new Error(orders.length
        ? `request ${requestId} is handed_in. Cancel its work orders with \`churn cancel <order id>\`: ${orders.join(", ")}`
        : `request ${requestId} is handed_in, and no record links it to its work orders. Find them with \`churn roster\``);
    }
    if (state === "discarded") throw new Error(`request ${requestId} is discarded`);
    const { pid, started } = db
      .prepare("SELECT runner_pid AS pid, runner_started AS started FROM requests WHERE request_id = ?")
      .get(requestId) as { pid: number; started: string | null };
    db.prepare("UPDATE requests SET state = 'discarded', updated_at = ? WHERE request_id = ?").run(now(), requestId);
    dropSupervised(db, requestId);
    staleIntents(db, requestId, null);
    stalePackets(db, requestId, null);
    if (pid === process.pid || (started === null && state !== "running")) return;
    return { group: pid, groupStarted: started };
  });
}

/** The work order or request that an operation names, or nothing for one that does not exist yet. */
export function targetOf(db: Db, id: string): { repo: string; revision?: string; requestId?: string } | undefined {
  const order = db.prepare("SELECT repo FROM orders WHERE order_id = ?").get(id);
  if (order) {
    const made = db.prepare("SELECT request_id FROM request_orders WHERE order_id = ?").get(id);
    return { repo: order.repo as string, revision: orderRevision(db, id), requestId: made?.request_id as string | undefined };
  }
  const request = requestRows(db).find((row) => row.requestId === id);
  return request && { repo: request.repo, revision: requestRevision(request), requestId: id };
}

/** The recorded facts of a delegated work order, none of them read from its text. */
export function orderFacts(db: Db, orderId: string) {
  const row = db
    .prepare("SELECT order_id, state, reason, owner_action, merged_commit, updated_at FROM orders WHERE order_id = ?")
    .get(orderId);
  if (!row) return;
  const lastAt = db
    .prepare(
      `SELECT max(at) AS at FROM (
         SELECT created_at AS at FROM events WHERE order_id = ?1
         UNION ALL SELECT coalesce(ended_at, started_at) FROM attempts WHERE order_id = ?1)`,
    )
    .get(orderId)!.at as string | null;
  const running = db
    .prepare("SELECT role FROM tasks WHERE order_id = ? AND state = 'running' AND retired_at IS NULL ORDER BY n")
    .get(orderId);
  return {
    state: row.state as Order["state"],
    commit: row.merged_commit as string | null,
    action: ownerStep(row)?.action.kind ?? null,
    held: Boolean(ownerHold(db, orderId)),
    merging: Boolean(mergeUnderWay(db, orderId)),
    runningRole: (running?.role as string | undefined) ?? null,
    foreman: Boolean(foremanRun(db, orderId)),
    queued: Boolean(db.prepare("SELECT 1 FROM queued_starts WHERE order_id = ?").get(orderId)),
    waiting: waitsFor(db, orderId).length > 0,
    unhandled: Boolean(nextEvent(db, orderId)),
    lastAt: lastAt !== null && lastAt > (row.updated_at as string) ? lastAt : (row.updated_at as string),
  };
}

export interface StoredPacket {
  id: string;
  repo: string;
  grantId: string;
  subjectId: string;
  stateKey: string;
  body: unknown;
  state: "open" | "resolved" | "stale";
  resolution: string | null;
}

/**
 * What was refused for one of these reasons is pending again, and its open packets are out of date. A project or session
 * bound narrows every grant of the repository, so it revives the work of all.
 */
export function reviveIntents(db: Db, { repo, level, grantId }: Grant, codes: string[]): void {
  const stopped = `state = 'open' AND repo = ?1 AND (?2 IS NULL OR grant_id = ?2)
    AND json_extract(body, '$.why.code') IN (SELECT value FROM json_each(?3))`;
  const of = [repo, level === "outcome" ? grantId : null, JSON.stringify(codes)];
  db.prepare(
    `UPDATE intents SET state = 'pending' WHERE state = 'refused'
     AND (subject_id, state_key) IN (SELECT subject_id, state_key FROM packets WHERE ${stopped})`,
  ).run(...of);
  db.prepare(`UPDATE packets SET state = 'stale', resolved_at = ?4 WHERE ${stopped}`).run(...of, now());
}

/**
 * One packet for a subject's state: a second one of the same is not stored, unless the first is out of date. It then has
 * a new id, so that the owner is told of it again.
 */
export function addPacket(
  db: Db,
  packet: { repo: string; grantId: string; subjectId: string; stateKey: string; body: unknown },
): void {
  db.prepare(
    `INSERT INTO packets (id, repo, grant_id, subject_id, state_key, body, state, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 'open', ?) ON CONFLICT (subject_id, state_key) DO UPDATE SET id = excluded.id,
       grant_id = excluded.grant_id, body = excluded.body, state = 'open', resolution = NULL,
       created_at = excluded.created_at, resolved_at = NULL WHERE packets.state = 'stale'`,
  ).run(randomUUID(), packet.repo, packet.grantId, packet.subjectId, packet.stateKey, JSON.stringify(packet.body), now());
}

export function packetRows(db: Db, repo: string): StoredPacket[] {
  return db
    .prepare(
      `SELECT id, repo, grant_id AS grantId, subject_id AS subjectId, state_key AS stateKey, body, state, resolution
       FROM packets WHERE repo = ? ORDER BY rowid`,
    )
    .all(repo)
    .map((row) => ({ ...row, body: JSON.parse(row.body as string) }) as unknown as StoredPacket);
}

export function packetById(db: Db, id: string): StoredPacket | undefined {
  const repo = db.prepare("SELECT repo FROM packets WHERE id = ?").get(id)?.repo as string | undefined;
  return repo === undefined ? undefined : packetRows(db, repo).find((packet) => packet.id === id);
}

export function closePacket(db: Db, id: string, state: "resolved" | "stale", resolution: string | null): void {
  db.prepare("UPDATE packets SET state = ?, resolution = ?, resolved_at = ? WHERE id = ? AND state = 'open'")
    .run(state, resolution, now(), id);
}

/** What is open of a subject and is not about `stateKey` is of a state that has passed. */
export function stalePackets(db: Db, subjectId: string, stateKey: string | null): void {
  db.prepare("UPDATE packets SET state = 'stale', resolved_at = ? WHERE subject_id = ? AND state = 'open' AND state_key IS NOT ?")
    .run(now(), subjectId, stateKey);
}

/** What a packet tells of a blocked order: recorded fields, and texts that are only data. */
export function blockFacts(db: Db, orderId: string) {
  const row = db.prepare("SELECT reason, block_cause FROM orders WHERE order_id = ?").get(orderId);
  return {
    cause: (row?.block_cause ?? null) as BlockCause | null,
    reason: (row?.reason ?? null) as string | null,
    attempts: db
      .prepare(
        `SELECT attempt_id AS attempt, result, outcome, summary, findings FROM attempts WHERE order_id = ?
         ORDER BY rowid DESC LIMIT 5`,
      )
      .all(orderId)
      .map(({ findings, ...attempt }) =>
        ({ ...attempt, summary: shownSummary({ summary: attempt.summary, findings }) }) as
          { attempt: string; result: string; outcome: string | null; summary: string | null }),
    failedChecks: db
      .prepare(
        `SELECT name, log_path AS log FROM proofs WHERE order_id = ? AND NOT passed
         AND commit_sha = (SELECT commit_sha FROM proofs WHERE order_id = ?1 ORDER BY rowid DESC LIMIT 1)`,
      )
      .all(orderId)
      .map((proof) => ({ ...proof }) as { name: string; log: string }),
  };
}

export function addMilestone(db: Db, repo: string, subjectId: string, name: string, at: string): void {
  db.prepare("INSERT INTO milestones (repo, subject_id, name, at) VALUES (?, ?, ?, ?) ON CONFLICT (subject_id, name) DO NOTHING")
    .run(repo, subjectId, name, at);
}

/** The milestones of all work ever delegated under a grant. */
export function milestoneRows(db: Db, grantId: string): { subject: string; name: string; at: string }[] {
  return db
    .prepare(
      `SELECT subject_id AS subject, name, at FROM milestones
       WHERE subject_id IN (SELECT subject_id FROM delegated_work WHERE grant_id = ?) ORDER BY rowid`,
    )
    .all(grantId)
    .map((row) => ({ ...row }) as { subject: string; name: string; at: string });
}

/** The work orders and request ids of a repository. `sharedSlug` says that another repository's order has the slug too. */
export function recordsOf(db: Db, repo: string) {
  return transaction(db, () => ({
    orders: db
      .prepare(
        `SELECT order_id, slug, factory, created_at,
           EXISTS (SELECT 1 FROM orders other WHERE other.slug = orders.slug AND other.repo != orders.repo) AS shared_slug
         FROM orders WHERE repo = ? ORDER BY rowid`,
      )
      .all(repo)
      .map((row) => ({
        orderId: row.order_id as string,
        slug: row.slug as string,
        factory: row.factory as string,
        createdAt: row.created_at as string,
        sharedSlug: Boolean(row.shared_slug),
      })),
    requests: db
      .prepare("SELECT request_id FROM requests WHERE repo = ? ORDER BY rowid")
      .all(repo)
      .map((row) => row.request_id as string),
  }));
}

/** Why the records of a repository cannot move now, or nothing if they can. */
export function moveRefusal(db: Db, repo: string): string | undefined {
  return transaction(db, () => {
    // A blocked order moves, and can be answered in its new place.
    const open = db.prepare("SELECT order_id FROM orders WHERE repo = ? AND state = 'open'").get(repo);
    if (open) return `work order ${open.order_id} is open`;
    return runningRefusal(db, repo);
  });
}

/** What runs for the repository now, or nothing: a task, a merge, a ticket of the test line, a full run, or the curator. */
export function runningRefusal(db: Db, repo: string): string | undefined {
  return transaction(db, () => {
    // A blocked order can still have a live worker.
    const task = db
      .prepare("SELECT task_id FROM tasks JOIN orders USING (order_id) WHERE repo = ? AND tasks.state = 'running'")
      .get(repo);
    if (task) return `task ${task.task_id} is running`;
    // A dead merge too, because a reconcile starts it again.
    const merge = db.prepare("SELECT order_id FROM merges JOIN orders USING (order_id) WHERE repo = ?").get(repo);
    if (merge) return `work order ${merge.order_id} has a merge that has not ended`;
    const ticket = lineTickets(db, repo).find(occupies);
    if (ticket) return `work order ${ticket.orderId} is in the test line`;
    const run = runningFullRun(db, repo);
    if (run?.lives) return `a full run of ${run.commit ?? repo} is under way`;
    const request = db
      .prepare("SELECT request_id, runner_pid FROM requests WHERE repo = ? AND state = 'running'")
      .all(repo)
      .find((row) => alive(row.runner_pid as number));
    return request && `the curator is running on request ${request.request_id}`;
  });
}

/** `moveRefusal`, and also a blocked order: one from before a project home could not continue with one. */
export function quietRefusal(db: Db, repo: string): string | undefined {
  return transaction(db, () => {
    const blocked = db.prepare("SELECT order_id FROM orders WHERE repo = ? AND state = 'blocked'").get(repo);
    return moveRefusal(db, repo) ?? (blocked && `work order ${blocked.order_id} is blocked`);
  });
}

/** Deletes children first. Call inside a transaction. */
function deleteRecords(db: Db, ids: string) {
  for (const [table, where] of recordTables.toReversed()) db.prepare(`DELETE FROM ${table} WHERE ${where}`).run(ids);
}

/** A copy of a row whose file paths are those of its new place. */
function movedRow(table: string, row: Record<string, SQLOutputValue>, newPath: (path: string) => string) {
  const moved = { ...row };
  if (table === "attempts") moved.run_dir = newPath(row.run_dir as string);
  if (table === "proofs" || table === "check_passes") moved.log_path = newPath(row.log_path as string);
  if (table === "home_patches") {
    for (const column of ["patch_path", "proposed_path"]) {
      if (row[column] !== null) moved[column] = newPath(row[column] as string);
    }
  }
  // A wake reads these logs when it starts a worker.
  if (table === "events" && row.kind === "merge_failed") {
    const payload = JSON.parse(row.payload as string) as MergeFailure;
    if (payload.cause === "check") {
      for (const check of payload.checks) check.logPath = newPath(check.logPath);
      moved.payload = JSON.stringify(payload);
    }
  }
  // The new database gives its own numbers.
  if (table === "outbox" || table === "test_line") delete moved.seq;
  // So a cursor of the old numbers starts again.
  if (table === "supervision") moved.cursor = 0;
  return moved;
}

/**
 * Copies the records of these order and request ids, replacing what `to` already has of them, such as after a killed
 * run. Refuses when `to` has another work order under one of the ids.
 */
export function copyRecords(from: Db, to: Db, ids: string[], newPath: (path: string) => string) {
  const moved = JSON.stringify(ids);
  transaction(to, () => {
    const other = to.prepare("SELECT 1 FROM orders WHERE order_id = ? AND (repo != ? OR created_at != ?)");
    const orders = from.prepare(`SELECT order_id, repo, created_at FROM orders WHERE ${isMoved("order_id")}`).all(moved);
    for (const { order_id, repo, created_at } of orders) {
      if (other.get(order_id!, repo!, created_at!)) throw new Error(`another work order ${order_id} is there already`);
    }
    deleteRecords(to, moved);
    for (const [table, where] of recordTables) {
      // Another repository may already use the keys of these two.
      const insert = table === "command_keys" || table === "foreman_merges" ? "INSERT OR IGNORE" : "INSERT";
      // In rowid order, by which events, attempts, and entries are read.
      for (const found of from.prepare(`SELECT * FROM ${table} WHERE ${where} ORDER BY rowid`).all(moved)) {
        const row = movedRow(table, found, newPath);
        const columns = Object.keys(row);
        to.prepare(`${insert} INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`)
          .run(...Object.values(row));
      }
    }
  });
}

export function dropRecords(db: Db, ids: string[]) {
  transaction(db, () => deleteRecords(db, JSON.stringify(ids)));
}

/** What `driver-floor --details` traces of each work order beyond its roster row. Only reads. */
export function traceRows(db: Db) {
  const orders = db.prepare("SELECT order_id AS orderId, need FROM orders");
  const handedIn = db.prepare("SELECT request_id FROM request_orders WHERE order_id = ?");
  const feature = db.prepare("SELECT request_id FROM one_order_features WHERE order_id = ?");
  const hold = db.prepare(
    "SELECT held_by AS heldBy, at, until, released_at AS releasedAt FROM holds WHERE order_id = ?",
  );
  const waits = db.prepare(
    `SELECT depends_on AS "order", order_dependencies.reason, orders.state FROM order_dependencies
     LEFT JOIN orders ON orders.order_id = depends_on WHERE order_dependencies.order_id = ?`,
  );
  const failed = db.prepare(
    `SELECT json_extract(payload, '$.cause') AS cause, created_at AS at FROM events
     WHERE order_id = ? AND kind = 'merge_failed' ORDER BY rowid DESC`,
  );
  return orders.all().map(({ orderId, need }) => ({
    orderId: orderId as string,
    need: need as string | null,
    // Both links, so that records that disagree are both seen.
    requests: [...new Set([handedIn.get(orderId!), feature.get(orderId!)].flatMap((row) => (row ? [row.request_id as string] : [])))],
    hold: hold.get(orderId!) ?? null,
    waits: waits.all(orderId!),
    failedMerges: failed.all(orderId!),
  }));
}

/** Work that a row says may be going on. `factory` is null where the row names none. */
export interface Active {
  operation: string;
  id: string;
  factory: string | null;
  /** Its process is gone. */
  dead?: true;
}

/**
 * Of any schema version: a table or column that an older one lacks holds no work. Only reads. A full run is left out,
 * because an update must not wait for it.
 */
export function activeRows(db: Db): Active[] {
  const tables = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all().map((row) => row.name));
  // `*`, because an older schema may lack some of the columns.
  const all = (table: string, sql: string) => (tables.has(table) ? db.prepare(sql).all() : []);
  const active = (operation: string, id: SQLOutputValue, factory: SQLOutputValue, dead = false): Active => ({
    operation, id: String(id), factory: factory as string | null, ...(dead && { dead: true as const }),
  });
  const ticketOf = (row: Record<string, SQLOutputValue>) => ({
    group: (row.group_pid ?? null) as number | null,
    groupStarted: (row.group_started ?? null) as string | null,
  });

  const attempts = all("attempts",
    `SELECT attempts.*, factory FROM attempts JOIN orders USING (order_id) WHERE attempt_id IN (
       SELECT attempt_id FROM attempts WHERE (${unfinished}) OR (${isPendingStop})
       UNION SELECT (SELECT attempt_id FROM attempts WHERE task_id = tasks.task_id ORDER BY rowid DESC LIMIT 1)
       FROM tasks WHERE state = 'running')`,
  ).map((row) => active("attempt", row.attempt_id!, row.factory!,
    !alive(row.starter_pid as number) && groupState(ticketOf(row)) === "ended"));
  const merges = all("merges", "SELECT merges.*, factory FROM merges JOIN orders USING (order_id)").map((row) =>
    active(row.doing === "waiting" ? "waiting merge" : "merge", row.order_id!, row.factory!,
      !mergeLives(row.pid as number, (row.started ?? null) as string | null)));
  const tickets = all("test_line", "SELECT test_line.*, factory FROM test_line JOIN orders USING (order_id)")
    .filter((row) =>
      occupies({ pid: row.pid as number, started: row.started as string | null, ...ticketOf(row) } as Ticket))
    .map((row) => active("test line", row.order_id!, row.factory!));
  const requests = all("requests", "SELECT * FROM requests WHERE state = 'running'")
    .filter((row) => alive(row.runner_pid as number))
    .map((row) => active("curator", row.request_id!, null));
  const leads = all("orders", "SELECT * FROM orders")
    .filter((row) => row.lead_pid != null && alive(row.lead_pid as number))
    .map((row) => active("lead", row.order_id!, row.factory!));
  return [...attempts, ...merges, ...tickets, ...requests, ...leads];
}

/** The repositories with work that goes on: an open or blocked order, or a running request. */
export function openRepos(db: Db): string[] {
  const sql = "SELECT repo FROM orders WHERE state IN ('open', 'blocked') UNION SELECT repo FROM requests WHERE state = 'running'";
  return db.prepare(sql).all().map((row) => row.repo as string);
}

/** The repositories that have a work order or a request. */
export function recordRepos(db: Db): string[] {
  return db.prepare("SELECT repo FROM orders UNION SELECT repo FROM requests UNION SELECT repo FROM full_check_projects")
    .all()
    .map((row) => row.repo as string);
}

/**
 * What `churn timing` reads: every work order with the feature it belongs to, its attempts, its merges' checks, and the
 * curator and foreman runs.
 */
export function timingRecords(db: Db) {
  const all = <T>(sql: string) => db.prepare(sql).all().map((row) => ({ ...row }) as unknown as T);
  type AttemptRow = {
    attemptId: string; orderId: string; role: string; result: string; startedAt: string; endedAt: string | null;
    baseCommit: string | null; headCommit: string | null; sessionId: string | null; resumed: number | null;
    inputTokens: number | null; cacheReadTokens: number | null; cacheCreationTokens: number | null;
    outputTokens: number | null; refusedCalls: number | null; taskId: string; outcome: string | null;
    stoppedBy: StopCause | null; model: string | null; modelCalls: number | null;
    cacheCreation5mTokens: number | null; cacheCreation1hTokens: number | null; tokensLowerBound: number | null;
    modelParts: string | null; harness: string | null; modelSource: "restored" | "inferred" | null;
    promptCacheTtl: "5m" | "1h" | null;
  };
  return transaction(db, () => ({
    orders: all<{
      orderId: string; repo: string; slug: string; title: string; state: Order["state"]; createdAt: string;
      updatedAt: string; mergedCommit: string | null; mergedAt: string | null; featureId: string | null;
      featureTitle: string | null; landing: number; lane: string | null; blockCause: BlockCause | null;
      ownerActionKind: OwnerAction["kind"] | null; homePatch: number; requestId: string | null; handedInAt: string | null;
      landedLines: number | null; restoredLandedAt: string | null;
      restoredLines: number | null; firstPass: 0 | 1 | null; restoredFirstPass: 0 | 1 | null;
    }>(
      `SELECT orders.order_id AS orderId, orders.repo, slug, orders.title, state, orders.created_at AS createdAt,
         updated_at AS updatedAt, merged_commit AS mergedCommit,
         (SELECT at FROM outbox WHERE name = 'order.merged' AND json_extract(data, '$.id') = orders.order_id) AS mergedAt,
         COALESCE(features.request_id, one.request_id) AS featureId,
         CASE WHEN one.order_id IS NULL THEN features.title ELSE orders.title END AS featureTitle,
         features.landing_order_id IS orders.order_id OR one.order_id IS NOT NULL AS landing,
         orders.lane, block_cause AS blockCause, json_extract(owner_action, '$.action.kind') AS ownerActionKind,
         EXISTS (SELECT 1 FROM home_patches WHERE home_patches.order_id = orders.order_id) AS homePatch,
         COALESCE(features.request_id, one.request_id, link.request_id) AS requestId,
         (SELECT updated_at FROM requests WHERE state = 'handed_in'
            AND requests.request_id = COALESCE(features.request_id, one.request_id, link.request_id)) AS handedInAt,
         (SELECT changed_lines FROM default_landings WHERE default_landings.order_id = orders.order_id
            AND orders.state = 'merged' AND commit_sha = orders.merged_commit) AS landedLines,
         (SELECT committed_at FROM restored_landings restored WHERE restored.order_id = orders.order_id
            AND restored.commit_sha = orders.merged_commit) AS restoredLandedAt,
         (SELECT value FROM restored_landing_metrics restored WHERE restored.order_id = orders.order_id
            AND restored.commit_sha = orders.merged_commit AND metric = 'changed_lines') AS restoredLines,
         (SELECT first_pass FROM default_landings WHERE default_landings.order_id = orders.order_id
            AND orders.state = 'merged' AND commit_sha = orders.merged_commit) AS firstPass,
         (SELECT value FROM restored_landing_metrics restored WHERE restored.order_id = orders.order_id
            AND restored.commit_sha = orders.merged_commit AND metric = 'first_pass') AS restoredFirstPass
       FROM orders
       LEFT JOIN features ON features.landing_order_id = orders.order_id
         OR features.request_id = (SELECT feature_id FROM feature_slices WHERE feature_slices.order_id = orders.order_id)
       LEFT JOIN one_order_features one ON one.order_id = orders.order_id
       LEFT JOIN request_orders link ON link.order_id = orders.order_id
       ORDER BY orders.rowid`,
    ),
    attempts: all<AttemptRow>(
      `SELECT attempt_id AS attemptId, order_id AS orderId, task_id AS taskId, outcome, stopped_by AS stoppedBy, role,
         result, started_at AS startedAt, ended_at AS endedAt,
         base_commit AS baseCommit, head_commit AS headCommit, session_id AS sessionId, resumed,
         input_tokens AS inputTokens, cache_read_tokens AS cacheReadTokens,
         cache_creation_tokens AS cacheCreationTokens, output_tokens AS outputTokens, refused_calls AS refusedCalls,
         model, model_calls AS modelCalls, cache_creation_5m_tokens AS cacheCreation5mTokens,
         cache_creation_1h_tokens AS cacheCreation1hTokens, tokens_lower_bound AS tokensLowerBound,
         model_parts AS modelParts, harness, model_source AS modelSource, prompt_cache_ttl AS promptCacheTtl
       FROM attempts JOIN tasks USING (task_id, order_id) ORDER BY attempts.rowid`,
    ).map(({ modelParts, ...attempt }) => ({
      ...attempt,
      modelParts: modelParts === null ? null : (JSON.parse(modelParts) as ModelPart[]),
    })),
    gates: all<{ orderId: string; startedAt: string; endedAt: string }>(
      "SELECT order_id AS orderId, started_at AS startedAt, ended_at AS endedAt FROM gate_runs ORDER BY rowid",
    ),
    piRuns: all<{
      runId: string; kind: "curator" | "foreman"; orderId: string | null; requestId: string | null; repo: string;
      startedAt: string; endedAt: string; model: string | null; modelCalls: number | null; inputTokens: number | null;
      cacheReadTokens: number | null; cacheCreationTokens: number | null; outputTokens: number | null;
      cacheCreation5mTokens: number | null; cacheCreation1hTokens: number | null; harness: "pi";
    }>(
      // Curator and foreman runs always run on pi.
      `SELECT 'pi' AS harness, run_id AS runId, pi_runs.kind, pi_runs.order_id AS orderId, pi_runs.request_id AS requestId,
         COALESCE(orders.repo, requests.repo) AS repo, started_at AS startedAt, ended_at AS endedAt, model,
         model_calls AS modelCalls, input_tokens AS inputTokens, cache_read_tokens AS cacheReadTokens,
         cache_creation_tokens AS cacheCreationTokens, output_tokens AS outputTokens,
         cache_creation_5m_tokens AS cacheCreation5mTokens, cache_creation_1h_tokens AS cacheCreation1hTokens
       FROM pi_runs
       LEFT JOIN orders ON orders.order_id = pi_runs.order_id
       LEFT JOIN requests ON requests.request_id = pi_runs.request_id
       ORDER BY pi_runs.rowid`,
    ),
  }));
}

/**
 * What `churn report` reads of one repository: `timingRecords`, and the recorded history of its orders. Repositories with
 * the same factory id share a database. Only structured columns and fields are read, never a reason or other text,
 * except the summaries and finding records of the reviews that did not approve, from which the report counts finding
 * kinds (ADR 0096).
 */
export function reportRecords(db: Db, repo: string) {
  const all = <T>(sql: string) => db.prepare(sql).all(repo).map((row) => ({ ...row }) as unknown as T);
  const ofRepo = "(SELECT order_id FROM orders WHERE repo = ?)";
  return transaction(db, () => {
    const records = timingRecords(db);
    const orders = records.orders.filter((order) => order.repo === repo);
    const ids = new Set(orders.map((order) => order.orderId));
    return {
      orders,
      attempts: records.attempts.filter((attempt) => ids.has(attempt.orderId)),
      gates: records.gates.filter((gate) => ids.has(gate.orderId)),
      piRuns: records.piRuns.filter((run) => run.repo === repo),
      // With records, only their lines: a kind that the prose repeats is not counted twice.
      reviewReports: all<{ orderId: string; endedAt: string; summary: string | null; findings: string | null }>(
        `SELECT order_id AS orderId, ended_at AS endedAt, summary, findings FROM attempts
         WHERE result = 'reported' AND outcome IN ('changes_requested', '${TOO_LARGE}') AND order_id IN ${ofRepo}
         ORDER BY rowid`,
      ).map(({ findings, ...report }) => {
        const found = findingsOf(findings);
        return found ? { ...report, summary: findingLines(found).join("\n") } : report;
      }),
      changes: all<{ name: "order.blocked" | "order.reopened" | "order.merged"; orderId: string; at: string }>(
        `SELECT name, json_extract(data, '$.id') AS orderId, at FROM outbox
         WHERE name IN ('order.blocked', 'order.reopened', 'order.merged') AND json_extract(data, '$.id') IN ${ofRepo}
         ORDER BY seq`,
      ),
      startedAttempts: all<{ id: string }>(
        `SELECT json_extract(data, '$.id') AS id FROM outbox
         WHERE name = 'attempt.started' AND json_extract(data, '$.orderId') IN ${ofRepo} ORDER BY seq`,
      ).map(({ id }) => id),
      // `delegated` is the grant of an input that the factory added, and `cause` is that of a failed merge.
      events: all<{
        orderId: string; kind: "input" | "merge_failed"; delegated: string | null; cause: MergeFailure["cause"] | null;
        at: string;
      }>(
        `SELECT order_id AS orderId, kind, json_extract(payload, '$.delegated') AS delegated,
           json_extract(payload, '$.cause') AS cause, created_at AS at
         FROM events WHERE kind IN ('input', 'merge_failed') AND order_id IN ${ofRepo} ORDER BY rowid`,
      ),
      ownerGates: all<{ orderId: string; openedAt: string; answeredAt: string | null }>(
        `SELECT order_id AS orderId, opened_at AS openedAt, answered_at AS answeredAt FROM owner_gates
         WHERE order_id IN ${ofRepo} ORDER BY rowid`,
      ),
      fullRuns: all<{
        runId: string; commit: string | null; askedAt: string; endedAt: string | null;
        result: "running" | RunResult["state"];
      }>(
        `SELECT run_id AS runId, commit_sha AS "commit", asked_at AS askedAt, ended_at AS endedAt, state AS result
         FROM full_check_runs WHERE repo = ? AND source = 'periodic' ORDER BY rowid`,
      ),
    };
  });
}

export function setSession(
  db: Db, attemptId: string, sessionId: string, resumed: boolean, harness: string, promptCacheTtl?: "5m" | "1h",
) {
  db.prepare("UPDATE attempts SET session_id = ?, resumed = ?, harness = ?, prompt_cache_ttl = ? WHERE attempt_id = ?")
    .run(sessionId, Number(resumed), harness, promptCacheTtl ?? null, attemptId);
}

/** The attempt of the order that ran before this one, leaving out those that did not start. */
export function previousAttempt(db: Db, attemptId: string) {
  const row = db
    .prepare(
      `SELECT before.attempt_id AS attemptId, role, tasks.state AS taskState, before.result, before.outcome,
         before.session_id AS sessionId, before.run_dir AS runDir, before.minutes, before.started_at AS startedAt,
         before.ended_at AS endedAt
       FROM attempts this JOIN attempts before ON before.order_id = this.order_id AND before.rowid < this.rowid
       JOIN tasks ON tasks.task_id = before.task_id
       WHERE this.attempt_id = ? AND before.result != 'not_started'
       ORDER BY before.rowid DESC LIMIT 1`,
    )
    .get(attemptId);
  return row && ({ ...row } as unknown as {
    attemptId: string; role: string; taskState: string; result: string; outcome: string | null;
    sessionId: string | null; runDir: string; minutes: number; startedAt: string; endedAt: string | null;
  });
}

/** What the newest completed review of the order said, and the commit that it read. */
export function reviewReport(db: Db, orderId: string):
  | { outcome: string; summary: string; findings: Finding[] | null; commit: string | null; runDir: string }
  | undefined {
  const review = latestReview(db, orderId);
  if (!review) return undefined;
  const row = db
    .prepare("SELECT summary, findings, base_commit AS commitId, run_dir FROM attempts WHERE attempt_id = ?")
    .get(review.attemptId)!;
  return {
    outcome: review.outcome,
    summary: (row.summary as string | null) ?? "",
    findings: findingsOf(row.findings),
    commit: row.commitId as string | null,
    runDir: row.run_dir as string,
  };
}

/**
 * The findings that the next review of the order must answer to: none where its newest review has no records, else the
 * last record of each id of all its reviews, so that an id is not used again after it was fixed.
 */
export function earlierFindings(db: Db, orderId: string): Finding[] {
  if (!reviewReport(db, orderId)?.findings) return [];
  // Every record, also those that are fixed: their ids stay taken.
  const rows = db
    .prepare(
      `SELECT findings FROM attempts WHERE order_id = ? AND reviewed_change IS NOT NULL AND findings IS NOT NULL
       ORDER BY rowid`,
    )
    .all(orderId);
  return [...new Map(rows.flatMap((row) => findingsOf(row.findings)!).map((finding) => [finding.id, finding])).values()];
}
