// The patches of project homes that work orders return.
import type { Db } from "./connection.ts";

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
