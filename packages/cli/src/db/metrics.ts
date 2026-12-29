// What the metrics of earlier attempts and of landings need: restored values and default landings.
import type { FirstPassEvidence } from "../landing-first-pass.ts";
import { type Db, now, transaction } from "./connection.ts";

/**
 * An ended attempt with tokens of which nothing about the model was read (ADR 0104). One with calls but no model used
 * several models, so it is not one.
 */
const isLegacy = `ended_at IS NOT NULL AND input_tokens IS NOT NULL AND model IS NULL AND model_source IS NULL
  AND model_calls IS NULL AND model_parts IS NULL AND tokens_lower_bound IS NULL
  AND cache_creation_5m_tokens IS NULL AND cache_creation_1h_tokens IS NULL`;

/**
 * The repository's ended attempts with tokens that lack a model or a harness. `laterRunDirs` are those of the later
 * attempts of the order in the same session, whose launches wrote on in the same transcript.
 */
export function usageToRestore(db: Db, repo: string) {
  const later = db.prepare(
    `SELECT later.run_dir AS runDir FROM attempts this JOIN attempts later ON later.order_id = this.order_id
       AND later.session_id = this.session_id AND later.rowid > this.rowid
     WHERE this.attempt_id = ? ORDER BY later.rowid`,
  );
  return transaction(db, () =>
    db
      .prepare(
        `SELECT attempt_id AS attemptId, run_dir AS runDir, harness, attempts.home_commit AS homeCommit,
           input_tokens AS inputTokens, cache_read_tokens AS cacheReadTokens,
           cache_creation_tokens AS cacheCreationTokens, output_tokens AS outputTokens, (${isLegacy}) AS legacy
         FROM attempts JOIN orders USING (order_id)
         WHERE repo = ? AND ended_at IS NOT NULL AND input_tokens IS NOT NULL AND (harness IS NULL OR (${isLegacy}))
         ORDER BY attempts.rowid`,
      )
      .all(repo)
      .map((row) => ({
        ...(row as unknown as {
          attemptId: string; runDir: string; harness: string | null; homeCommit: string | null; inputTokens: number;
          cacheReadTokens: number; cacheCreationTokens: number; outputTokens: number;
        }),
        legacy: Boolean(row.legacy),
        laterRunDirs: later.all(row.attemptId!).map((next) => next.runDir as string),
      })),
  );
}

/**
 * Fills what an earlier attempt lacks, and never a token total. The harness is written only where there is none, and the
 * model only while the attempt is still legacy. Says which of the two it wrote.
 */
export function setRestoredUsage(
  db: Db,
  attemptId: string,
  { harness, model }: {
    harness?: string;
    model?: {
      id: string;
      source: "restored" | "inferred";
      calls?: number;
      cacheLifetimes?: { fiveMinutes: number; oneHour: number };
    };
  },
) {
  return transaction(db, () => ({
    harness: harness !== undefined &&
      db.prepare("UPDATE attempts SET harness = ? WHERE attempt_id = ? AND harness IS NULL").run(harness, attemptId)
        .changes > 0,
    model: model !== undefined &&
      db
        .prepare(
          `UPDATE attempts SET model = ?, model_source = ?, model_calls = ?, cache_creation_5m_tokens = ?,
             cache_creation_1h_tokens = ? WHERE attempt_id = ? AND ${isLegacy}`,
        )
        .run(model.id, model.source, model.calls ?? null, model.cacheLifetimes?.fiveMinutes ?? null,
          model.cacheLifetimes?.oneHour ?? null, attemptId).changes > 0,
  }));
}

/**
 * Records when the merged commit of an order was committed, if the order is merged at it, has no observed merge and is
 * no home patch. A time already restored stays. Says whether it wrote.
 */
export function setRestoredLanding(
  db: Db,
  orderId: string,
  { commit, target, committedAt }: { commit: string; target: string; committedAt: string },
): boolean {
  return db.prepare(
    `INSERT INTO restored_landings (order_id, commit_sha, target, committed_at, restored_at)
     SELECT order_id, merged_commit, ?, ?, ? FROM orders
     WHERE order_id = ? AND state = 'merged' AND merged_commit = ?
       AND NOT EXISTS (SELECT 1 FROM outbox WHERE name = 'order.merged' AND json_extract(data, '$.id') = orders.order_id)
       AND NOT EXISTS (SELECT 1 FROM home_patches WHERE home_patches.order_id = orders.order_id)
     ON CONFLICT DO NOTHING`,
  ).run(target, committedAt, now(), orderId, commit).changes > 0;
}

