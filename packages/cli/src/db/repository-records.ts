// The records of a repository's work orders and requests: which tables hold them, when they can move, and their copy.
import type { SQLOutputValue } from "node:sqlite";
import { type Db, transaction } from "./connection.ts";
import { runningFullRun } from "./full-runs.ts";
import { alive } from "./locks.ts";
import type { MergeFailure } from "./merges.ts";
import { lineTickets, occupies } from "./test-line.ts";

const isMoved = (column: string) =>`${column} IN (SELECT value FROM json_each(?1, '$.ids'))`;

const ofRepo = "repo = json_extract(?1, '$.repo')";

const ofMovedRepos = `repo IN (SELECT repo FROM orders WHERE ${isMoved("order_id")}
  UNION SELECT repo FROM requests WHERE ${isMoved("request_id")})`;

/**
 * Every table with the records of work orders, requests, and repositories, parents before children, and what picks the
 * rows of a JSON object `{ ids, repo }`: the ids of the orders and requests, and the repository, if its own rows go too.
 */
export const recordTables: [table: string, where: string][] = [
  ...["orders", "tasks", "attempts", "proofs", "events"].map((table): [string, string] => [table, isMoved("order_id")]),
  ["task_replacements", isMoved("order_id")],
  ["decisions", `event_id IN (SELECT event_id FROM events WHERE ${isMoved("order_id")})`],
  ...["queued_starts", "order_dependencies", "holds", "check_passes", "foreman_merges", "merges", "foreman_runs", "test_line",
    "home_patches", "adr_numbers"]
    .map((table): [string, string] => [table, isMoved("order_id")]),
  ["gate_runs", isMoved("order_id")],
  ["owner_gates", isMoved("order_id")],
  ["hold_coverage", isMoved("order_id")],
  ["hold_intervals", isMoved("order_id")],
  ["requests", isMoved("request_id")],
  ["pi_runs", `${isMoved("order_id")} OR ${isMoved("request_id")}`],
  ["request_entries", isMoved("request_id")],
  ["features", isMoved("request_id")],
  ["feature_slices", isMoved("order_id")],
  ["default_landings", isMoved("order_id")],
  ["restored_landings", isMoved("order_id")],
  ["restored_landing_metrics", isMoved("order_id")],
  ["one_order_features", isMoved("order_id")],
  ["request_orders", isMoved("order_id")],
  ["outbox", `${isMoved("json_extract(data, '$.id')")} OR ${isMoved("json_extract(data, '$.orderId')")}`],
  ["command_keys", `${isMoved("json_extract(result, '$.order')")} OR ${isMoved("json_extract(result, '$.request')")}`],
  // Last, so that they are deleted while the orders and requests that pick them are still there.
  ...["reservations", "grants", "delegated_work", "confirmations", "operations", "supervision", "supervised", "intents",
    "packets", "milestones", "full_check_projects", "full_check_landings", "full_check_runs", "full_check_periods",
    "pending_runtime_updates", "worker_harness"]
    .map((table): [string, string] => [table, ofMovedRepos]),
  ...["driver_sessions", "codex_driver_sessions", "isolated_runs", "feedback_notes"]
    .map((table): [string, string] => [table, ofRepo]),
  ["isolated_run_lifecycle", `run_id IN (SELECT run_id FROM isolated_runs WHERE ${ofRepo})`],
];

export type WorkerHarness = "claude-code" | "codex";

/** The owner's choice for a repository, if there was a switch. */
export function workerHarness(db: Db, repo: string): { harness: WorkerHarness; changedAt: string } | undefined {
  const row = db.prepare("SELECT harness, changed_at FROM worker_harness WHERE repo = ?").get(repo);
  return row && { harness: row.harness as WorkerHarness, changedAt: row.changed_at as string };
}

/** Whether this changed the choice. The same harness again keeps its time. */
export function setWorkerHarness(db: Db, repo: string, harness: WorkerHarness): boolean {
  const { changes } = db
    .prepare(
      `INSERT INTO worker_harness (repo, harness, changed_at) VALUES (?, ?, ?)
       ON CONFLICT (repo) DO UPDATE SET harness = excluded.harness, changed_at = excluded.changed_at
       WHERE harness != excluded.harness`,
    )
    .run(repo, harness, new Date().toISOString());
  return changes > 0;
}

/** The work orders and request ids of a repository. `sharedSlug` says that another repository's order has the slug too. */
export function recordsOf(db: Db, repo: string) {
  return transaction(db, () => ({
    orders: db
      .prepare(
        `SELECT order_id, slug, factory, created_at,
           EXISTS (SELECT 1 FROM orders other WHERE other.slug = orders.slug AND other.repo != orders.repo) AS shared_slug
         FROM orders WHERE repo = ? ORDER BY rowid`,
      )
      .all(repo)
      .map((row) => ({
        orderId: row.order_id as string,
        slug: row.slug as string,
        factory: row.factory as string,
        createdAt: row.created_at as string,
        sharedSlug: Boolean(row.shared_slug),
      })),
    requests: db
      .prepare("SELECT request_id FROM requests WHERE repo = ? ORDER BY rowid")
      .all(repo)
      .map((row) => row.request_id as string),
  }));
}

/** Why the records of a repository cannot move now, or nothing if they can. */
export function moveRefusal(db: Db, repo: string): string | undefined {
  return transaction(db, () => {
    // A blocked order moves, and can be answered in its new place.
    const open = db.prepare("SELECT order_id FROM orders WHERE repo = ? AND state = 'open'").get(repo);
    if (open) return `work order ${open.order_id} is open`;
    const running = runningRefusal(db, repo);
    if (running) return running;
    const isolated = db.prepare("SELECT run_id FROM isolated_runs WHERE repo = ? AND state != 'released'").get(repo);
    return isolated && `isolated run ${isolated.run_id} is not released`;
  });
}

