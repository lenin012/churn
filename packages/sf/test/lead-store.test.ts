// What a lead's order of the queue is stored in (ADR 0037).
import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { createOrder, migrations, openDb, waitsFor } from "../src/db.ts";
import { makeRepo, repo, root, SF_STATE_DIR, sf } from "./env.ts";
import { foremanFactory } from "./foreman-factory.ts";

makeRepo(foremanFactory());

function withDb<T>(run: (db: ReturnType<typeof openDb>) => T): T {
  const db = openDb(join(SF_STATE_DIR!, "sf.sqlite"));
  try {
    return run(db);
  } finally {
    db.close();
  }
}

const create = (slug: string, dependsOn?: string[]) =>
  withDb((db) =>
    createOrder(db, { factory: "t", repo, slug, title: slug, goal: "g", direct: true, definitionHash: "h", dependsOn }),
  ).orderId;

test("sf roster shows the reason of a wait", () => {
  const first = create("first");
  create("waiter", [first]);
  const reasons = () => {
    const result = sf(["roster", "--json"]);
    assert.equal(result.status, 0, result.stderr);
    const waiter = JSON.parse(result.stdout).repos[0].orders.find((o: { slug: string }) => o.slug === "waiter");
    return waiter.waitsFor.map((wait: { reason: string | null }) => wait.reason);
  };

  assert.deepEqual(reasons(), [null]);
  withDb((db) => db.prepare("UPDATE order_dependencies SET reason = 'Both change the roster.'").run());
  assert.deepEqual(reasons(), ["Both change the roster."]);
});

test("an order made without kind, need and files stores NULLs", () => {
  const orderId = create("bare");
  const row = withDb((db) => db.prepare("SELECT kind, need, files, owner_released FROM orders WHERE order_id = ?").get(orderId));
  assert.deepEqual({ ...row }, { kind: null, need: null, files: null, owner_released: 0 });
});

test("a file at schema version 9 keeps its waits, with no reason", () => {
  const path = join(root, "nine.sqlite");
  const old = new DatabaseSync(path);
  for (const migration of migrations.slice(0, 9)) old.exec(migration);
  old.exec(`CREATE TABLE schema_version (version INTEGER NOT NULL); INSERT INTO schema_version VALUES (9);
    INSERT INTO orders (order_id, factory, repo, slug, title, goal, state, branch, definition_hash, created_at, updated_at)
      VALUES ('t/a', 't', '/repo', 'a', 'a', 'g', 'open', 'sf/a', 'h', 'at', 'at'),
        ('t/b', 't', '/repo', 'b', 'b', 'g', 'open', 'sf/b', 'h', 'at', 'at');
    INSERT INTO order_dependencies VALUES ('t/b', 't/a');`);
  old.close();

  const db = openDb(path);
  assert.deepEqual(waitsFor(db, "t/b"), [{ order: "t/a", slug: "a", title: "a", state: "open", reason: null }]);
  db.close();
});