/** A metric of a landing as `churn restore-landings` found it. `base` and `target` are what Git was asked about. */
export type RestoredMetric = {
  commit: string;
  metric: "changed_lines" | "first_pass";
  value: number;
  source: "attempt_ranges" | "trailers" | "group_records";
  base: string | null;
  target: string | null;
};

/** Writes nothing over an observed or an earlier restored value; says whether it wrote. */
export function setRestoredMetric(db: Db, orderId: string, restored: RestoredMetric): boolean {
  const { commit, metric, value, source, base, target } = restored;
  return db.prepare(
    `INSERT INTO restored_landing_metrics
       (order_id, commit_sha, metric, value, source, base_commit, target, restored_at)
     SELECT order_id, merged_commit, ?, ?, ?, ?, ?, ? FROM orders
     WHERE order_id = ? AND state = 'merged' AND merged_commit = ?
       AND NOT EXISTS (SELECT 1 FROM home_patches WHERE home_patches.order_id = orders.order_id)
       AND NOT EXISTS (SELECT 1 FROM default_landings observed WHERE observed.order_id = orders.order_id
         AND observed.commit_sha = orders.merged_commit
         AND CASE ? WHEN 'changed_lines' THEN observed.changed_lines ELSE observed.first_pass END IS NOT NULL)
     ON CONFLICT DO NOTHING`,
  ).run(metric, value, source, base, target, now(), orderId, commit, metric).changes > 0;
}

/** A proved and authorized commit that a merge is about to put on the default branch. */
export type DefaultLanding = {
  attemptId: string;
  target: string;
  commit: string;
  homeCommit: string | null;
  changedLines: number | null;
  firstPass: boolean | null;
};

export function setDefaultLanding(db: Db, orderId: string, landing: DefaultLanding) {
  const { attemptId, target, commit, homeCommit, changedLines, firstPass } = landing;
  db.prepare(
    `INSERT OR REPLACE INTO default_landings
       (order_id, attempt_id, target, commit_sha, home_commit, changed_lines, first_pass)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(orderId, attemptId, target, commit, homeCommit, changedLines, firstPass === null ? null : Number(firstPass));
}

/** What `firstPassOf` reads of the order and, if it lands a feature, of that feature's slices. */
export function firstPassEvidence(db: Db, orderId: string): FirstPassEvidence {
  const slices = db.prepare(
    `SELECT order_id FROM feature_slices
     WHERE feature_id = (SELECT request_id FROM features WHERE landing_order_id = ?)`,
  ).all(orderId);
  const ids = JSON.stringify([orderId, ...slices.map((row) => row.order_id as string)]);
  const all = <T>(sql: string) => db.prepare(sql).all(ids).map((row) => ({ ...row }) as unknown as T);
  const ofGroup = "(SELECT value FROM json_each(?))";
  return {
    attempts: all<FirstPassEvidence["attempts"][number]>(
      `SELECT attempt_id AS attemptId, task_id AS taskId, result, outcome, started_at AS startedAt,
         ended_at AS endedAt
       FROM attempts WHERE order_id IN ${ofGroup} ORDER BY rowid`,
    ),
    started: new Set(all<{ id: string }>(
      `SELECT json_extract(data, '$.id') AS id FROM outbox
       WHERE name = 'attempt.started' AND json_extract(data, '$.orderId') IN ${ofGroup}`,
    ).map(({ id }) => id)),
    changes: all<FirstPassEvidence["changes"][number]>(
      `SELECT name, json_extract(data, '$.id') AS orderId, at FROM outbox
       WHERE name = 'order.blocked' AND json_extract(data, '$.id') IN ${ofGroup}`,
    ),
    events: all<FirstPassEvidence["events"][number]>(
      `SELECT kind FROM events WHERE kind = 'merge_failed' AND order_id IN ${ofGroup}`,
    ),
    ownerGates: all<FirstPassEvidence["ownerGates"][number]>(
      `SELECT order_id AS orderId, opened_at AS openedAt FROM owner_gates WHERE order_id IN ${ofGroup}`,
    ),
  };
}

export function defaultLanding(db: Db, orderId: string): DefaultLanding | undefined {
  const row = db.prepare("SELECT * FROM default_landings WHERE order_id = ?").get(orderId);
  return row && {
    attemptId: row.attempt_id as string,
    target: row.target as string,
    commit: row.commit_sha as string,
    homeCommit: row.home_commit as string | null,
    changedLines: row.changed_lines as number | null,
    firstPass: row.first_pass === null ? null : Boolean(row.first_pass),
  };
}
