// The records of attempts: their state, usage and reports.
import type { AllowanceRejection, AnnouncedSession, SettlementReading } from "@churn/contracts";
import { type Finding, reviewText } from "../review-findings.ts";
import { type Db, now, transaction } from "./connection.ts";
import { latestQualifyingReply } from "./events.ts";
import { startTime } from "./locks.ts";
import { block, type BlockCause, isOwnerInput, type OwnerStep, repairStep } from "./orders.ts";
import { addAttemptOutbox } from "./outbox.ts";
import { queueResume } from "./owner-stops.ts";
import type { Ticket } from "./test-line.ts";

/** What a reading of an attempt's session says it used. */
export type Usage = Pick<
  SettlementReading,
  "tokens" | "reasoningOutputTokens" | "refusedCalls" | "model" | "modelCalls" | "cacheLifetimes" | "modelParts" | "lowerBound"
>;

export function setTaskState(db: Db, taskId: string, state: "waiting" | "running" | "passed" | "failed") {
  const at = now();
  db.prepare("UPDATE tasks SET state = ?, updated_at = ? WHERE task_id = ?").run(state, at, taskId);
  db.prepare("UPDATE orders SET updated_at = ? WHERE order_id = (SELECT order_id FROM tasks WHERE task_id = ?)").run(at, taskId);
}

export function setBaseCommit(db: Db, attemptId: string, commit: string) {
  db.prepare("UPDATE attempts SET base_commit = ? WHERE attempt_id = ?").run(commit, attemptId);
}

export function setTerminal(db: Db, attemptId: string, terminal: string) {
  db.prepare("UPDATE attempts SET terminal = ? WHERE attempt_id = ?").run(terminal, attemptId);
}

export function setHeadCommit(db: Db, attemptId: string, commit: string) {
  db.prepare("UPDATE attempts SET head_commit = ? WHERE attempt_id = ? AND result != 'stopped'").run(commit, attemptId);
}

/** Says whether it did: a stopped attempt stays stopped. */
export function setNotStarted(db: Db, attemptId: string, error: string): boolean {
  return transaction(db, () => {
    if (isStopped(db, attemptId)) return false;
    const at = now();
    db.prepare("UPDATE attempts SET result = 'not_started', summary = ?, ended_at = ? WHERE attempt_id = ?").run(error, at, attemptId);
    addAttemptOutbox(db, attemptId, "attempt.ended");
    const { task_id } = db.prepare("SELECT task_id FROM attempts WHERE attempt_id = ?").get(attemptId)!;
    const other = db.prepare("SELECT 1 FROM attempts WHERE task_id = ? AND result = 'running'").get(task_id!);
    if (!other) setTaskState(db, task_id as string, "waiting");
    return true;
  });
}

export type StopCause = "hold" | "cancel";

/** An attempt that uses up one of its task's attempts. */
export const isCharged = `result NOT IN ('not_started', 'stopped') AND allowance IS NULL`;

/** Charged attempts since the order's latest qualifying reply. */
export function budgetUsed(db: Db, orderId: string, taskId: string): number {
  const reply = latestQualifyingReply(db, orderId);
  if (!reply) return Number(db.prepare(`SELECT COUNT(*) AS n FROM attempts WHERE task_id = ? AND ${isCharged}`).get(taskId)!.n);
  const payload = JSON.parse(reply.payload as string);
  if (Object.hasOwn(payload, "budgetAfter")) {
    const anchor = payload.budgetAfter === null ? 0 : Number(db.prepare("SELECT rowid FROM attempts WHERE order_id = ? AND attempt_id = ?").get(orderId, payload.budgetAfter)?.rowid ?? 0);
    return Number(db.prepare(`SELECT COUNT(*) AS n FROM attempts WHERE task_id = ? AND rowid > ? AND ${isCharged}`).get(taskId, anchor)!.n);
  }
  return Number(db.prepare(`SELECT COUNT(*) AS n FROM attempts WHERE task_id = ? AND ${isCharged} AND
    started_at >= ?`).get(taskId, reply.created_at!)!.n);
}

