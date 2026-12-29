// The periodic and manual full check runs of each opted-in repository, and their failing periods.
import { randomUUID } from "node:crypto";
import { type Db, now, transaction } from "./connection.ts";
import { startTime } from "./locks.ts";
import { groupState } from "./test-line.ts";

/** Opts the repository in at `tip` if it is not, and keeps its interval. */
export function optInFullChecks(db: Db, repo: string, tip: string, every: number) {
  db.prepare(
    `INSERT INTO full_check_projects (repo, opted_in_commit, opted_in_at, every_merges) VALUES (?, ?, ?, ?)
     ON CONFLICT (repo) DO UPDATE SET every_merges = excluded.every_merges`,
  ).run(repo, tip, now(), every);
}

/** Forgets the opt-in tip, the count and the failing period. */
export function optOutFullChecks(db: Db, repo: string) {
  transaction(db, () => {
    db.prepare("DELETE FROM full_check_projects WHERE repo = ?").run(repo);
    db.prepare("DELETE FROM full_check_landings WHERE repo = ? AND run_id IS NULL").run(repo);
    db.prepare("UPDATE full_check_periods SET closed_at = ? WHERE repo = ? AND closed_at IS NULL").run(now(), repo);
  });
}

export function fullCheckProject(db: Db, repo: string) {
  const row = db
    .prepare("SELECT opted_in_commit, status_commit, last_pass_commit FROM full_check_projects WHERE repo = ?")
    .get(repo);
  return row && {
    optedInCommit: row.opted_in_commit as string,
    statusCommit: row.status_commit as string | null,
    lastPassCommit: row.last_pass_commit as string | null,
  };
}

export function runningFullRun(db: Db, repo: string) {
  const row = db
    .prepare(
      `SELECT run_id, source, commit_sha, pid, started, group_pid, group_started, restarted, asked_at FROM full_check_runs
       WHERE repo = ? AND state = 'running'`,
    )
    .get(repo);
  return row && {
    runId: row.run_id as string,
    source: row.source as "periodic" | "manual",
    commit: row.commit_sha as string | null,
    lives: row.started !== null && startTime(row.pid as number) === row.started,
    group: row.group_pid as number | null,
    groupStarted: row.group_started as string | null,
    restarted: Boolean(row.restarted),
    askedAt: row.asked_at as string,
  };
}

export function fullRun(db: Db, runId: string) {
  const row = db.prepare("SELECT repo, commit_sha, pid, state FROM full_check_runs WHERE run_id = ?").get(runId);
  return row && {
    repo: row.repo as string,
    commit: row.commit_sha as string | null,
    pid: row.pid as number,
    state: row.state as string,
  };
}

/** The repositories that have something a reconcile may have to do for their full runs. */
export function fullCheckRepos(db: Db): string[] {
  return db
    .prepare("SELECT repo FROM full_check_projects UNION SELECT repo FROM full_check_runs WHERE state = 'running'")
    .all()
    .map((row) => row.repo as string);
}

/** Whether `every` landings, or those of the stored interval, have no run yet, and no run is under way. Only reads. */
export function isFullRunDue(db: Db, repo: string, every?: number): boolean {
  return Boolean(
    db
      .prepare(
        `SELECT 1 FROM full_check_projects p WHERE repo = ?
         AND (SELECT COUNT(*) FROM full_check_landings l
              WHERE l.repo = p.repo AND landed_at IS NOT NULL AND run_id IS NULL) >= COALESCE(?, every_merges)
         AND NOT EXISTS (SELECT 1 FROM full_check_runs r WHERE r.repo = p.repo AND state = 'running')`,
      )
      .get(repo, every ?? null),
  );
}

/** The landings that no run has spent. */
export function unspentLandings(db: Db, repo: string): { orderId: string; commit: string }[] {
  return db
    .prepare(
      "SELECT order_id, commit_sha FROM full_check_landings WHERE repo = ? AND landed_at IS NOT NULL AND run_id IS NULL",
    )
    .all(repo)
    .map((row) => ({ orderId: row.order_id as string, commit: row.commit_sha as string }));
}

export function spendLanding(db: Db, orderId: string, runId: string) {
  db.prepare("UPDATE full_check_landings SET run_id = ? WHERE order_id = ? AND run_id IS NULL").run(runId, orderId);
}

export function setRunCommit(db: Db, runId: string, commit: string) {
  db.prepare("UPDATE full_check_runs SET commit_sha = ? WHERE run_id = ?").run(commit, runId);
}

/**
 * Starts a dead periodic run once more, and ends any other dead run: a manual one, one that has died twice, or one of a
 * repository that has opted out.
 */
