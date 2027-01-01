import assert from "node:assert/strict";
import { test } from "node:test";
import { lineRepos } from "../../src/dashboard-data.ts";
import { lineOf, type LineRepo } from "../../src/dashboard-line.ts";
import { createOrder, openDb, rosterRows } from "../../src/db.ts";
import { roster } from "../../src/roster.ts";

test("station progress excludes retired tasks while the roster retains their history", () => {
  const db = openDb(":memory:");
  try {
    const make = (slug: string) => createOrder(db, {
      factory: "t", repo: "/repo", slug, title: slug, goal: "g", direct: true, definitionHash: "h",
    }).orderId;
    const add = (order: string, n: number, state: string, retired: boolean, role = "implementer") => {
      const id = `${order}-${n}`;
      db.prepare(`INSERT INTO tasks (task_id, order_id, n, role, brief, state, checks, created_at, updated_at, retired_at)
        VALUES (?, ?, ?, ?, 'brief', ?, '[]', 'now', 'now', ?)`).run(id, order, n, role, state, retired ? "now" : null);
      db.prepare(`INSERT INTO attempts (attempt_id, order_id, task_id, starter_pid, run_dir, result, minutes, started_at)
        VALUES (?, ?, ?, 1, '/run', 'reported', 1, 'now')`).run(`${id}-attempt`, order, id);
    };
    const passed = make("passed");
    add(passed, 1, "waiting", true);
    add(passed, 2, "failed", true);
    add(passed, 3, "passed", false);
    const empty = make("empty");
    add(empty, 1, "failed", true);
    const waiting = make("waiting");
    add(waiting, 1, "waiting", false);
    const failed = make("failed");
    add(failed, 1, "failed", false);

    const rows = rosterRows(db, { retirement: true });
    const publicRoster = roster(rows);
    const repos = publicRoster.repos as LineRepo[];
    const publicTask = repos.flatMap((repo) => repo.orders).find((order) => order.order === passed)!.tasks[0]!;
    assert.deepEqual(Object.keys(publicTask).sort(), ["attempts", "n", "proofs", "role", "state", "title"]);
    assert.equal(publicTask.attempts.length, 1);
    const line = lineOf(lineRepos(repos, rows), [], []);
    const station = (id: string) => line.find((row) => row.id === id)!.stations.build;
    assert.deepEqual(station(passed), { state: "done", done: 1, of: 1 });
    assert.deepEqual(station(empty), { state: "pending" });
    assert.deepEqual(station(waiting), { state: "pending", done: 0, of: 1 });
    assert.deepEqual(station(failed), { state: "failed", done: 0, of: 1 });

    const duplicate = rows.find((row) => row.order_id === passed)!;
    const later = { ...duplicate, tasks: duplicate.tasks.map((task) => ({ ...task, retired_at: null })) };
    const moved = lineOf(lineRepos(repos, [...rows, later]), [], []);
    assert.deepEqual(moved.find((row) => row.id === passed)!.stations.build, { state: "done", done: 1, of: 1 });
  } finally {
    db.close();
  }
});