/** A stopped attempt whose processes may still run, until `settleStopped`. */
export const isPendingStop = `result = 'stopped' AND ended_at IS NULL`;

/**
 * Stops an attempt that has not ended, also one that reported and whose proofs still run. Its task stays running until
 * `settleStopped`. The first cause stays. Says whether it stopped it.
 */
export function markStopped(db: Db, attemptId: string, by: StopCause): boolean {
  const { changes } = db
    .prepare(`UPDATE attempts SET result = 'stopped', stopped_by = ?, ended_at = NULL WHERE attempt_id = ? AND ${unfinished}`)
    .run(by, attemptId);
  return changes > 0;
}

export function isStopped(db: Db, attemptId: string): boolean {
  return Boolean(db.prepare("SELECT 1 FROM attempts WHERE attempt_id = ? AND result = 'stopped'").get(attemptId));
}

/** The stopped attempts that are not settled, with what is left to end. */
export function pendingStops(
  db: Db,
): ({ attemptId: string; terminal: string | null; starterPid: number } & Pick<Ticket, "group" | "groupStarted">)[] {
  return db
    .prepare(
      `SELECT attempt_id AS attemptId, terminal, starter_pid AS starterPid, group_pid AS "group",
         group_started AS groupStarted
       FROM attempts WHERE ${isPendingStop} ORDER BY rowid`,
    )
    .all()
    .map((row) => ({ ...row }) as unknown as ReturnType<typeof pendingStops>[number]);
}

/**
 * Ends a stopped attempt whose processes are gone. It gives the foreman no event, because the owner stopped it. Says
 * whether it ended it.
 */
export function settleStopped(db: Db, attemptId: string): boolean {
  return transaction(db, () => {
    const { changes } = db
      .prepare(`UPDATE attempts SET ended_at = ? WHERE attempt_id = ? AND ${isPendingStop}`)
      .run(now(), attemptId);
    if (!changes) return false;
    addAttemptOutbox(db, attemptId, "attempt.ended");
    const { task_id, order_id } = db.prepare("SELECT task_id, order_id FROM attempts WHERE attempt_id = ?").get(attemptId)!;
    const other = db
      .prepare(`SELECT 1 FROM attempts WHERE task_id = ? AND (result = 'running' OR ${isPendingStop})`)
      .get(task_id!);
    if (!other) setTaskState(db, task_id as string, "waiting");
    queueResume(db, order_id as string);
    return true;
  });
}

/**
 * Keeps the process group that runs for the attempt, and when its leader started, so that a stop can end it. A late
 * wrapper of an attempt that was settled without it changes nothing.
 */
export function setAttemptGroup(db: Db, attemptId: string, group: number) {
  db.prepare(
    "UPDATE attempts SET group_pid = ?, group_started = ? WHERE attempt_id = ? AND result NOT IN ('lost', 'not_started')",
  ).run(group, startTime(group) ?? null, attemptId);
}

/** Forget only the setup process that this terminal has observed exit. */
export function clearSetupGroup(db: Db, attemptId: string, terminal: string | null, group: number) {
  db.prepare("UPDATE attempts SET group_pid = NULL, group_started = NULL WHERE attempt_id = ? AND result = 'running' AND terminal IS ? AND group_pid = ?")
    .run(attemptId, terminal, group);
}

/**
 * Keeps in the summary of a running attempt why its agent, as far as is known, has not begun a turn, so that a lost
 * wrapper leaves that behind. `null` takes it back.
 */
export function setPreTurn(db: Db, attemptId: string, reason: string | null) {
  db.prepare("UPDATE attempts SET summary = ? WHERE attempt_id = ? AND result = 'running'").run(reason, attemptId);
}

/** The step after a locked database stopped a start: there is nothing to repair, only other commands to wait out. */
function lockedStep(orderId: string): OwnerStep {
  return {
    action: { kind: "fix" },
    next: "Once no other `churn` command is running, say in a file that the start may resume, then run " +
      `\`churn say ${orderId} --text-file <file>\``,
  };
}

