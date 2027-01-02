// What the roster, its trace, an update, `churn timing` and `churn report` read of the work orders.
import type { SQLOutputValue } from "node:sqlite";
import type { ModelPart } from "@churn/contracts";
import { findingLines } from "../review-findings.ts";
import { TOO_LARGE } from "../review.ts";
import { findingsOf, isPendingStop, shownSummary, type StopCause, unfinished } from "./attempts.ts";
import { type Db, readSnapshot, transaction } from "./connection.ts";
import { wasDecided } from "./events.ts";
import { landingOf } from "./features.ts";
import { feedbackNotesOf } from "./feedback.ts";
import type { RunResult } from "./full-runs.ts";
import { homePatchOf } from "./home-patches.ts";
import { alive } from "./locks.ts";
import { foremanRun, type MergeFailure, mergeLives, mergeRefusal, mergeUnderWay } from "./merges.ts";
import {
  type BlockCause, isOwnerInput, type Order, type OwnerAction, type OwnerStep, ownerStep, waitsFor, withStep,
} from "./orders.ts";
import { ownerHold } from "./owner-stops.ts";
import { fileProof } from "./proofs.ts";
import { queuedTasks, startable } from "./queue.ts";
import { workerHarness } from "./repository-records.ts";
import { requestEntries } from "./requests.ts";
import { groupState, occupies, projectedLine, type Ticket } from "./test-line.ts";

