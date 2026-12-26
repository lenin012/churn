// node synth.mjs <database> <MiB>: a factory database of about that size, with nothing left to run or wake.
import { statSync } from "node:fs";
import { openDb } from "../../packages/sf/src/db.ts";

const [path, mib] = process.argv.slice(2);
const db = openDb(path);
const insert = (table, row) =>
  db.prepare(`INSERT INTO ${table} (${Object.keys(row)}) VALUES (${Object.keys(row).map(() => "?")})`).run(...Object.values(row));
const text = (length) => "synthetic text for timing. ".repeat(Math.ceil(length / 27)).slice(0, length);
const at = "2026-01-01T00:00:00.000Z";
const commit = "a".repeat(40);
const size = () =>
  Number(db.prepare("PRAGMA page_count").get().page_count) * Number(db.prepare("PRAGMA page_size").get().page_size);

db.exec("BEGIN");
for (let o = 0; size() < Number(mib) * 2 ** 20; o++) {
  const order_id = `order-${o}`;
  insert("orders", {
    order_id, factory: "synthetic", repo: `/synthetic/repo-${o % 3}`, slug: order_id, title: text(60), goal: text(3000),
    state: o % 5 ? "merged" : "cancelled", branch: `sf/${order_id}`, definition_hash: commit, created_at: at, updated_at: at,
    merged_commit: commit,
  });
  for (let n = 1; n <= 3; n++) {
    const task_id = `${order_id}-task-${n}`;
    const attempt_id = `${order_id}/builder/${n}`;
    insert("tasks", {
      task_id, order_id, n, role: "builder", brief: text(2000), state: "passed", checks: '["typecheck","test"]',
      created_at: at, updated_at: at,
    });
    insert("attempts", {
      attempt_id, order_id, task_id, starter_pid: 1, terminal: "synthetic", run_dir: "/synthetic/run", head_commit: commit,
      result: "reported", outcome: "done", summary: text(1200), changed_lines: 10, minutes: 5, started_at: at, ended_at: at,
    });
    for (const name of ["typecheck", "test"]) {
      insert("proofs", {
        order_id, name, commit_sha: `${n}${commit.slice(1)}`, task_id, attempt_id, command: "true", exit_code: 0,
        passed: 1, timed_out: 0, log_path: "/synthetic/log", output_sha256: commit, ran_at: at,
      });
    }
    const event_id = `ended:${attempt_id}`;
    insert("events", { event_id, order_id, kind: "attempt_ended", payload: "{}", created_at: at, settled_at: at });
    insert("decisions", { event_id, tool: "start", args: text(1500), result: text(500), is_error: 0, at });
  }
  insert("requests", {
    request_id: `request-${o}`, repo: `/synthetic/repo-${o % 3}`, text: text(500), state: "handed_in", runner_pid: 1,
    created_at: at, updated_at: at,
  });
  insert("request_entries", { request_id: `request-${o}`, kind: "order", body: JSON.stringify({ order: text(2000) }), at });
}
db.exec("COMMIT");

const counts = ["orders", "tasks", "attempts", "proofs", "events", "decisions", "requests", "request_entries"]
  .map((table) => `${table} ${db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n}`);
db.close();
console.log(`synthetic database, ${statSync(path).size} B: ${counts.join(", ")}`);