/**
 * Ends a running attempt whose agent never began a turn: it does not count, and its order waits for the owner. Returns
 * undefined if the attempt was not running, and names the repository whose order this newly blocked.
 */
export function settleNotStarted(
  db: Db,
  attemptId: string,
  reason: string,
  cause: BlockCause = "not_started",
  startCause?: "database_locked",
): { newlyBlocked?: string } | undefined {
  return transaction(db, () => {
    const row = db
      .prepare("SELECT order_id, repo FROM attempts JOIN orders USING (order_id) WHERE attempt_id = ? AND result = 'running'")
      .get(attemptId);
    if (!row) return;
    const orderId = row.order_id as string;
    setNotStarted(db, attemptId, reason);
    const step = startCause === "database_locked"
      ? lockedStep(orderId)
      : repairStep(orderId, "what stopped the worker, such as its program, sign-in or folder trust");
    return { newlyBlocked: block(db, orderId, reason, step, cause) ? (row.repo as string) : undefined };
  });
}

/**
 * `settleNotStarted` for an attempt whose wrapper left word that no turn had begun. `lockedReason` is that word where a
 * locked database stopped the start, which the attempt's row may not hold.
 */
export function settleUnbegun(
  db: Db,
  attemptId: string,
  lockedReason?: string,
): { newlyBlocked?: string } | undefined {
  if (lockedReason !== undefined) {
    return settleNotStarted(db, attemptId, lockedReason, "not_started", "database_locked");
  }
  return transaction(db, () => {
    const row = db
      .prepare("SELECT summary FROM attempts WHERE attempt_id = ? AND result = 'running' AND summary IS NOT NULL")
      .get(attemptId);
    return row && settleNotStarted(db, attemptId, row.summary as string);
  });
}

/** An attempt that was settled without its wrapper, or that the owner stopped, stays so. */
export const isDropped = (db: Db, attemptId: string) =>
  Boolean(
    db.prepare("SELECT 1 FROM attempts WHERE attempt_id = ? AND result IN ('lost', 'not_started', 'stopped')").get(attemptId),
  );

/** Without a reading the columns stay NULL. Call inside the transaction that settles the attempt. */
function setUsage(db: Db, attemptId: string, usage?: Usage) {
  if (!usage) return;
  const { tokens, reasoningOutputTokens, refusedCalls, model, modelCalls, cacheLifetimes, modelParts, lowerBound } = usage;
  db.prepare(
    `UPDATE attempts SET input_tokens = ?, cache_read_tokens = ?, cache_creation_tokens = ?, output_tokens = ?,
       refused_calls = ?, model = ?, model_calls = ?, cache_creation_5m_tokens = ?, cache_creation_1h_tokens = ?,
       tokens_lower_bound = ?, model_parts = ?, reasoning_output_tokens = ?
     WHERE attempt_id = ?`,
  ).run(tokens?.input ?? null, tokens?.cacheRead ?? null, tokens?.cacheCreation ?? null, tokens?.output ?? null,
    refusedCalls, model ?? null, modelCalls ?? null, cacheLifetimes?.fiveMinutes ?? null,
    cacheLifetimes?.oneHour ?? null, lowerBound === undefined ? null : Number(lowerBound),
    modelParts ? JSON.stringify(modelParts) : null, reasoningOutputTokens ?? null, attemptId);
}

/** A curator run of a request, or a foreman run of a work order, that ended. */
export type DriverSession = { repo: string; sessionId: string; startedAt: string; transcriptPath?: string | null;
  harness?: "claude-code" | "codex" };

export function recordDriverSession(db: Db, session: DriverSession) {
  if (session.harness === "codex") {
    db.prepare(`INSERT INTO codex_driver_sessions (repo, session_id, started_at, transcript_path) VALUES (?, ?, ?, ?)
      ON CONFLICT (repo, session_id) DO UPDATE SET transcript_path = COALESCE(excluded.transcript_path, transcript_path)`)
      .run(session.repo, session.sessionId, session.startedAt, session.transcriptPath ?? null);
    return;
  }
  if (!session.transcriptPath) throw new Error("Claude Code driver session requires a transcript path");
  db.prepare(`INSERT INTO driver_sessions (repo, session_id, started_at, transcript_path) VALUES (?, ?, ?, ?)
    ON CONFLICT (repo, session_id) DO UPDATE SET transcript_path = excluded.transcript_path`)
    .run(session.repo, session.sessionId, session.startedAt, session.transcriptPath);
}

