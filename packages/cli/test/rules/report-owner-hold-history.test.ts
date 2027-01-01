import assert from "node:assert/strict";
import { test } from "node:test";
import { project } from "./project.ts";
import { cancelOrder, copyRecords, dropRecords, holdOrder, migrations, openAsIs, openDb, ownerHold, readSnapshot, releaseOrder, reportRecords, setMerged } from "../../src/db.ts";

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
  db.exec(migrations.at(-1)!);
  const migrated = reportRecords(db, repo);
  assert.ok(migrated.holdCoverage.find((row) => row.orderId === empty)!.since);
  assert.equal(migrated.holdIntervals[0]!.endedAt, null);
  assert.equal(migrated.holdIntervals[0]!.endKnown, 1);
});
