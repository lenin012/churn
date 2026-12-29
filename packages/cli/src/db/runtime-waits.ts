// Landings that await a full run, and projects that wait for a release that can read a commit.
import { type Db, now, transaction } from "./connection.ts";
import { optInFullChecks } from "./full-runs.ts";

/** Records, before the fast-forward, that the order is about to land `commit` on the default branch. */
export function addPendingLanding(
  db: Db,
  { repo, orderId, commit, tip, every }: { repo: string; orderId: string; commit: string; tip: string; every: number },
) {
  transaction(db, () => {
    optInFullChecks(db, repo, tip, every);
    db.prepare("INSERT OR REPLACE INTO full_check_landings (order_id, repo, commit_sha) VALUES (?, ?, ?)")
      .run(orderId, repo, commit);
  });
}

export function pendingLandings(db: Db, repo: string): { orderId: string; commit: string }[] {
  return db
    .prepare("SELECT order_id, commit_sha FROM full_check_landings WHERE repo = ? AND landed_at IS NULL")
    .all(repo)
    .map((row) => ({ orderId: row.order_id as string, commit: row.commit_sha as string }));
}

export function setLandingLanded(db: Db, orderId: string, commit: string) {
  db.prepare("UPDATE full_check_landings SET landed_at = ? WHERE order_id = ? AND commit_sha = ? AND landed_at IS NULL")
    .run(now(), orderId, commit);
}

export function dropPendingLanding(db: Db, orderId: string, commit: string) {
  db.prepare("DELETE FROM full_check_landings WHERE order_id = ? AND commit_sha = ? AND landed_at IS NULL")
    .run(orderId, commit);
}

/** A project's wait for a release that can read the commit that its order lands on `target` (ADR 0106). */
export interface RuntimeWait {
  repo: string;
  orderId: string;
  target: string;
  commit: string;
  reason: string;
  recordedAt: string;
  /** NULL until the target is known to hold the commit. */
  landedAt: string | null;
}

const selectRuntimeWaits = `SELECT repo, order_id AS orderId, target, commit_sha AS "commit", reason,
  recorded_at AS recordedAt, landed_at AS landedAt FROM pending_runtime_updates`;

/** Records, before the fast-forward, that the order is about to land a commit that this release cannot read. */
export function addRuntimeWait(db: Db, wait: Omit<RuntimeWait, "recordedAt" | "landedAt">) {
  db.prepare(
    `INSERT OR REPLACE INTO pending_runtime_updates (repo, order_id, target, commit_sha, reason, recorded_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(wait.repo, wait.orderId, wait.target, wait.commit, wait.reason, now());
}

/** The repository's wait, landed or not. */
export function runtimeWait(db: Db, repo: string): RuntimeWait | undefined {
  const row = db.prepare(`${selectRuntimeWaits} WHERE repo = ?`).get(repo);
  return row && ({ ...row } as unknown as RuntimeWait);
}

/** The repositories with a wait that no merge has confirmed. */
export function pendingRuntimeWaits(db: Db): string[] {
  return db.prepare("SELECT repo FROM pending_runtime_updates WHERE landed_at IS NULL").all().map((row) => row.repo as string);
}

/** Every wait of a database at any schema version: one that predates the table has none. */
export function runtimeWaitsAsIs(db: Db): RuntimeWait[] {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'pending_runtime_updates'").get()) return [];
  return db.prepare(`${selectRuntimeWaits} ORDER BY rowid`).all().map((row) => ({ ...row }) as unknown as RuntimeWait);
}

/** The waits whose commit has landed. */
export function runtimeWaits(db: Db): RuntimeWait[] {
  return db
    .prepare(`${selectRuntimeWaits} WHERE landed_at IS NOT NULL ORDER BY rowid`)
    .all()
    .map((row) => ({ ...row }) as unknown as RuntimeWait);
}

export function setRuntimeWaitLanded(db: Db, repo: string, commit: string) {
  db.prepare("UPDATE pending_runtime_updates SET landed_at = ? WHERE repo = ? AND commit_sha = ? AND landed_at IS NULL")
    .run(now(), repo, commit);
}

export function dropRuntimeWait(db: Db, repo: string, commit: string): boolean {
  return db.prepare("DELETE FROM pending_runtime_updates WHERE repo = ? AND commit_sha = ?").run(repo, commit).changes > 0;
}

export function setRuntimeWaitReason(db: Db, repo: string, commit: string, reason: string) {
  db.prepare("UPDATE pending_runtime_updates SET reason = ? WHERE repo = ? AND commit_sha = ?").run(reason, repo, commit);
}
