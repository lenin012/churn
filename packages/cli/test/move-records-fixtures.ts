import { type Db, recordsOf, recordTables } from "../src/db.ts";

export const insert = (db: Db, table: string, row: Record<string, string | number>) => {
  const columns = Object.keys(row);
  db.prepare(`INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`)
    .run(...Object.values(row));
};

export const at = "2026-01-01";

export function addOrder(db: Db, repo: string, slug: string, state = "merged", createdAt = at) {
  const id = `t/${slug}`;
  insert(db, "orders", {
    order_id: id, factory: "t", repo, slug, title: slug, goal: "g", state, branch: `churn/${slug}`, definition_hash: "h",
    created_at: createdAt, updated_at: at,
  });
  return id;
}

export function addTask(db: Db, orderId: string, state = "passed", n = 1) {
  insert(db, "tasks", {
    task_id: `${orderId}#${n}`, order_id: orderId, n, role: "r", brief: "b", state, checks: "[]", created_at: at, updated_at: at,
  });
}

export function addRequest(db: Db, repo: string, id: string, state = "drafted", pid = process.pid, origin = "owner") {
  insert(db, "requests", { request_id: id, repo, text: "x", state, origin, runner_pid: pid, created_at: at, updated_at: at });
}

export function addMerge(db: Db, orderId: string, pid: number) {
  insert(db, "merges", { order_id: orderId, pid, asked_at: at, doing: "waiting", asked_by: "owner" });
}

/** A row in every table that the repository owns by itself: its driver sessions, its driver's note and an isolated run. */
export function addRepoRows(db: Db, repo: string, name: string, state = "released") {
  insert(db, "driver_sessions", {
    repo, session_id: `${name}-claude`, started_at: at, transcript_path: `/old/${name}/claude.jsonl`,
  });
  insert(db, "codex_driver_sessions", {
    repo, session_id: `${name}-codex`, started_at: at, transcript_path: `/old/${name}/codex.jsonl`,
  });
  insert(db, "isolated_runs", {
    run_id: `${name}-isolated`, factory: "t", repo, state, created_at: at, ...(state === "released" && { released_at: at }),
  });
  insert(db, "isolated_run_lifecycle", {
    run_id: `${name}-isolated`, owner_pid: 1, owner_started: at, checkout: `/old/${name}/checkout`, launch_state: "exited",
  });
  insert(db, "feedback_notes", {
    note_id: `${name}-driver-note`, repo, role: "driver", run_id: `${name}-claude`, recorded_at: at, note: "WISH: x",
  });
}

/** Every row of every table, without the outbox numbers. */
export const dump = (db: Db) =>
  Object.fromEntries(
    recordTables.map(([table]) => [
      table,
      db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all().map((row) => {
        const { seq, ...rest } = row;
        return rest;
      }),
    ]),
  );

export const idsOf = (db: Db, repo: string) => {
  const { orders, requests } = recordsOf(db, repo);
  return [...orders.map((order) => order.orderId), ...requests];
};
