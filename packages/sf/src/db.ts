// Every statement that reads or writes `<state>/sf.sqlite` is here.
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

const migrations = [
  `CREATE TABLE orders (
     order_id TEXT PRIMARY KEY,
     factory TEXT NOT NULL,
     repo TEXT NOT NULL,
     slug TEXT NOT NULL,
     title TEXT NOT NULL,
     goal TEXT NOT NULL,
     done_when TEXT,
     state TEXT NOT NULL CHECK (state IN ('open', 'blocked', 'merged', 'cancelled')),
     reason TEXT,
     branch TEXT NOT NULL,
     definition_hash TEXT NOT NULL,
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL,
     UNIQUE (repo, slug)
   );
   CREATE TABLE tasks (
     task_id TEXT PRIMARY KEY,
     order_id TEXT NOT NULL REFERENCES orders,
     n INTEGER NOT NULL,
     role TEXT NOT NULL,
     brief TEXT NOT NULL,
     state TEXT NOT NULL CHECK (state IN ('waiting', 'running', 'passed', 'failed')),
     checks TEXT NOT NULL,
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL,
     UNIQUE (order_id, n)
   );
   CREATE TABLE attempts (
     attempt_id TEXT PRIMARY KEY,
     order_id TEXT NOT NULL REFERENCES orders,
     task_id TEXT NOT NULL REFERENCES tasks,
     event_id TEXT UNIQUE,
     starter_pid INTEGER NOT NULL,
     terminal TEXT,
     run_dir TEXT NOT NULL,
     base_commit TEXT,
     head_commit TEXT,
     result TEXT NOT NULL CHECK (result IN ('running', 'reported', 'no_report', 'over_minutes', 'over_diff', 'lost', 'not_started')),
     outcome TEXT,
     summary TEXT,
     changed_lines INTEGER,
     minutes REAL NOT NULL,
     started_at TEXT NOT NULL,
     ended_at TEXT
   );
   CREATE TABLE proofs (
     order_id TEXT NOT NULL REFERENCES orders,
     name TEXT NOT NULL,
     commit_sha TEXT NOT NULL,
     task_id TEXT NOT NULL REFERENCES tasks,
     attempt_id TEXT NOT NULL REFERENCES attempts,
     command TEXT NOT NULL,
     exit_code INTEGER,
     passed INTEGER NOT NULL,
     timed_out INTEGER NOT NULL,
     log_path TEXT NOT NULL,
     output_sha256 TEXT NOT NULL,
     ran_at TEXT NOT NULL,
     UNIQUE (order_id, name, commit_sha)
   );
   CREATE TABLE events (
     event_id TEXT PRIMARY KEY,
     order_id TEXT NOT NULL REFERENCES orders,
     kind TEXT NOT NULL CHECK (kind IN ('input', 'attempt_ended')),
     payload TEXT NOT NULL,
     created_at TEXT NOT NULL,
     settled_at TEXT
   );`,
];

export type Db = DatabaseSync;

const now = () => new Date().toISOString();

/** Takes the write lock at once: a transaction that reads first and then writes fails without waiting. */
function transaction<T>(db: Db, run: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const value = run();
    db.exec("COMMIT");
    return value;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function openDb(path: string): Db {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path, { timeout: 5_000, enableForeignKeyConstraints: true });
  useWal(db);
  transaction(db, () => {
    db.exec("CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)");
    const row = db.prepare("SELECT version FROM schema_version").get();
    if (!row) db.exec("INSERT INTO schema_version VALUES (0)");
    const version = Number(row?.version ?? 0);
    if (version > migrations.length) throw new Error(`${path} has schema version ${version}, newer than this sf`);
    for (const migration of migrations.slice(version)) db.exec(migration);
    db.prepare("UPDATE schema_version SET version = ?").run(migrations.length);
  });
  return db;
}