/** What runs for the repository now, or nothing: a task, a merge, a ticket of the test line, a full run, or the curator. */
export function runningRefusal(db: Db, repo: string): string | undefined {
  return transaction(db, () => {
    // A blocked order can still have a live worker.
    const task = db
      .prepare("SELECT task_id FROM tasks JOIN orders USING (order_id) WHERE repo = ? AND tasks.state = 'running'")
      .get(repo);
    if (task) return `task ${task.task_id} is running`;
    // A dead merge too, because a reconcile starts it again.
    const merge = db.prepare("SELECT order_id FROM merges JOIN orders USING (order_id) WHERE repo = ?").get(repo);
    if (merge) return `work order ${merge.order_id} has a merge that has not ended`;
    const ticket = lineTickets(db, repo).find(occupies);
    if (ticket) return `work order ${ticket.orderId} is in the test line`;
    const run = runningFullRun(db, repo);
    if (run?.lives) return `a full run of ${run.commit ?? repo} is under way`;
    const request = db
      .prepare("SELECT request_id, runner_pid FROM requests WHERE repo = ? AND state = 'running'")
      .all(repo)
      .find((row) => alive(row.runner_pid as number));
    return request && `the curator is running on request ${request.request_id}`;
  });
}

/** `moveRefusal`, and also a blocked order: one from before a project home could not continue with one. */
export function quietRefusal(db: Db, repo: string): string | undefined {
  return transaction(db, () => {
    const blocked = db.prepare("SELECT order_id FROM orders WHERE repo = ? AND state = 'blocked'").get(repo);
    return moveRefusal(db, repo) ?? (blocked && `work order ${blocked.order_id} is blocked`);
  });
}

/** Deletes children first. Call inside a transaction. */
function deleteRecords(db: Db, ids: string) {
  for (const [table, where] of recordTables.toReversed()) db.prepare(`DELETE FROM ${table} WHERE ${where}`).run(ids);
}

/** A copy of a row whose file paths are those of its new place. */
function movedRow(table: string, row: Record<string, SQLOutputValue>, newPath: (path: string) => string) {
  const moved = { ...row };
  if (table === "attempts") moved.run_dir = newPath(row.run_dir as string);
  if (table === "proofs" || table === "check_passes") moved.log_path = newPath(row.log_path as string);
  if (table === "home_patches") {
    for (const column of ["patch_path", "proposed_path"]) {
      if (row[column] !== null) moved[column] = newPath(row[column] as string);
    }
  }
  // A wake reads these logs when it starts a worker.
  if (table === "events" && row.kind === "merge_failed") {
    const payload = JSON.parse(row.payload as string) as MergeFailure;
    if (payload.cause === "check") {
      for (const check of payload.checks) check.logPath = newPath(check.logPath);
      moved.payload = JSON.stringify(payload);
    }
  }
  // The new database gives its own numbers.
  if (table === "outbox" || table === "test_line") delete moved.seq;
  // So a cursor of the old numbers starts again.
  if (table === "supervision") moved.cursor = 0;
  return moved;
}

/**
 * Copies the records of these order and request ids, and with `repo` also its sessions and isolated runs, replacing what
 * `to` already has of them, such as after a killed run. Refuses when `to` has another work order under one of the ids.
 */
export function copyRecords(from: Db, to: Db, ids: string[], newPath: (path: string) => string, repo?: string) {
  const moved = JSON.stringify({ ids, repo });
  transaction(to, () => {
    const other = to.prepare("SELECT 1 FROM orders WHERE order_id = ? AND (repo != ? OR created_at != ?)");
    const orders = from.prepare(`SELECT order_id, repo, created_at FROM orders WHERE ${isMoved("order_id")}`).all(moved);
    for (const { order_id, repo, created_at } of orders) {
      if (other.get(order_id!, repo!, created_at!)) throw new Error(`another work order ${order_id} is there already`);
    }
    // Without `repo`: `to` may have sessions and runs of its own.
    deleteRecords(to, JSON.stringify({ ids }));
    for (const [table, where] of recordTables) {
      // Rows of `to` under the same keys stay until here, so the source replaces them. Another repository may already
      // use the keys of `command_keys` and `foreman_merges`.
      const insert = ["hold_coverage", "driver_sessions", "codex_driver_sessions", "isolated_runs",
        "isolated_run_lifecycle", "feedback_notes"].includes(table) ? "INSERT OR REPLACE"
        : table === "command_keys" || table === "foreman_merges" ? "INSERT OR IGNORE" : "INSERT";
      // In rowid order, by which events, attempts, and entries are read.
      for (const found of from.prepare(`SELECT * FROM ${table} WHERE ${where} ORDER BY rowid`).all(moved)) {
        const row = movedRow(table, found, newPath);
        const columns = Object.keys(row);
        to.prepare(`${insert} INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`)
          .run(...Object.values(row));
      }
    }
  });
}

export function dropRecords(db: Db, ids: string[], repo?: string) {
  transaction(db, () => deleteRecords(db, JSON.stringify({ ids, repo })));
}

/** The repositories with work that goes on: an open or blocked order, or a running request. */
export function openRepos(db: Db): string[] {
  const sql = "SELECT repo FROM orders WHERE state IN ('open', 'blocked') UNION SELECT repo FROM requests WHERE state = 'running'";
  return db.prepare(sql).all().map((row) => row.repo as string);
}

/** The repositories that have a work order or a request. */
export function recordRepos(db: Db): string[] {
  return db.prepare("SELECT repo FROM orders UNION SELECT repo FROM requests UNION SELECT repo FROM full_check_projects")
    .all()
    .map((row) => row.repo as string);
}