export function recoverRun(db: Db, repo: string, runId: string, start: () => number | undefined) {
  // Read again under the write lock, so that of two callers only one starts a process.
  transaction(db, () => {
    const run = runningFullRun(db, repo);
    if (run?.runId !== runId || run.lives) return;
    if (run.source === "manual" || run.restarted || !fullCheckProject(db, repo)) {
      endRun(db, runId, { state: "interrupted", reason: "its process died", failures: [] });
      return;
    }
    const pid = start();
    if (pid === undefined) throw new Error("the full run did not start");
    db.prepare(
      `UPDATE full_check_runs SET pid = ?, started = ?, group_pid = NULL, group_started = NULL, restarted = 1
       WHERE run_id = ?`,
    ).run(pid, startTime(pid) ?? null, runId);
  });
}

/** Starts a full run and records it, unless the repository has one. */
export function claimRun(
  db: Db,
  { repo, source, commit, start }:
    { repo: string; source: "periodic" | "manual"; commit: string | null; start: (runId: string) => number | undefined },
): string {
  return transaction(db, () => {
    const running = runningFullRun(db, repo);
    if (running) {
      // A manual run whose process and check are gone is over. A periodic one is for a reconcile to restart.
      if (running.lives || running.source !== "manual" || groupState(running) !== "ended") {
        throw new Error(`a full run of ${repo} is under way, of ${running.commit ?? "a commit not yet resolved"} \
since ${running.askedAt}`);
      }
      endRun(db, running.runId, { state: "interrupted", reason: "its process died", failures: [] });
    }
    const runId = randomUUID();
    const pid = start(runId);
    if (pid === undefined) throw new Error("the full run did not start");
    db.prepare(
      `INSERT INTO full_check_runs (run_id, repo, source, commit_sha, state, pid, started, asked_at)
       VALUES (?, ?, ?, ?, 'running', ?, ?, ?)`,
    ).run(runId, repo, source, commit, pid, startTime(pid) ?? null, now());
    return runId;
  });
}

export function setRunGroup(db: Db, runId: string, group: number) {
  db.prepare("UPDATE full_check_runs SET group_pid = ?, group_started = ? WHERE run_id = ?")
    .run(group, startTime(group) ?? null, runId);
}

export interface RunResult {
  state: "passed" | "failed" | "interrupted";
  reason: string | null;
  failures: { name: string; timedOut: boolean; excerpt: string }[];
}

/** Stores the result of a run that is still running, and returns its repository and commit. */
export function endRun(db: Db, runId: string, { state, reason, failures }: RunResult) {
  const row = db
    .prepare(
      `UPDATE full_check_runs SET state = ?, reason = ?, failures = ?, ended_at = ?
       WHERE run_id = ? AND state = 'running' RETURNING repo, commit_sha`,
    )
    .get(state, reason, JSON.stringify(failures), now(), runId);
  return row && { repo: row.repo as string, commit: row.commit_sha as string | null };
}

/** The newest judged commit passed: it is Last pass, and the failing period is over. */
export function applyFullPass(db: Db, repo: string, commit: string) {
  const at = now();
  db.prepare("UPDATE full_check_projects SET status_commit = ?, last_pass_commit = ?, last_pass_at = ? WHERE repo = ?")
    .run(commit, commit, at, repo);
  db.prepare("UPDATE full_check_periods SET closed_at = ? WHERE repo = ? AND closed_at IS NULL").run(at, repo);
}

/**
 * The newest judged commit failed. It opens a failing period if none is open, and returns the one that it opened, with
 * the commit that the failing range starts from.
 */
export function applyFullFailure(db: Db, repo: string, commit: string, runId: string) {
  db.prepare("UPDATE full_check_projects SET status_commit = ? WHERE repo = ?").run(commit, repo);
  const row = db
    .prepare(
      `INSERT INTO full_check_periods (period_id, repo, since_commit, since_at, from_commit, run_id)
       SELECT ?, repo, ?, ?, COALESCE(last_pass_commit, opted_in_commit), ? FROM full_check_projects WHERE repo = ?
       ON CONFLICT (repo) WHERE closed_at IS NULL DO NOTHING
       RETURNING period_id, from_commit`,
    )
    .get(randomUUID(), commit, now(), runId, repo);
  return row && { periodId: row.period_id as string, from: row.from_commit as string };
}

export function setPeriodRequest(db: Db, periodId: string, requestId: string) {
  db.prepare("UPDATE full_check_periods SET request_id = ? WHERE period_id = ?").run(requestId, periodId);
}

/** Whether the request is the repair draft of a failing period, open or closed. */
export function isRepairRequest(db: Db, requestId: string): boolean {
  return db.prepare("SELECT 1 FROM full_check_periods WHERE request_id = ?").get(requestId) !== undefined;
}

/** For each opted-in repository, its last full pass and its open failing period. */
export function fullCheckRecords(db: Db) {
  return db
    .prepare(
      `SELECT p.repo, last_pass_commit, last_pass_at, since_commit, since_at, from_commit FROM full_check_projects p
       LEFT JOIN full_check_periods f ON f.repo = p.repo AND f.closed_at IS NULL`,
    )
    .all()
    .map((row) => ({ ...row }) as {
      repo: string; last_pass_commit: string | null; last_pass_at: string | null;
      since_commit: string | null; since_at: string | null; from_commit: string | null;
    });
}