/** SQLite does not wait out the busy timeout when processes switch a new file to WAL at once. */
function useWal(db: Db) {
  for (const deadline = Date.now() + 5_000; ; ) {
    try {
      db.exec("PRAGMA journal_mode = WAL");
      return;
    } catch (error) {
      if ((error as { errcode?: number }).errcode !== 5 || Date.now() > deadline) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
}

export interface Claim {
  factory: string;
  repo: string;
  slug: string;
  title: string;
  goal: string;
  definitionHash: string;
  role: string;
  checks: string[];
  eventId?: string;
  minutes: number;
  /** The highest attempt number of this slug and role that has a run directory. */
  lastRunDir: number;
  runDir: (attemptId: string) => string;
}

export interface Claimed {
  attemptId: string;
  runDir: string;
  checks: string[];
  startedAt: string;
}

export function attemptByEvent(db: Db, eventId: string): { terminal: string | null; runDir: string } | undefined {
  const row = db.prepare("SELECT terminal, run_dir FROM attempts WHERE event_id = ?").get(eventId);
  return row && { terminal: row.terminal as string | null, runDir: row.run_dir as string };
}

/** Inserts the attempt, and its order and task if they are new. */
export function claimAttempt(db: Db, claim: Claim): Claimed | { existing: { terminal: string | null; runDir: string } } {
  return transaction(db, () => {
    const existing = claim.eventId === undefined ? undefined : attemptByEvent(db, claim.eventId);
    if (existing) return { existing };
    const at = now();

    db.prepare(
      `INSERT INTO orders (order_id, factory, repo, slug, title, goal, state, branch, definition_hash, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?) ON CONFLICT (repo, slug) DO NOTHING`,
    ).run(`${claim.factory}/${claim.slug}`, claim.factory, claim.repo, claim.slug, claim.title, claim.goal,
      `sf/${claim.slug}`, claim.definitionHash, at, at);
    const orderId = db.prepare("SELECT order_id FROM orders WHERE repo = ? AND slug = ?").get(claim.repo, claim.slug)!
      .order_id as string;

    let task = db
      .prepare("SELECT task_id, checks FROM tasks WHERE order_id = ? AND role = ? AND state IN ('waiting', 'running')")
      .get(orderId, claim.role) as { task_id: string; checks: string } | undefined;
    if (!task) {
      const n = Number(db.prepare("SELECT COALESCE(MAX(n), 0) + 1 AS n FROM tasks WHERE order_id = ?").get(orderId)!.n);
      task = { task_id: `${orderId}#${n}`, checks: JSON.stringify(claim.checks) };
      db.prepare(
        `INSERT INTO tasks (task_id, order_id, n, role, brief, state, checks, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'waiting', ?, ?, ?)`,
      ).run(task.task_id, orderId, n, claim.role, claim.goal, task.checks, at, at);
    }

    const prefix = `${claim.slug}/${claim.role}/`;
    const taken = db
      .prepare("SELECT attempt_id FROM attempts WHERE substr(attempt_id, 1, length(?1)) = ?1")
      .all(prefix)
      .map((row) => Number((row.attempt_id as string).slice(prefix.length)));
    const attemptId = `${prefix}${Math.max(claim.lastRunDir, ...taken) + 1}`;
    const runDir = claim.runDir(attemptId);

    db.prepare(
      `INSERT INTO attempts (attempt_id, order_id, task_id, event_id, starter_pid, run_dir, result, minutes, started_at)
       VALUES (?, ?, ?, ?, ?, ?, 'running', ?, ?)`,
    ).run(attemptId, orderId, task.task_id, claim.eventId ?? null, process.pid, runDir, claim.minutes, at);
    setTaskState(db, task.task_id, "running");
    return { attemptId, runDir, checks: JSON.parse(task.checks), startedAt: at };
  });
}

function setTaskState(db: Db, taskId: string, state: "waiting" | "running" | "passed" | "failed") {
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
  db.prepare("UPDATE attempts SET head_commit = ? WHERE attempt_id = ?").run(commit, attemptId);
}

export function setNotStarted(db: Db, attemptId: string, error: string) {
  transaction(db, () => {
    const at = now();
    db.prepare("UPDATE attempts SET result = 'not_started', summary = ?, ended_at = ? WHERE attempt_id = ?").run(error, at, attemptId);
    const { task_id } = db.prepare("SELECT task_id FROM attempts WHERE attempt_id = ?").get(attemptId)!;
    const other = db.prepare("SELECT 1 FROM attempts WHERE task_id = ? AND result = 'running'").get(task_id!);
    if (!other) setTaskState(db, task_id as string, "waiting");
  });
}

export function recordResult(
  db: Db,
  attemptId: string,
  result: { result: string; outcome?: string; summary?: string; changedLines: number; endedAt: string },
) {
  db.prepare(
    "UPDATE attempts SET result = ?, outcome = ?, summary = ?, changed_lines = ?, ended_at = ? WHERE attempt_id = ?",
  ).run(result.result, result.outcome ?? null, result.summary ?? null, result.changedLines, result.endedAt, attemptId);
}

export function orderTitle(db: Db, attemptId: string): string {
  return db.prepare("SELECT title FROM orders JOIN attempts USING (order_id) WHERE attempt_id = ?").get(attemptId)!.title as string;
}

export interface Proof {
  name: string;
  commit: string;
  command: string;
  exitCode: number | null;
  passed: boolean;
  timedOut: boolean;
  logPath: string;
  outputSha256: string;
}

export function recordProof(db: Db, attemptId: string, proof: Proof) {
  db.prepare(
    `INSERT INTO proofs (order_id, name, commit_sha, task_id, attempt_id, command, exit_code, passed, timed_out, log_path,
       output_sha256, ran_at)
     SELECT order_id, ?, ?, task_id, attempt_id, ?, ?, ?, ?, ?, ?, ? FROM attempts WHERE attempt_id = ?
     ON CONFLICT (order_id, name, commit_sha) DO UPDATE SET
       task_id = excluded.task_id, attempt_id = excluded.attempt_id, command = excluded.command,
       exit_code = excluded.exit_code, passed = excluded.passed, timed_out = excluded.timed_out,
       log_path = excluded.log_path, output_sha256 = excluded.output_sha256, ran_at = excluded.ran_at`,
  ).run(proof.name, proof.commit, proof.command, proof.exitCode, Number(proof.passed), Number(proof.timedOut),
    proof.logPath, proof.outputSha256, now(), attemptId);
}

/** Sets the task's state and inserts the `attempt_ended` event. Call inside a transaction. */
function end(db: Db, attemptId: string, passed: boolean, error?: string) {
  const attempt = db
    .prepare("SELECT order_id, task_id, result, outcome, head_commit FROM attempts WHERE attempt_id = ?")
    .get(attemptId)!;
  setTaskState(db, attempt.task_id as string, passed ? "passed" : "failed");
  const proofs = db
    .prepare("SELECT name, passed FROM proofs WHERE attempt_id = ? ORDER BY rowid")
    .all(attemptId)
    .map((proof) => ({ name: proof.name, passed: Boolean(proof.passed) }));
  const payload = { result: attempt.result, outcome: attempt.outcome, headCommit: attempt.head_commit, proofs, error };
  db.prepare(
    `INSERT INTO events (event_id, order_id, kind, payload, created_at) VALUES (?, ?, 'attempt_ended', ?, ?)
     ON CONFLICT (event_id) DO NOTHING`,
  ).run(`ended:${attemptId}`, attempt.order_id!, JSON.stringify(payload), now());
}

export function finishAttempt(db: Db, attemptId: string, passed: boolean, error?: string) {
  transaction(db, () => end(db, attemptId, passed, error));
}

const unfinished = `result != 'not_started'
  AND NOT EXISTS (SELECT 1 FROM events WHERE event_id = 'ended:' || attempts.attempt_id)`;

/** Attempts whose wrapper has not written their end. */
export function unfinishedAttempts(db: Db): { attemptId: string; terminal: string | null; starterPid: number }[] {
  return db
    .prepare(`SELECT attempt_id, terminal, starter_pid FROM attempts WHERE ${unfinished}`)
    .all()
    .map((row) => ({
      attemptId: row.attempt_id as string,
      terminal: row.terminal as string | null,
      starterPid: row.starter_pid as number,
    }));
}

/** Ends an attempt whose wrapper is gone, unless it wrote the end first. A result it already wrote stays. */
export function settleLost(db: Db, attemptId: string) {
  transaction(db, () => {
    if (!db.prepare(`SELECT 1 FROM attempts WHERE attempt_id = ? AND ${unfinished}`).get(attemptId)) return;
    db.prepare("UPDATE attempts SET result = 'lost', ended_at = ? WHERE attempt_id = ? AND result = 'running'").run(now(), attemptId);
    end(db, attemptId, false);
  });
}

/** Everything the roster shows, newest work order first. */
export function rosterRows(db: Db) {
  const orders = db.prepare(
    `SELECT order_id, repo, slug, title, state, reason, branch, updated_at FROM orders ORDER BY created_at DESC, rowid DESC`,
  );
  const tasks = db.prepare("SELECT task_id, n, role, state, checks FROM tasks WHERE order_id = ? ORDER BY n");
  const attempts = db.prepare(
    `SELECT attempt_id, terminal, result, outcome, summary, changed_lines, minutes, started_at, ended_at, head_commit
     FROM attempts WHERE task_id = ? ORDER BY rowid`,
  );
  const proofs = db.prepare(
    "SELECT name, passed, timed_out, commit_sha, ran_at, log_path FROM proofs WHERE order_id = ? AND commit_sha = ?",
  );
  // One transaction, so that the parts agree with each other.
  return transaction(db, () =>
    orders.all().map((order) => ({
      ...order,
      tasks: tasks.all(order.order_id!).map((task) => {
        const own = attempts.all(task.task_id!);
        const head = own.findLast((attempt) => attempt.head_commit)?.head_commit;
        const names: string[] = JSON.parse(task.checks as string);
        const current = head ? proofs.all(order.order_id!, head) : [];
        return {
          ...task,
          attempts: own,
          proofs: names.flatMap((name) => current.filter((proof) => proof.name === name)),
        };
      }),
    })),
  );
}
