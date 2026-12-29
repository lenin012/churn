// What the lead reads and writes: its digest, its waits, and the orders that its runs hold.
import { type Db, now, transaction } from "./connection.ts";
import { hasStarted, isUnfinished, isWaiting, type Order, waitsFor } from "./orders.ts";
import { isHeld, ownerHold } from "./owner-stops.ts";

/** What the lead is told about a repository's unfinished work orders, oldest first. */
export function queueDigest(db: Db, repo: string) {
  return transaction(db, () =>
    db
      .prepare(
        `SELECT order_id, title, state, goal, kind, need, files, ${hasStarted} AS started, owner_released FROM orders
         WHERE repo = ? AND ${isUnfinished} ORDER BY created_at, rowid`,
      )
      .all(repo)
      .map((row) => ({
        id: row.order_id as string,
        title: row.title as string,
        state: row.state as Order["state"],
        kind: row.kind as string | null,
        need: (row.need as string | null) ?? (row.goal as string).trim().slice(0, 300),
        files: JSON.parse((row.files as string | null) ?? "[]") as string[],
        started: Boolean(row.started),
        released: Boolean(row.owner_released),
        waits: digestWaits(db, row.order_id as string),
      })),
  );
}

/** The order's waits, with the order that the owner holds it until. */
function digestWaits(db: Db, orderId: string): { order: string; reason: string | null }[] {
  const waits: { order: string; reason: string | null }[] = waitsFor(db, orderId).map(({ order, reason }) => ({ order, reason }));
  const until = ownerHold(db, orderId)?.until;
  if (until && !waits.some(({ order }) => order === until)) {
    waits.push({ order: until, reason: "the owner holds it until that order merges" });
  }
  return waits;
}

/** Removes the lead's waits of a repository's unstarted work orders. Call inside a transaction. */
function dropLeadWaits(db: Db, repo: string) {
  // A wait whose dependency has merged holds nothing, and releasedOrders needs its row to recover a lost wake.
  db.prepare(
    `DELETE FROM order_dependencies WHERE reason IS NOT NULL
     AND order_id IN (SELECT order_id FROM orders WHERE repo = ? AND ${isUnfinished} AND NOT ${hasStarted})
     AND depends_on IN (SELECT order_id FROM orders WHERE state != 'merged')`,
  ).run(repo);
}

/**
 * Replaces the lead's waits of a repository's unstarted work orders. An empty `waitsFor` lets the order start now. An
 * order that the owner released is left alone, and so are the waits between slices. A wait of an order outside a
 * feature on one of its slices is a wait on the order that lands the feature. A refusal changes nothing.
 */
export function setLeadWaits(db: Db, repo: string, waits: { order: string; waitsFor: string[]; reason: string }[]) {
  transaction(db, () => {
    dropLeadWaits(db, repo);
    const find = db.prepare(
      `SELECT owner_released, ${hasStarted} AS started FROM orders WHERE order_id = ? AND repo = ? AND ${isUnfinished}`,
    );
    const insert = db.prepare(
      "INSERT INTO order_dependencies (order_id, depends_on, reason) VALUES (?, ?, ?) ON CONFLICT DO NOTHING",
    );
    // A slice merges into its feature's branch, so only the landing gives an outside order what it waits for.
    const landing = db.prepare(
      `SELECT landing_order_id AS id FROM feature_slices JOIN features ON request_id = feature_id
       WHERE order_id = ?1 AND landing_order_id != ?2
       AND NOT EXISTS (SELECT 1 FROM feature_slices own WHERE own.order_id = ?2 AND own.feature_id = features.request_id)`,
    );
    for (const wait of waits) {
      const order = find.get(wait.order, repo);
      if (!order) throw new Error(`${wait.order} is not an unfinished work order of ${repo}`);
      if (order.owner_released) continue;
      if (order.started && wait.waitsFor.length) throw new Error(`${wait.order} has started and cannot be made to wait`);
      for (const dependency of wait.waitsFor) {
        if (!find.get(dependency, repo)) {
          throw new Error(`${wait.order} cannot wait for ${dependency}, which is not an unfinished work order of ${repo}`);
        }
        insert.run(wait.order, (landing.get(dependency, wait.order)?.id as string | undefined) ?? dependency, wait.reason);
      }
    }
    assertNoCycle(db, repo);
  });
}

/** Throws if the unmerged waits of the repository, and those of its holds until a merge, make a cycle. */
export function assertNoCycle(db: Db, repo: string) {
  // UNION drops a pair it has already seen, so this ends on a cycle too.
  const cycle = db
    .prepare(
      `WITH RECURSIVE
         edges (waiter, dependency) AS (
           SELECT order_dependencies.order_id, depends_on FROM order_dependencies
           JOIN orders ON orders.order_id = depends_on WHERE repo = ?1 AND state != 'merged'
           UNION
           SELECT holds.order_id, until FROM holds
           JOIN orders ON orders.order_id = until WHERE repo = ?1 AND state != 'merged' AND released_at IS NULL
         ),
         reaches (waiter, dependency) AS (
           SELECT waiter, dependency FROM edges
           UNION
           SELECT reaches.waiter, edges.dependency FROM reaches JOIN edges ON edges.waiter = reaches.dependency
         )
       SELECT waiter FROM reaches WHERE waiter = dependency LIMIT 1`,
    )
    .get(repo);
  if (cycle) throw new Error(`the waits make a cycle through ${cycle.waiter}`);
}

