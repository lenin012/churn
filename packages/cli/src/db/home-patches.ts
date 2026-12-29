// The patches of project homes that work orders return.
import { end, isDropped } from "./attempts.ts";
import { type Db, now, transaction } from "./connection.ts";
import { setMerged } from "./merges.ts";
import { isSettled } from "./owner-stops.ts";

/**
 * The patch of a project home that the order returns, if it is such an order. `patch` is what the owner is offered.
 * `proposed` and `tree` are the newest patch of a `reviewed` order and the tree that it gives.
 */
export function homePatchOf(db: Db, orderId: string) {
  const row = db
    .prepare("SELECT base_commit, patch_path, reviewed, proposed_path, tree FROM home_patches WHERE order_id = ?")
    .get(orderId);
  return row && {
    base: row.base_commit as string,
    patch: row.patch_path as string | null,
    reviewed: row.reviewed === 1,
    proposed: row.proposed_path as string | null,
    tree: row.tree as string | null,
  };
}

/** The finished patches of project homes, the oldest first. */
export function readyHomePatches(db: Db) {
  return db
    .prepare(
      `SELECT order_id AS orderId, repo, title, base_commit AS base, patch_path AS patch, ready_at AS readyAt, reviewed, tree
       FROM home_patches JOIN orders USING (order_id)
       WHERE state = 'merged' AND patch_path IS NOT NULL ORDER BY ready_at, order_id`,
    )
    .all()
    .map((row) => ({ ...row, reviewed: row.reviewed === 1 })) as unknown as {
      orderId: string; repo: string; title: string; base: string; patch: string; readyAt: string; reviewed: boolean;
      tree: string | null;
    }[];
}

/**
 * Whether every other task of the attempt's order asks for no more work. In an order whose patch is reviewed, a task of
 * `reviewRole` asks for none, because it reads what this attempt makes.
 */
export function isLastTask(db: Db, attemptId: string, reviewRole?: string): boolean {
  return !db
    .prepare(
      `SELECT 1 FROM tasks JOIN attempts this ON this.order_id = tasks.order_id AND this.task_id != tasks.task_id
       WHERE this.attempt_id = ? AND NOT ${isSettled}
       AND NOT (tasks.role IS ? AND EXISTS
         (SELECT 1 FROM home_patches WHERE home_patches.order_id = tasks.order_id AND reviewed = 1))`,
    )
    .get(attemptId, reviewRole ?? null);
}

/**
 * Passes the attempt that made the patch and ends its order as merged, in one step and with no commit. A task added
 * since the patch was made leaves the order open, for that task's attempt to make another.
 */
export function completeHomePatch(db: Db, attemptId: string, patchPath: string) {
  transaction(db, () => {
    if (isDropped(db, attemptId)) return;
    if (isLastTask(db, attemptId)) {
      const orderId = db.prepare("SELECT order_id FROM attempts WHERE attempt_id = ?").get(attemptId)!.order_id as string;
      db.prepare("UPDATE home_patches SET attempt_id = ?, patch_path = ?, ready_at = ? WHERE order_id = ?")
        .run(attemptId, patchPath, now(), orderId);
      setMerged(db, orderId, null);
    }
    end(db, attemptId, true);
  });
}

/**
 * Passes the attempt that made a patch for review, and leaves its order open. The patch replaces any earlier one, and
 * nothing is offered until a review approves it.
 */
export function proposeHomePatch(db: Db, attemptId: string, path: string, tree: string) {
  transaction(db, () => {
    if (isDropped(db, attemptId)) return;
    db.prepare(
      `UPDATE home_patches SET attempt_id = ?1, proposed_path = ?2, tree = ?3, patch_path = NULL, ready_at = NULL
       WHERE order_id = (SELECT order_id FROM attempts WHERE attempt_id = ?1)`,
    ).run(attemptId, path, tree);
    end(db, attemptId, true);
  });
}

/**
 * Passes the review that approved `change`, offers the proposed patch, and ends its order as merged, with no commit. It
 * refuses a change that is not the proposal. As in `completeHomePatch`, a task added meanwhile leaves the order open.
 */
export function approveHomePatch(db: Db, attemptId: string, change: string) {
  transaction(db, () => {
    if (isDropped(db, attemptId)) return;
    const { order_id: orderId, base_commit: base, tree } = db
      // `attempts` has a `base_commit` of its own.
      .prepare(
        `SELECT order_id, home_patches.base_commit, tree FROM home_patches JOIN attempts USING (order_id)
         WHERE attempts.attempt_id = ?`,
      )
      .get(attemptId)!;
    if (tree === null || change !== `home:${base}:${tree}`) {
      throw new Error(`the reviewed change ${change} is not the proposed patch of ${orderId}`);
    }
    db.prepare("UPDATE attempts SET reviewed_change = ? WHERE attempt_id = ?").run(change, attemptId);
    if (isLastTask(db, attemptId)) {
      db.prepare("UPDATE home_patches SET patch_path = proposed_path, ready_at = ? WHERE order_id = ?")
        .run(now(), orderId!);
      setMerged(db, orderId as string, null);
    }
    end(db, attemptId, true);
  });
}