/** Everything the roster shows, newest work order first. */
export function rosterRows(db: Db, { retirement = false } = {}) {
  const orders = db.prepare(
    `SELECT order_id, repo, slug, title, state, reason, owner_action, branch, merged_commit, created_at, updated_at,
       home_commit, lane
     FROM orders
     ORDER BY created_at DESC, rowid DESC`,
  );
  const tasks = db.prepare("SELECT task_id, n, role, brief, state, checks, retired_at FROM tasks WHERE order_id = ? ORDER BY n");
  const attempts = db.prepare(
    `SELECT attempt_id, terminal, result, stopped_by, outcome, summary, findings, changed_lines, minutes, started_at,
       ended_at, head_commit, harness
     FROM attempts WHERE task_id = ? ORDER BY rowid`,
  );
  const proofs = db.prepare(
    "SELECT name, passed, timed_out, commit_sha, ran_at, log_path FROM proofs WHERE order_id = ? AND commit_sha = ?",
  );
  const queued = db.prepare("SELECT 1 FROM queued_starts WHERE order_id = ?");
  const startableTask = db.prepare(`SELECT role, n FROM ${queuedTasks} WHERE order_id = ? AND ${startable}`);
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
  // One snapshot, so that the parts agree with each other, and no writer waits for this long read.
  return readSnapshot(db, () =>
    orders.all().map((order) => {
      const hold = ownerHold(db, order.order_id as string) ?? null;
      // Only here: what the stored step says still decides what a reply may do.
      const step: OwnerStep | undefined = hold
        ? { action: { kind: "release" }, next: order.reason === null ? undefined : `\`churn release ${order.order_id}\`` }
        : ownerStep(order);
      const next = startableTask.get(order.order_id!);
      return {
        ...order,
        repo: order.repo as string,
        order_id: order.order_id as string,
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
        queuedRole: (next?.role as string | undefined) ?? null,
        queuedTask: (next?.n as number | undefined) ?? null,
        workerHarness: workerHarness(db, order.repo as string) ?? null,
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
            ...Object.fromEntries(Object.entries(task).filter(([key]) => retirement || key !== "retired_at")),
            n: task.n as number,
            ...(retirement && { retired_at: task.retired_at as string | null }),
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
    outputTokens: number | null; reasoningOutputTokens: number | null; refusedCalls: number | null; taskId: string; outcome: string | null;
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
         cache_creation_tokens AS cacheCreationTokens, output_tokens AS outputTokens,
         reasoning_output_tokens AS reasoningOutputTokens, refused_calls AS refusedCalls,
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
 * What the recap reads of one repository beyond `reportRecords` (ADR 0154): every completed review, approvals included,
 * the failed requests, the driver's committed operations under the driver grants of that path, and what the driver's
 * shell carried (ADR 0157). Only reads.
 */
export function recapRecords(db: Db, repo: string) {
  const all = (sql: string) => db.prepare(sql).all(repo);
  return transaction(db, () => ({
    reviews: all(
      `SELECT attempt_id AS attemptId, order_id AS orderId, ended_at AS endedAt, outcome, findings FROM attempts
       WHERE reviewed_change IS NOT NULL AND order_id IN (SELECT order_id FROM orders WHERE repo = ?) ORDER BY rowid`,
    ).map(({ findings, ...review }) => ({
      ...(review as { attemptId: string; orderId: string; endedAt: string; outcome: string }),
      findings: findingsOf(findings),
    })),
    failures: all(
      `SELECT json_extract(data, '$.id') AS requestId, at FROM outbox
       WHERE name = 'request.failed' AND json_extract(data, '$.id') IN (SELECT request_id FROM requests WHERE repo = ?)
       ORDER BY seq`,
    ).map((row) => ({ ...row }) as unknown as { requestId: string; at: string }),
    operations: all(
      `SELECT operation_id AS id, at, action, target, operations.grant_id AS grantId
       FROM operations JOIN grants ON grants.grant_id = operations.grant_id
       WHERE actor = 'driver' AND operations.outcome = 'committed' AND route GLOB 'driver:*' AND grants.repo = ?
       ORDER BY operations.rowid`,
    ).map((row) => {
      const operation = { ...row } as unknown as
        { id: string; at: string; action: string; target: string; grantId: string };
      const entry = requestEntries(db, operation.target)
        .map(({ delegated }) => delegated as { operationId?: string; justification?: string } | undefined)
        .find((delegated) => delegated?.operationId === operation.id);
      return { ...operation, justification: entry?.justification ?? null };
    }),
    carried: all(
      `SELECT 'curate new' AS command, request_id AS target, created_at AS at FROM requests
       WHERE repo = ?1 AND carried_by = 'driver'
       UNION ALL
       SELECT 'curate answer', request_id, request_entries.at FROM request_entries JOIN requests USING (request_id)
       WHERE repo = ?1 AND request_entries.kind = 'answer' AND json_extract(body, '$.carriedBy') = 'driver'
       UNION ALL
       SELECT 'say', order_id, events.created_at FROM events JOIN orders USING (order_id)
       WHERE repo = ?1 AND events.kind = 'input' AND json_extract(payload, '$.carriedBy') = 'driver'`,
    ).map((row) => ({ ...row }) as unknown as { command: "curate new" | "curate answer" | "say"; target: string; at: string }),
  }));
}

/**
 * What `churn report` reads of one repository: `timingRecords`, and the recorded history of its orders. Repositories with
 * the same factory id share a database. Only structured columns and fields are read, never a reason or other text,
 * except the summaries and finding records of the reviews that did not approve, from which the report counts finding
 * kinds (ADR 0096), the feedback notes of ended attempts, and those of the roles that are no workers (ADR 0158).
 */
export function reportRecords(db: Db, repo: string) {
  const all = <T>(sql: string) => db.prepare(sql).all(repo).map((row) => ({ ...row }) as unknown as T);
  const ofRepo = "(SELECT order_id FROM orders WHERE repo = ?)";
  return transaction(db, () => {
    const records = timingRecords(db);
    const orders = records.orders.filter((order) => order.repo === repo);
    const ids = new Set(orders.map((order) => order.orderId));
    const hasHistory = !!db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'hold_intervals'").get();
    return {
      orders,
      holdCoverage: hasHistory
        ? all<{ orderId: string; since: string | null }>(`SELECT order_id AS orderId, since FROM hold_coverage WHERE order_id IN ${ofRepo} ORDER BY rowid`)
        : orders.map(({ orderId }) => ({ orderId, since: null as string | null })),
      holdIntervals: hasHistory
        ? all<{ orderId: string; startedAt: string; endedAt: string | null; endKnown: number; heldBy: string; untilOrder: string | null }>(
          `SELECT order_id AS orderId, started_at AS startedAt, ended_at AS endedAt, end_known AS endKnown,
             held_by AS heldBy, until_order AS untilOrder FROM hold_intervals WHERE order_id IN ${ofRepo} ORDER BY rowid`)
        : all<{ orderId: string; startedAt: string; endedAt: string | null; endKnown: number; heldBy: string; untilOrder: string | null }>(
          `SELECT h.order_id AS orderId, h.at AS startedAt, CASE WHEN target.state = 'merged' THEN NULL ELSE h.released_at END AS endedAt,
             CASE WHEN target.state = 'merged' THEN 0 ELSE 1 END AS endKnown, h.held_by AS heldBy, h.until AS untilOrder
           FROM holds h LEFT JOIN orders target ON target.order_id = h.until WHERE h.order_id IN ${ofRepo} ORDER BY h.rowid`),
      attempts: records.attempts.filter((attempt) => ids.has(attempt.orderId)),
      attemptArtifacts: all<{ attemptId: string; runDir: string }>(
        `SELECT attempt_id AS attemptId, run_dir AS runDir FROM attempts
         WHERE order_id IN ${ofRepo} ORDER BY rowid`,
      ),
      gates: records.gates.filter((gate) => ids.has(gate.orderId)),
      piRuns: records.piRuns.filter((run) => run.repo === repo),
      feedback: all<{
        attemptId: string; orderId: string; taskId: string; role: string; harness: string | null; result: string;
        endedAt: string; refusedCalls: number | null; note: string;
      }>(
        `SELECT attempt_id AS attemptId, attempts.order_id AS orderId, attempts.task_id AS taskId, role, harness,
           result, ended_at AS endedAt, refused_calls AS refusedCalls, feedback AS note
         FROM attempts JOIN tasks USING (task_id, order_id)
         WHERE ended_at IS NOT NULL AND feedback IS NOT NULL AND attempts.order_id IN ${ofRepo}
         ORDER BY attempts.rowid`,
      ),
      notes: feedbackNotesOf(db, repo),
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
