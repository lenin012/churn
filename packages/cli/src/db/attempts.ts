// The records of attempts: their state, usage and reports.
import type { SettlementReading } from "@churn/contracts";
import { type Finding, reviewText } from "../review-findings.ts";
import { type Db, now, transaction } from "./connection.ts";
import { addAttemptOutbox } from "./outbox.ts";

/** What a reading of an attempt's session says it used. */
export type Usage = Pick<
  SettlementReading,
  "tokens" | "refusedCalls" | "model" | "modelCalls" | "cacheLifetimes" | "modelParts" | "lowerBound"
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

/**
 * Keeps in the summary of a running attempt why its agent, as far as is known, has not begun a turn, so that a lost
 * wrapper leaves that behind. `null` takes it back.
 */
export function setPreTurn(db: Db, attemptId: string, reason: string | null) {
  db.prepare("UPDATE attempts SET summary = ? WHERE attempt_id = ? AND result = 'running'").run(reason, attemptId);
}

/** An attempt that was settled without its wrapper, or that the owner stopped, stays so. */
export const isDropped = (db: Db, attemptId: string) =>
  Boolean(
    db.prepare("SELECT 1 FROM attempts WHERE attempt_id = ? AND result IN ('lost', 'not_started', 'stopped')").get(attemptId),
  );

/** Without a reading the columns stay NULL. Call inside the transaction that settles the attempt. */
export function setUsage(db: Db, attemptId: string, usage?: Usage) {
  if (!usage) return;
  const { tokens, refusedCalls, model, modelCalls, cacheLifetimes, modelParts, lowerBound } = usage;
  db.prepare(
    `UPDATE attempts SET input_tokens = ?, cache_read_tokens = ?, cache_creation_tokens = ?, output_tokens = ?,
       refused_calls = ?, model = ?, model_calls = ?, cache_creation_5m_tokens = ?, cache_creation_1h_tokens = ?,
       tokens_lower_bound = ?, model_parts = ?
     WHERE attempt_id = ?`,
  ).run(tokens?.input ?? null, tokens?.cacheRead ?? null, tokens?.cacheCreation ?? null, tokens?.output ?? null,
    refusedCalls, model ?? null, modelCalls ?? null, cacheLifetimes?.fiveMinutes ?? null,
    cacheLifetimes?.oneHour ?? null, lowerBound === undefined ? null : Number(lowerBound),
    modelParts ? JSON.stringify(modelParts) : null, attemptId);
}

/** A curator run of a request, or a foreman run of a work order, that ended. */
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
    changedLines: number;
    endedAt: string;
    usage?: Usage;
    endReason?: "transcript_quiet";
  },
): boolean {
  return transaction(db, () => {
    if (isDropped(db, attemptId)) return false;
    db.prepare(
      `UPDATE attempts SET result = ?, outcome = ?, summary = ?, findings = ?, changed_lines = ?, ended_at = ?,
         end_reason = ?
       WHERE attempt_id = ?`,
    ).run(result.result, result.outcome ?? null, result.summary ?? null,
      result.findings ? JSON.stringify(result.findings) : null, result.changedLines, result.endedAt,
      result.endReason ?? null, attemptId);
    setUsage(db, attemptId, result.usage);
    return true;
  });
}

export function orderTitle(db: Db, attemptId: string): string {
  return db.prepare("SELECT title FROM orders JOIN attempts USING (order_id) WHERE attempt_id = ?").get(attemptId)!.title as string;
}

/** Inserts the `attempt_ended` event, once. Call inside a transaction. */
export function addEndedEvent(db: Db, attemptId: string, { error, settledAt }: { error?: string; settledAt?: string }) {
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
