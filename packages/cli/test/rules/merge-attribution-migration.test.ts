import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { addInput, blockOrder, cancelTargets, createOrder, deadMerges, lineTickets, mergeRunner, mergeUnderWay, migrations, openDb, restartMerge, retireTask, runningRefusal } from "../../src/db.ts";

test("migration preserves old merge rows and their line places, without recovering legacy drivers", () => {
  const root = mkdtempSync(join(tmpdir(), "driver-merge-migration-"));
  const path = join(root, "db");
  const old = new DatabaseSync(path);
  try {
    const version = 73;
    old.exec("CREATE TABLE schema_version (version INTEGER NOT NULL)");
    for (const migration of migrations.slice(0, version)) old.exec(migration);
    old.prepare("INSERT INTO schema_version VALUES (?)").run(version);
    const owner = createOrder(old, { factory: "test", repo: root, slug: "old", title: "old", goal: "goal", direct: true, definitionHash: "hash" }).orderId;
    const foreman = createOrder(old, { factory: "test", repo: root, slug: "foreman", title: "foreman", goal: "goal", direct: true, definitionHash: "hash" }).orderId;
    old.prepare("INSERT INTO merges VALUES (?, ?, ?, ?, ?, ?, ?)").run(owner, 123, "then", "checking", "owner", "started", 1);
    old.prepare("INSERT INTO merges VALUES (?, ?, ?, ?, ?, ?, ?)").run(foreman, 124, "later", "waiting", "foreman", null, 0);
    old.prepare("INSERT INTO test_line (repo, order_id, pid, started) VALUES (?, ?, ?, ?)").run(root, owner, 123, "started");
    old.prepare("INSERT INTO test_line (repo, order_id, pid, started) VALUES (?, ?, ?, ?)").run(root, foreman, 124, null);
    old.close();
    const db = openDb(path);
    try {
      const row = (id: string) => ({ ...db.prepare("SELECT * FROM merges WHERE order_id = ?").get(id) });
      assert.deepEqual(row(owner), {
        order_id: owner, pid: 123, asked_at: "then", doing: "checking", asked_by: "owner", started: "started",
        restarted: 1, operation_id: null, grant_id: null,
      });
      assert.deepEqual(row(foreman), {
        order_id: foreman, pid: 124, asked_at: "later", doing: "waiting", asked_by: "foreman", started: null,
        restarted: 0, operation_id: null, grant_id: null,
      });
      assert.deepEqual(lineTickets(db, root).map(({ orderId, pid }) => [orderId, pid]), [[owner, 123], [foreman, 124]]);
      assert.deepEqual(mergeRunner(db, owner, 123), { by: "owner" });
      assert.deepEqual(mergeRunner(db, foreman, 124), { by: "foreman" });
      db.prepare("DELETE FROM merges WHERE order_id IN (?, ?)").run(owner, foreman);
      const driver = createOrder(db, { factory: "test", repo: root, slug: "driver", title: "driver", goal: "goal", direct: true, definitionHash: "hash" }).orderId;
      db.prepare("INSERT INTO merges (order_id, pid, asked_at, doing, asked_by, operation_id, grant_id) VALUES (?, ?, 'at', 'waiting', 'driver', 'op', 'grant')")
        .run(driver, 99999991);
      assert.equal(mergeRunner(db, driver, 99999991), undefined);
      assert.equal(mergeUnderWay(db, driver), undefined);
      assert.equal(deadMerges(db).some((merge) => merge.orderId === driver), true);
      let starts = 0;
      assert.throws(() => cancelTargets(db, driver), /merge/);
      const retire = () => retireTask(db, driver, 1, { by: "owner", reason: "done", reviewRoles: [] });
      assert.throws(retire, /merge/);
      assert.match(runningRefusal(db, root)!, /merge that has not ended/);
      assert.equal(restartMerge(db, driver, () => { starts++; return 99999992; }), false);
      assert.equal(db.prepare("SELECT 1 FROM merges WHERE order_id = ?").get(driver), undefined);
      assert.equal(starts, 0);
      assert.doesNotThrow(() => cancelTargets(db, driver));
      assert.throws(retire, /no task/);
      assert.equal(runningRefusal(db, root), undefined);
      blockOrder(db, driver, "merge", { action: { kind: "merge", protectedPaths: [] } });
      assert.ok(addInput(db, driver, "change it"));
    } finally { db.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