/**
 * The open orders that waited for a merge or were held, that no longer are, and that have an event to handle. Without the
 * first part, a reconcile would also wake the orders that are already under way. A hold alone does not hand an order to
 * the foreman: its events count only with an input. Queued starts are woken from `queuedCandidates`.
 */
export function releasedOrders(db: Db): { orderId: string; slug: string }[] {
  const waited = `(orders.lead_wait_cancelled OR EXISTS (SELECT 1 FROM order_dependencies WHERE order_id = orders.order_id))`;
  const wasHeld = `EXISTS (SELECT 1 FROM holds WHERE order_id = orders.order_id)`;
  return db
    .prepare(
      `SELECT order_id AS orderId, slug FROM orders WHERE state = 'open'
       AND NOT ${isWaiting} AND NOT ${isHeld} AND lead_pid IS NULL
       AND EXISTS (SELECT 1 FROM events WHERE order_id = orders.order_id AND settled_at IS NULL)
       AND (${waited}
         OR ${wasHeld} AND EXISTS (SELECT 1 FROM events WHERE order_id = orders.order_id AND kind = 'input'))`,
    )
    .all()
    .map((row) => ({ orderId: row.orderId as string, slug: row.slug as string }));
}

/** The open orders handed to the foreman that have an event to handle and wait for nothing. */
export function unhandledOrders(db: Db): { orderId: string; slug: string }[] {
  return db
    .prepare(
      // An order held for the lead is woken when the lead's run ends.
      `SELECT order_id AS orderId, slug FROM orders WHERE state = 'open' AND lead_pid IS NULL AND NOT ${isWaiting}
       AND NOT ${isHeld}
       AND EXISTS (SELECT 1 FROM events WHERE order_id = orders.order_id AND kind = 'input')
       AND EXISTS (SELECT 1 FROM events WHERE order_id = orders.order_id AND settled_at IS NULL)`,
    )
    .all()
    .map((row) => ({ orderId: row.orderId as string, slug: row.slug as string }));
}

/** Whether the order waits for a run of the lead. */
export function heldForLead(db: Db, orderId: string): boolean {
  return Boolean(db.prepare("SELECT 1 FROM orders WHERE order_id = ? AND lead_pid IS NOT NULL").get(orderId));
}

/** Hands the orders that `from` holds to `to`. One that another run has taken or released meanwhile is left alone. */
export function passLeadRun(db: Db, repo: string, from: number, to: number) {
  db.prepare("UPDATE orders SET lead_pid = ? WHERE repo = ? AND lead_pid = ?").run(to, repo, from);
}

/** Whether the order in the row of `orders` has a wait that the lead gave and whose order has not merged. */
const isWaitingForLead = `EXISTS (SELECT 1 FROM order_dependencies JOIN orders dependency ON dependency.order_id = depends_on
  WHERE order_dependencies.order_id = orders.order_id AND order_dependencies.reason IS NOT NULL
  AND dependency.state != 'merged')`;

/**
 * Gives every held order of the repository to `pid`. Says whether there were any. With `again`, it also takes the
 * unstarted orders that the lead made wait: such an order cannot start now anyway, and the hold gets it woken if the
 * run frees it or is killed.
 */
export function claimLeadRun(db: Db, repo: string, pid: number, { again = false } = {}): boolean {
  const { changes } = db
    .prepare(
      `UPDATE orders SET lead_pid = ? WHERE repo = ?
       AND (lead_pid IS NOT NULL OR ? AND ${isUnfinished} AND NOT ${hasStarted} AND ${isWaitingForLead})`,
    )
    .run(pid, repo, Number(again));
  return Number(changes) > 0;
}

export function leadRuns(db: Db): { repo: string; pid: number }[] {
  return db
    .prepare("SELECT DISTINCT repo, lead_pid AS pid FROM orders WHERE lead_pid IS NOT NULL")
    .all()
    .map((row) => ({ repo: row.repo as string, pid: row.pid as number }));
}

/**
 * Releases the orders that `pid` holds, and returns those to wake for an event: none when it held none, so that of two
 * callers only one wakes them. Older orders are among them, because a run can drop an earlier wait and nothing else would wake that
 * order. With `failed`, the lead's earlier waits are dropped, so that the orders start as they would without a lead.
 */
export function endLeadRun(
  db: Db,
  repo: string,
  pid: number,
  { failed = false } = {},
): { orderId: string; slug: string }[] {
  return transaction(db, () => {
    // The roster counts how long the foreman has been deciding from updated_at, which must not include the hold.
    const { changes } = db
      .prepare("UPDATE orders SET lead_pid = NULL, updated_at = ? WHERE repo = ? AND lead_pid = ?")
      .run(now(), repo, pid);
    if (!changes) return [];
    if (failed) dropLeadWaits(db, repo);
    return db
      .prepare(
        `SELECT order_id AS orderId, slug FROM orders WHERE repo = ? AND state = 'open' AND lead_pid IS NULL
         AND NOT ${isWaiting} AND NOT ${isHeld}
         AND EXISTS (SELECT 1 FROM events WHERE order_id = orders.order_id AND settled_at IS NULL)`,
      )
      .all(repo)
      .map((row) => ({ orderId: row.orderId as string, slug: row.slug as string }));
  });
}