export function driverSessionsOf(db: Db, repo: string): DriverSession[] {
  const rows = db.prepare(`SELECT repo, session_id AS sessionId, started_at AS startedAt, transcript_path AS transcriptPath,
      'claude-code' AS harness FROM driver_sessions WHERE repo = ?
    UNION ALL SELECT repo, session_id, started_at, transcript_path, 'codex' FROM codex_driver_sessions WHERE repo = ?
    ORDER BY startedAt, sessionId`).all(repo, repo) as unknown as DriverSession[];
  return rows.map((row) => {
    if (row.harness !== "claude-code") return { ...row };
    const { harness, ...legacy } = row;
    return legacy;
  });
}

export type PiRun = Omit<Usage, "refusedCalls" | "modelParts" | "lowerBound"> & {
  runId: string;
  startedAt: string;
  endedAt: string;
} & ({ kind: "curator"; requestId: string } | { kind: "foreman"; orderId: string });

export function addPiRun(db: Db, run: PiRun) {
  const { tokens, cacheLifetimes } = run;
  db.prepare(
    `INSERT INTO pi_runs (run_id, kind, order_id, request_id, started_at, ended_at, model, model_calls, input_tokens,
       cache_read_tokens, cache_creation_tokens, output_tokens, cache_creation_5m_tokens, cache_creation_1h_tokens)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(run.runId, run.kind, "orderId" in run ? run.orderId : null, "requestId" in run ? run.requestId : null,
    run.startedAt, run.endedAt, run.model ?? null, run.modelCalls ?? null, tokens?.input ?? null,
    tokens?.cacheRead ?? null, tokens?.cacheCreation ?? null, tokens?.output ?? null,
    cacheLifetimes?.fiveMinutes ?? null, cacheLifetimes?.oneHour ?? null);
}

/** Says whether it recorded the result. */
export function recordResult(
  db: Db,
  attemptId: string,
  result: {
    result: string;
    outcome?: string;
    summary?: string;
    findings?: Finding[];
    feedback?: string;
    changedLines: number;
    endedAt: string;
    usage?: Usage;
    endReason?: "transcript_quiet";
  },
): boolean {
  return transaction(db, () => {
    if (isDropped(db, attemptId)) return false;
    db.prepare(
      `UPDATE attempts SET result = ?, outcome = ?, summary = ?, findings = ?, feedback = ?, changed_lines = ?, ended_at = ?,
         end_reason = ?
       WHERE attempt_id = ?`,
    ).run(result.result, result.outcome ?? null, result.summary ?? null,
      result.findings ? JSON.stringify(result.findings) : null, result.feedback ?? null, result.changedLines, result.endedAt,
      result.endReason ?? null, attemptId);
    setUsage(db, attemptId, result.usage);
    return true;
  });
}

export function orderTitle(db: Db, attemptId: string): string {
  return db.prepare("SELECT title FROM orders JOIN attempts USING (order_id) WHERE attempt_id = ?").get(attemptId)!.title as string;
}

/** Inserts the `attempt_ended` event, once. Call inside a transaction. */
function addEndedEvent(db: Db, attemptId: string, { error, settledAt }: { error?: string; settledAt?: string }) {
  const attempt = db
    .prepare("SELECT order_id, result, outcome, head_commit FROM attempts WHERE attempt_id = ?")
    .get(attemptId)!;
  const proofs = db
    .prepare("SELECT name, passed FROM proofs WHERE attempt_id = ? ORDER BY rowid")
    .all(attemptId)
    .map((proof) => ({ name: proof.name, passed: Boolean(proof.passed) }));
  const payload = { result: attempt.result, outcome: attempt.outcome, headCommit: attempt.head_commit, proofs, error };
  db.prepare(
    `INSERT INTO events (event_id, order_id, kind, payload, created_at, settled_at) VALUES (?, ?, 'attempt_ended', ?, ?, ?)
     ON CONFLICT (event_id) DO NOTHING`,
  ).run(`ended:${attemptId}`, attempt.order_id!, JSON.stringify(payload), now(), settledAt ?? null);
}

/** Sets the task's state and inserts the `attempt_ended` event. Call inside a transaction. */
export function end(db: Db, attemptId: string, passed: boolean, error?: string) {
  const attempt = db.prepare("SELECT order_id, task_id FROM attempts WHERE attempt_id = ?").get(attemptId)!;
  addAttemptOutbox(db, attemptId, "attempt.ended");
  setTaskState(db, attempt.task_id as string, passed ? "passed" : "failed");
  addEndedEvent(db, attemptId, { error });
  // Only one task of an order is queued at a time, so the end of one makes room for the next that a hold stopped.
  queueResume(db, attempt.order_id as string);
}

/** The confirmed ending of one task, counted since the owner's last input, that blocks its order (ADR 0060). */
const ALLOWANCE_ENDINGS = 3;

/**
 * Ends a running attempt that the allowance ended (ADR 0060): it is not charged and starts no foreman. An order that was
 * handed to the foreman gets its task queued again, or is blocked at the third such ending; neither happens for an
 * attempt that `churn start` launched. Returns undefined if the attempt was not running, and names the repository whose
 * order this newly blocked.
 */
export function settleRejected(
  db: Db,
  attemptId: string,
  ending: {
    result: "no_report" | "over_minutes" | "lost";
    summary?: string;
    changedLines?: number;
    endedAt: string;
    rejection: AllowanceRejection;
    usage?: Usage;
  },
): { newlyBlocked?: string } | undefined {
  return transaction(db, () => {
    const row = db
      .prepare(
        `SELECT attempts.order_id, task_id, note, direct, n, retired_at, repo, orders.state
         FROM attempts JOIN tasks USING (task_id) JOIN orders ON orders.order_id = attempts.order_id
         WHERE attempt_id = ? AND result = 'running'`,
      )
      .get(attemptId);
    if (!row) return;
    const orderId = row.order_id as string;
    const taskId = row.task_id as string;
    const { window, resetsAt } = ending.rejection;
    db.prepare(
      "UPDATE attempts SET result = ?, summary = ?, changed_lines = ?, ended_at = ?, allowance = ? WHERE attempt_id = ?",
    ).run(ending.result, ending.summary ?? null, ending.changedLines ?? null, ending.endedAt,
      JSON.stringify({ window, resetsAt }), attemptId);
    setUsage(db, attemptId, ending.usage);
    addAttemptOutbox(db, attemptId, "attempt.ended");
    const other = db
      .prepare(`SELECT 1 FROM attempts WHERE task_id = ? AND (result = 'running' OR ${isPendingStop})`)
      .get(taskId);
    if (!other) setTaskState(db, taskId, "waiting");
    addEndedEvent(db, attemptId, { settledAt: now() });

    let newlyBlocked: string | undefined;
    const handed = db.prepare("SELECT 1 FROM events WHERE order_id = ? AND kind = 'input'").get(orderId);
    if (handed && !row.direct && row.state === "open" && row.retired_at === null) {
      const { endings } = db
        .prepare(
          `SELECT COUNT(*) AS endings FROM attempts JOIN events ON events.event_id = 'ended:' || attempts.attempt_id
           WHERE task_id = ?1 AND allowance IS NOT NULL
           AND events.rowid > (SELECT MAX(rowid) FROM events WHERE order_id = ?2 AND ${isOwnerInput})`,
        )
        .get(taskId, orderId)!;
      if (Number(endings) >= ALLOWANCE_ENDINGS) {
        const reason = `the allowance ended task ${row.n} ${endings} times`;
        const step = repairStep(orderId, "what keeps ending its workers, such as the account's allowance or the role's model");
        if (block(db, orderId, reason, step)) newlyBlocked = row.repo as string;
      } else {
        db.prepare(
          `INSERT INTO queued_starts (order_id, n, note, event_id, queued_at) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT (order_id) DO NOTHING`,
        ).run(orderId, row.n!, row.note!, `ended:${attemptId}`, now());
      }
    }
    queueResume(db, orderId);
    return { newlyBlocked };
  });
}

/**
 * The attempt whose unfinished work a new one finds in the worktree: the order's newest earlier one that ran, if the
 * allowance ended it (ADR 0060).
 */
export function allowanceEndedBefore(db: Db, attemptId: string): string | undefined {
  const row = db
    .prepare(
      `SELECT earlier.attempt_id, earlier.allowance FROM attempts earlier
       JOIN attempts this ON this.order_id = earlier.order_id AND earlier.rowid < this.rowid
       WHERE this.attempt_id = ? AND earlier.result NOT IN ('not_started', 'stopped')
       ORDER BY earlier.rowid DESC LIMIT 1`,
    )
    .get(attemptId);
  return row?.allowance ? (row.attempt_id as string) : undefined;
}

/** `reviewedChange` is given for a completed review, and is stored with its end. */
export function finishAttempt(db: Db, attemptId: string, passed: boolean, error?: string, reviewedChange?: string) {
  transaction(db, () => {
    if (isDropped(db, attemptId)) return;
    if (reviewedChange !== undefined) {
      db.prepare("UPDATE attempts SET reviewed_change = ? WHERE attempt_id = ?").run(reviewedChange, attemptId);
    }
    end(db, attemptId, passed, error);
  });
}

export const findingsOf = (stored: unknown): Finding[] | null => (stored === null ? null : JSON.parse(stored as string));

/** A stored summary as it is shown: with the lines of its finding records, if it has any (ADR 0114). */
export function shownSummary({ summary, findings }: Record<string, unknown>): string | null {
  const found = findingsOf(findings);
  return found ? reviewText((summary ?? "") as string, found) : (summary as string | null);
}

/** The newest completed review of the order. */
export function latestReview(db: Db, orderId: string): { attemptId: string; outcome: string; change: string } | undefined {
  const row = db
    .prepare(
      `SELECT attempt_id AS attemptId, outcome, reviewed_change AS change FROM attempts
       WHERE order_id = ? AND reviewed_change IS NOT NULL ORDER BY rowid DESC LIMIT 1`,
    )
    .get(orderId);
  return row && { attemptId: row.attemptId as string, outcome: row.outcome as string, change: row.change as string };
}

/** The report of the order's newest passed attempt by one of these roles. */
export function newestPassedReport(db: Db, orderId: string, roles: string[]): string | undefined {
  return newestPassedRun(db, orderId, roles)?.summary;
}

/** The newest run of a passed task of one of these roles, with what it reported. */
export function newestPassedRun(db: Db, orderId: string, roles: string[]) {
  const row = db
    .prepare(
      `SELECT summary, run_dir FROM attempts JOIN tasks USING (task_id, order_id)
       WHERE order_id = ? AND role IN (SELECT value FROM json_each(?)) AND tasks.state = 'passed'
       AND result = 'reported' AND outcome = 'done' ORDER BY attempts.rowid DESC LIMIT 1`,
    )
    .get(orderId, JSON.stringify(roles));
  return row && { summary: (row.summary as string | null) ?? undefined, runDir: row.run_dir as string };
}

/** By stage, the newest report of a passed task, and the run that wrote it. */
export function stageReports(db: Db, orderId: string): Map<string, { summary: string; runDir: string }> {
  const rows = db
    .prepare(
      `SELECT stage, summary, findings, run_dir FROM attempts JOIN tasks USING (task_id, order_id)
       WHERE order_id = ? AND stage IS NOT NULL AND tasks.state = 'passed' AND result = 'reported'
       ORDER BY attempts.rowid`,
    )
    .all(orderId);
  return new Map(rows.map((row) => [
    row.stage as string,
    { summary: shownSummary(row) ?? "", runDir: row.run_dir as string },
  ]));
}

export const unfinished = `result NOT IN ('not_started', 'stopped')
  AND NOT EXISTS (SELECT 1 FROM events WHERE event_id = 'ended:' || attempts.attempt_id)`;

/**
 * Attempts whose wrapper has not written their end. One that an unsettled event claimed, and that has no terminal,
 * is left out: the next wake of its order starts it. `claimed` gives only those.
 */
export function unfinishedAttempts(
  db: Db,
  { claimed = false } = {},
): ({ attemptId: string; terminal: string | null; starterPid: number; runDir: string } &
  Pick<Ticket, "group" | "groupStarted">)[] {
  return db
    .prepare(
      `SELECT attempt_id AS attemptId, terminal, starter_pid AS starterPid, run_dir AS runDir, group_pid AS "group",
         group_started AS groupStarted
       FROM attempts WHERE ${unfinished}
       AND ${claimed ? "" : "NOT "}(terminal IS NULL AND EXISTS
         (SELECT 1 FROM events WHERE events.event_id = attempts.event_id AND settled_at IS NULL))`,
    )
    .all()
    .map((row) => ({ ...row }) as unknown as ReturnType<typeof unfinishedAttempts>[number]);
}

/** Ends an attempt whose wrapper is gone, unless it wrote the end first. A result it already wrote stays. Says whether it ended it. */
export function settleLost(db: Db, attemptId: string, usage?: Usage): boolean {
  return transaction(db, () => {
    if (!db.prepare(`SELECT 1 FROM attempts WHERE attempt_id = ? AND ${unfinished}`).get(attemptId)) return false;
    const { changes } = db
      .prepare("UPDATE attempts SET result = 'lost', ended_at = ? WHERE attempt_id = ? AND result = 'running'")
      .run(now(), attemptId);
    // A result that the wrapper wrote keeps its own numbers.
    if (changes) setUsage(db, attemptId, usage);
    end(db, attemptId, false);
    return true;
  });
}

/** The review attempt that this event ended. */
export function endedReview(db: Db, orderId: string, eventId: string):
  { attemptId: string; outcome: string } | undefined {
  const row = db
    .prepare(
      `SELECT attempt_id, outcome FROM attempts WHERE order_id = ? AND 'ended:' || attempt_id = ?
       AND reviewed_change IS NOT NULL`,
    )
    .get(orderId, eventId);
  return row && { attemptId: row.attempt_id as string, outcome: row.outcome as string };
}

export function newestAttempt(db: Db, orderId: string): string {
  return db.prepare("SELECT attempt_id FROM attempts WHERE order_id = ? ORDER BY rowid DESC LIMIT 1").get(orderId)!
    .attempt_id as string;
}

/** A failed run: what it claimed is given back, so that the event can be asked again. */
export function failRun(db: Db, orderId: string, eventId: string, reason: string, step?: OwnerStep) {
  transaction(db, () => {
    const claimed = db.prepare("SELECT attempt_id, task_id FROM attempts WHERE event_id = ? AND result = 'running'").get(eventId);
    if (claimed) {
      db.prepare("UPDATE attempts SET result = 'not_started', event_id = NULL, summary = ?, ended_at = ? WHERE attempt_id = ?")
        .run(reason, now(), claimed.attempt_id!);
      addAttemptOutbox(db, claimed.attempt_id as string, "attempt.ended");
      setTaskState(db, claimed.task_id as string, "waiting");
    }
    db.prepare("UPDATE decisions SET voided = 1 WHERE event_id = ?").run(eventId);
    // Only a grant or spend refusal comes with a step of its own.
    block(db, orderId, reason,
      step ?? repairStep(orderId, "what stopped the foreman, such as the factory or the foreman's sign-in or allowance"),
      step ? "grant" : "foreman_run");
  });
}

/** The order's completed reviews, oldest first, and how many asked for changes since the owner's last input. */
export function reviewState(db: Db, orderId: string) {
  const reviews = db
    .prepare(
      `SELECT attempt_id AS attemptId, outcome, n FROM attempts JOIN tasks USING (task_id, order_id)
       WHERE order_id = ? AND reviewed_change IS NOT NULL ORDER BY attempts.rowid`,
    )
    .all(orderId)
    .map((row) => ({ attemptId: row.attemptId as string, outcome: row.outcome as string, task: row.n as number }));
  const { n } = db
    .prepare(
      `SELECT COUNT(*) AS n FROM events JOIN attempts ON events.event_id = 'ended:' || attempts.attempt_id
       WHERE events.order_id = ?1 AND reviewed_change IS NOT NULL AND attempts.outcome = 'changes_requested'
       AND events.rowid > COALESCE((SELECT MAX(rowid) FROM events WHERE order_id = ?1 AND ${isOwnerInput}), 0)`,
    )
    .get(orderId)!;
  return { reviews, rejections: Number(n) };
}

export function setStarter(db: Db, attemptId: string) {
  db.prepare("UPDATE attempts SET starter_pid = ? WHERE attempt_id = ?").run(process.pid, attemptId);
}

export function attemptOrder(db: Db, attemptId: string): string | undefined {
  return db.prepare("SELECT order_id FROM attempts WHERE attempt_id = ?").get(attemptId)?.order_id as string | undefined;
}

export function isLaunched(db: Db, attemptId: string): boolean {
  return Boolean(db.prepare("SELECT 1 FROM attempts WHERE attempt_id = ? AND launched_at IS NOT NULL").get(attemptId));
}

export function setLaunched(db: Db, attemptId: string): void {
  db.prepare("UPDATE attempts SET launched_at = ? WHERE attempt_id = ?").run(now(), attemptId);
}

export function setSession(
  db: Db, attemptId: string, sessionId: string | undefined, resumed: boolean, harness: string,
  promptCacheTtl?: "5m" | "1h", configured?: { model: string; effort?: string; account: string },
) {
  db.prepare(
    `UPDATE attempts SET session_id = ?, resumed = ?, harness = ?, prompt_cache_ttl = ?, launch_model = ?,
       launch_effort = ?, launch_account = ? WHERE attempt_id = ?`,
  ).run(
    sessionId ?? null, Number(resumed), harness, promptCacheTtl ?? null, configured?.model ?? null,
    configured?.effort ?? null, configured?.account ?? null, attemptId,
  );
}

/** Of a late-bound start. The first pair stays, and an attempt that was settled without its wrapper does not change. */
export function setLateSession(db: Db, attemptId: string, { sessionId, transcriptPath }: AnnouncedSession) {
  db.prepare(
    `UPDATE attempts SET session_id = ?, transcript_path = ? WHERE attempt_id = ?
       AND session_id IS NULL AND transcript_path IS NULL AND result NOT IN ('lost', 'not_started')`,
  ).run(sessionId, transcriptPath, attemptId);
}

/** The previous started attempt of the order, or of the same task. */
export function previousAttempt(db: Db, attemptId: string, scope: "order" | "task" = "order") {
  const row = db
    .prepare(
      `SELECT before.attempt_id AS attemptId, role, tasks.state AS taskState, before.result, before.outcome,
         before.session_id AS sessionId, before.run_dir AS runDir, before.minutes, before.started_at AS startedAt,
         before.ended_at AS endedAt, before.harness, before.summary
       FROM attempts this JOIN attempts before ON before.order_id = this.order_id AND before.rowid < this.rowid
       JOIN tasks ON tasks.task_id = before.task_id
       WHERE this.attempt_id = ? AND before.result != 'not_started' AND (? = 'order' OR before.task_id = this.task_id)
       ORDER BY before.rowid DESC LIMIT 1`,
    )
    .get(attemptId, scope);
  return row && ({ ...row } as unknown as {
    attemptId: string; role: string; taskState: string; result: string; outcome: string | null;
    sessionId: string | null; runDir: string; minutes: number; startedAt: string; endedAt: string | null;
    harness: string | null; summary: string | null;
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
