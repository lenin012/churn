import assert from "node:assert/strict";
import { test } from "node:test";
import { project } from "./project.ts";
import { cancelOrder, copyRecords, dropRecords, holdOrder, migrations, openAsIs, openDb, ownerHold, readSnapshot, releaseOrder, reportRecords, setMerged } from "../../src/db.ts";
import { reportOf, reportText } from "../../src/report.ts";

test("hold history keeps expiry through replacement and release, and moves with coverage", (t) => {
  const { db, order, repo } = project(t);
  const held = order("held").orderId;
  const target = order("target").orderId;
  holdOrder(db, held, "owner", target);
  setMerged(db, target, null);
  const expired = db.prepare("SELECT updated_at FROM orders WHERE order_id = ?").get(target)!.updated_at;
  holdOrder(db, held, "owner");
  releaseOrder(db, held);
  const records = reportRecords(db, repo);
  assert.equal(records.holdIntervals[0]!.endedAt, expired);
  assert.equal(records.holdIntervals[0]!.endKnown, 1);
  assert.ok(records.holdIntervals[1]!.endedAt);
  assert.ok(records.holdCoverage.find((row) => row.orderId === held)?.since);
  const to = openDb(":memory:");
  t.after(() => to.close());
  copyRecords(db, to, [held, target], (path) => path);
  assert.deepEqual(reportRecords(to, repo).holdIntervals, records.holdIntervals);
  assert.deepEqual(reportRecords(to, repo).holdCoverage, records.holdCoverage);
  dropRecords(db, [held, target]);
  assert.deepEqual(reportRecords(db, repo).holdCoverage, []);
});

test("cancelling a target keeps the hold, while cancelling the held order closes it", (t) => {
  const { db, order, repo } = project(t);
  const held = order("held").orderId;
  const target = order("target").orderId;
  holdOrder(db, held, "owner", target);
  cancelOrder(db, target);
  assert.ok(ownerHold(db, held));
  assert.equal(reportRecords(db, repo).holdIntervals[0]!.endedAt, null);
  cancelOrder(db, held);
  assert.ok(reportRecords(db, repo).holdIntervals[0]!.endedAt);
});

test("migration bounds legacy coverage and projects surviving holds", (t) => {
  const { db, order, repo, paths } = project(t);
  const held = order("held").orderId;
  const empty = order("empty").orderId;
  holdOrder(db, held, "owner");
  db.exec("DROP TRIGGER hold_coverage_on_order; DROP TABLE hold_intervals; DROP TABLE hold_coverage");
  const readonly = openAsIs(paths.db);
  const legacy = readSnapshot(readonly, () => reportRecords(readonly, repo));
  readonly.close();
  assert.equal(legacy.holdCoverage.find((row) => row.orderId === empty)!.since, null);
  assert.equal(legacy.holdIntervals[0]!.endKnown, 1);
  db.exec(migrations.find((migration) => migration.includes("CREATE TABLE hold_coverage"))!);
  const migrated = reportRecords(db, repo);
  assert.ok(migrated.holdCoverage.find((row) => row.orderId === empty)!.since);
  assert.equal(migrated.holdIntervals[0]!.endedAt, null);
  assert.equal(migrated.holdIntervals[0]!.endKnown, 1);
});

test("report reads a prior schema without upgrading it and discloses incomplete history", (t) => {
  const { db, order, repo } = project(t);
  const id = order("legacy").orderId;
  db.prepare("UPDATE orders SET created_at = '2026-01-01T00:00:00Z' WHERE order_id = ?").run(id);
  for (const n of [1, 2]) {
    const task = `${id}#${n}`;
    db.prepare("INSERT INTO tasks (task_id, order_id, n, role, brief, state, checks, created_at, updated_at) VALUES (?, ?, ?, 'build', '', 'waiting', '[]', '2026-01-01', '2026-01-01')").run(task, id, n);
    db.prepare("INSERT INTO attempts (attempt_id, order_id, task_id, starter_pid, run_dir, result, minutes, started_at, ended_at) VALUES (?, ?, ?, 1, '/unused', 'no_report', 1, ?, ?)")
      .run(`legacy-${n}`, id, task, `2026-01-01T0${n === 1 ? 0 : 8}:00:00Z`, `2026-01-01T0${n === 1 ? 1 : 9}:00:00Z`);
    db.prepare("INSERT INTO outbox (name, data, at) VALUES ('attempt.started', ?, '2026-01-01')")
      .run(JSON.stringify({ id: `legacy-${n}`, orderId: id }));
  }
  db.exec("DROP TRIGGER hold_coverage_on_order; DROP TABLE hold_intervals; DROP TABLE hold_coverage");
  db.prepare("UPDATE schema_version SET version = ?").run(migrations.length - 1);
  const report = reportOf(repo, Date.parse("2026-01-01T00:00:00Z"), Date.parse("2026-01-01T10:00:00Z"));
  assert.match(reportText(report), /historical hold coverage is incomplete/);
  assert.equal(db.prepare("SELECT version FROM schema_version").get()!.version, migrations.length - 1);
  assert.equal(db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'hold_intervals'").get(), undefined);
});
