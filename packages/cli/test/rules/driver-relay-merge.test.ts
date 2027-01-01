import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { addInput, addTask, blockOrder, createOrder, lineTickets, mergeRunner, migrations, openDb, operationById, orderRevision, restartMerge } from "../../src/db.ts";
import { driverAuthority, issueDriverGrant } from "../../src/driver-grant.ts";
import { dispatchDriverMerge, driverMergeAttributed } from "../../src/driver-merge.ts";

test("migration preserves old merge rows and their line places", () => {
  const root = mkdtempSync(join(tmpdir(), "driver-merge-migration-"));
  const path = join(root, "db");
  const old = new DatabaseSync(path);
  try {
    old.exec("CREATE TABLE schema_version (version INTEGER NOT NULL)");
    const mergeMigration = migrations.findIndex((migration) => migration.includes("CREATE TABLE merges_new"));
    assert.notEqual(mergeMigration, -1);
    for (const migration of migrations.slice(0, mergeMigration)) old.exec(migration);
    old.prepare("INSERT INTO schema_version VALUES (?)").run(mergeMigration);
    const id = createOrder(old, { factory: "test", repo: root, slug: "old", title: "old", goal: "goal", direct: true, definitionHash: "hash" }).orderId;
    const foreman = createOrder(old, { factory: "test", repo: root, slug: "foreman", title: "foreman", goal: "goal", direct: true, definitionHash: "hash" }).orderId;
    old.prepare("INSERT INTO merges VALUES (?, ?, ?, ?, ?, ?, ?)").run(id, 123, "then", "checking", "owner", "started", 1);
    old.prepare("INSERT INTO merges VALUES (?, ?, ?, ?, ?, ?, ?)").run(foreman, 124, "later", "waiting", "foreman", null, 0);
    old.prepare("INSERT INTO test_line (repo, order_id, pid, started) VALUES (?, ?, ?, ?)").run(root, id, 123, "started");
    old.close();
    const db = openDb(path);
    try {
      assert.deepEqual({ ...db.prepare("SELECT * FROM merges WHERE order_id = ?").get(id) }, {
        order_id: id, pid: 123, asked_at: "then", doing: "checking", asked_by: "owner", started: "started",
        restarted: 1, operation_id: null, grant_id: null,
      });
      assert.equal(lineTickets(db, root)[0]?.pid, 123);
      assert.deepEqual(mergeRunner(db, foreman, 124), { by: "foreman", operationId: null, grantId: null });
    } finally { db.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("driver dispatch commits its operation, merge and ticket once and recovers its identity", () => {
  const root = mkdtempSync(join(tmpdir(), "driver-merge-"));
  const db = openDb(join(root, "db"));
  try {
    const authority = driverAuthority({ repo: root, side: "work", account: "account", route: "route" });
    const grant = issueDriverGrant(db, authority, "2099-01-01T00:00:00Z");
    const id = createOrder(db, { factory: "test", repo: root, slug: "merge", title: "merge", goal: "goal", direct: true, definitionHash: "hash" }).orderId;
    addTask(db, id, { role: "implementer", brief: "b", checks: [] });
    db.prepare("UPDATE tasks SET state = 'passed' WHERE order_id = ?").run(id);
    const input = { id, key: "operation", revision: orderRevision(db, id)! };
    let starts = 0;
    const start = () => { starts++; return 99999991; };
    assert.throws(() => dispatchDriverMerge(db, authority, input, () => undefined), /did not start/);
    assert.equal(operationById(db, root, input.key), undefined);
    assert.equal(lineTickets(db, root).length, 0);
    db.exec("CREATE TRIGGER reject_driver_operation BEFORE INSERT ON operations BEGIN SELECT RAISE(ABORT, 'audit failed'); END");
    assert.throws(() => dispatchDriverMerge(db, authority, input, () => 99999990), /audit failed/);
    assert.equal(mergeRunner(db, id, 99999990), undefined);
    assert.equal(lineTickets(db, root).length, 0);
    db.exec("DROP TRIGGER reject_driver_operation");
    const result = dispatchDriverMerge(db, authority, input, start);
    assert.deepEqual(dispatchDriverMerge(db, authority, input, start), result);
    assert.equal(starts, 1);
    assert.deepEqual(mergeRunner(db, id, 99999991), { by: "driver", operationId: input.key, grantId: grant.grantId });
    assert.equal(driverMergeAttributed(db, root, id, 99999991), true);
    assert.equal(driverMergeAttributed(db, root, id, 99999992), false);
    db.prepare("UPDATE operations SET grant_id = 'wrong' WHERE operation_id = ?").run(input.key);
    assert.equal(driverMergeAttributed(db, root, id, 99999991), false);
    db.prepare("UPDATE operations SET grant_id = ? WHERE operation_id = ?").run(grant.grantId, input.key);
    db.prepare("UPDATE merges SET operation_id = 'missing' WHERE order_id = ?").run(id);
    assert.equal(driverMergeAttributed(db, root, id, 99999991), false);
    db.prepare("UPDATE merges SET operation_id = ? WHERE order_id = ?").run(input.key, id);
    blockOrder(db, id, "merge", { action: { kind: "merge", protectedPaths: [] } });
    assert.throws(() => addInput(db, id, "change it", "say"), /merge.*not ended/);
    assert.equal(lineTickets(db, root).length, 1);
    assert.throws(() => dispatchDriverMerge(db, authority, { ...input, revision: "other" }, start), /key/);
    let recovered = "";
    restartMerge(db, id, (by) => { recovered = by; return 99999992; });
    assert.equal(recovered, "driver");
    assert.deepEqual(mergeRunner(db, id, 99999992), { by: "driver", operationId: input.key, grantId: grant.grantId });
    assert.equal(lineTickets(db, root).length, 2);
  } finally { db.close(); rmSync(root, { recursive: true, force: true }); }
});
