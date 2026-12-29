// The proofs and kept passes of checks, and what a merge ran.
import { type Db, now } from "./connection.ts";

export interface Proof {
  name: string;
  commit: string;
  command: string;
  exitCode: number | null;
  passed: boolean;
  timedOut: boolean;
  logPath: string;
  outputSha256: string;
  /** When the check ran, if not now. */
  ranAt?: string;
}

/**
 * The name under which `check_passes` and `proofs` keep a pass of one file. It is never the name of the whole check, so
 * a run of named files is no proof of the check, and no merge run is taken for one of named files.
 */
export const fileProof = (check: string, file: string) => `${check} -- ${file}`;

/** `homeCommit` is that of the factory which declared the command; without one, the attempt's pin. */
export function recordProof(db: Db, attemptId: string, proof: Proof & { homeCommit?: string | null }) {
  db.prepare(
    `INSERT INTO proofs (order_id, name, commit_sha, task_id, attempt_id, command, exit_code, passed, timed_out, log_path,
       output_sha256, ran_at, home_commit)
     SELECT order_id, ?, ?, task_id, attempt_id, ?, ?, ?, ?, ?, ?, ?, iif(?, home_commit, ?) FROM attempts
     WHERE attempt_id = ? AND result != 'stopped'
     ON CONFLICT (order_id, name, commit_sha) DO UPDATE SET
       task_id = excluded.task_id, attempt_id = excluded.attempt_id, command = excluded.command,
       exit_code = excluded.exit_code, passed = excluded.passed, timed_out = excluded.timed_out,
       log_path = excluded.log_path, output_sha256 = excluded.output_sha256, ran_at = excluded.ran_at,
       home_commit = excluded.home_commit`,
  ).run(proof.name, proof.commit, proof.command, proof.exitCode, Number(proof.passed), Number(proof.timedOut),
    proof.logPath, proof.outputSha256, proof.ranAt ?? now(), Number(proof.homeCommit === undefined),
    proof.homeCommit ?? null, attemptId);
}

/** Keeps a pass for the files of `tree`. The first one of a command stays, and so does its log. */
export function recordPass(db: Db, attemptId: string, tree: string, pass: Omit<Proof, "commit"> & { ranAt: string }) {
  db.prepare(
    `INSERT INTO check_passes (order_id, name, tree_sha, command, exit_code, log_path, output_sha256, ran_at)
     SELECT order_id, ?, ?, ?, ?, ?, ?, ? FROM attempts WHERE attempt_id = ? AND result != 'stopped'
     ON CONFLICT DO NOTHING`,
  ).run(pass.name, tree, pass.command, pass.exitCode, pass.logPath, pass.outputSha256, pass.ranAt, attemptId);
}

/** The pass that the attempt's work order has for this command on the files of `tree`. */
export function findPass(db: Db, attemptId: string, name: string, tree: string, command: string) {
  const row = db
    .prepare(
      `SELECT exit_code, log_path, output_sha256, ran_at FROM check_passes JOIN attempts USING (order_id)
       WHERE attempt_id = ? AND name = ? AND tree_sha = ? AND command = ?`,
    )
    .get(attemptId, name, tree, command);
  return row && {
    command,
    exitCode: row.exit_code as number,
    passed: true,
    timedOut: false,
    logPath: row.log_path as string,
    outputSha256: row.output_sha256 as string,
    ranAt: row.ran_at as string,
  };
}

/** Every check named by a task of the order. */
export function requiredChecks(db: Db, orderId: string): string[] {
  const tasks = db.prepare("SELECT checks FROM tasks WHERE order_id = ? ORDER BY n").all(orderId);
  return [...new Set(tasks.flatMap((task) => JSON.parse(task.checks as string) as string[]))];
}

/** Every check that has failed for the order. A failure of named files does not count. */
export function failedChecks(db: Db, orderId: string): string[] {
  // Both sources: past the cap a failed merge writes no event, and a later pass on the commit overwrites the proof.
  return db
    .prepare(
      `SELECT json_extract(value, '$.name') AS name FROM events, json_each(payload, '$.checks')
       WHERE order_id = ?1 AND kind = 'merge_failed'
       UNION SELECT name FROM proofs WHERE order_id = ?1 AND NOT passed
         -- The log tells a proof of one file from a check whose own name holds the separator.
         AND NOT (name LIKE '% -- %' AND log_path LIKE '%.files.%.log')`,
    )
    .all(orderId)
    .map((row) => row.name as string);
}

/**
 * With `scope` "merge", a proof whose log is in a run directory of one of the order's attempts does not count. The log
 * tells it apart, because a proof of a merge names an attempt too. With `home`, only a proof of this command under this
 * commit of the project home counts.
 */
export function hasPassingProof(
  db: Db,
  orderId: string,
  name: string,
  commit: string,
  scope?: "merge",
  home?: { commit: string; command: string },
): boolean {
  const notOfAttempt = `AND NOT EXISTS (SELECT 1 FROM attempts WHERE attempts.order_id = proofs.order_id
    AND substr(proofs.log_path, 1, length(run_dir) + 1) = run_dir || '/')`;
  return Boolean(
    db
      .prepare(
        `SELECT 1 FROM proofs WHERE order_id = ? AND name = ? AND commit_sha = ? AND passed ${scope ? notOfAttempt : ""}
         ${home ? "AND home_commit = ? AND command = ?" : ""}`,
      )
      .get(orderId, name, commit, ...(home ? [home.commit, home.command] : [])),
  );
}

/** A check that a merge began at `startedAt` and has now finished. */
export function recordGateRun(db: Db, orderId: string, name: string, commit: string, startedAt: string) {
  db.prepare("INSERT INTO gate_runs (order_id, name, commit_sha, started_at, ended_at) VALUES (?, ?, ?, ?, ?)").run(
    orderId, name, commit, startedAt, now());
}
