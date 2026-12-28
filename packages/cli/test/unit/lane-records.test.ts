// Where the lane of a work order and of a request is stored and shown (ADR 0081).
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, test } from "node:test";
import { requestList } from "../../src/curate.ts";
import {
  addInput, blockOrder, claimAttempt, createOrder, createRequest, type Db, handIn, migrations, openDb, orderById, orderPin,
  outboxAfter, requestRows, rosterRows, setMerged,
} from "../../src/db.ts";
import { roster } from "../../src/roster.ts";

const root = mkdtempSync(join(tmpdir(), "churn-lanes-"));
after(() => rmSync(root, { recursive: true, force: true }));

const order = (db: Db, slug: string, lane?: string) =>
  createOrder(db, { factory: "t", repo: "/repo", slug, title: slug, goal: "g", direct: true, definitionHash: "h", lane });
const claim = (db: Db, slug: string, lane?: string) =>
  claimAttempt(db, {
    factory: "t", repo: "/repo", slug, title: slug, goal: "g", definitionHash: "h", role: "implementer", checks: [],
    lane, minutes: 1, lastRunDir: 0, runDir: (id) => join(root, id),
  });
const events = (db: Db) => outboxAfter(db, 0).events;
const shownOrders = (db: Db) =>
  (roster(rosterRows(db)).repos[0]!.orders as { order: string; lane: string | null }[]).map((o) => [o.order, o.lane]);

test("a database from before lanes gets none, and keeps its outbox rows", () => {
  const path = join(root, "before.sqlite");
  const version = migrations.findIndex((migration) => migration.includes("ADD COLUMN lane"));
  const old = new DatabaseSync(path);
  old.exec("CREATE TABLE schema_version (version INTEGER NOT NULL)");
  for (const migration of migrations.slice(0, version)) old.exec(migration);
  old.prepare("INSERT INTO schema_version VALUES (?)").run(version);
  old.exec(`INSERT INTO orders (order_id, factory, repo, slug, title, goal, state, branch, definition_hash, created_at, updated_at)
      VALUES ('t/o', 't', '/repo', 'o', 'o', 'g', 'open', 'churn/o', 'h', 'at', 'at');
    INSERT INTO outbox (name, data, at) VALUES
      ('order.blocked', '{"repo":"/repo","id":"t/o","state":"blocked"}', 'at'),
      ('order.reopened', '{"repo":"/repo","id":"t/o","state":"open"}', 'at');`);
  const outbox = (db: DatabaseSync) => db.prepare("SELECT * FROM outbox ORDER BY seq").all().map((row) => ({ ...row }));
  const before = outbox(old);
  old.close();

  const db = openDb(path);
  assert.equal(orderById(db, "t/o").lane, null);
  assert.deepEqual(outbox(db), before);
  assert.deepEqual(outboxAfter(db, 1).events.map((e) => e.name), ["order.reopened"]);
  blockOrder(db, "t/o", "stuck");
  assert.deepEqual(outboxAfter(db, 2).events.map((e) => e.data), [{ repo: "/repo", id: "t/o", state: "blocked" }]);
  db.close();
});

test("an order keeps the lane it was made with, and another one is refused", () => {
  const db = openDb(join(root, "claim.sqlite"));
  const { orderId } = order(db, "made", "docs");
  assert.equal(orderById(db, orderId).lane, "docs");
  assert.deepEqual(orderPin(db, "/repo", "made"), { homeCommit: null, lane: "docs" });
  assert.equal(orderPin(db, "/repo", "none"), undefined);

  claim(db, "claimed", "docs");
  order(db, "implicit");
  const snapshot = () =>
    ["orders", "tasks", "attempts", "outbox"].map((table) => db.prepare(`SELECT * FROM ${table}`).all());
  const before = snapshot();
  assert.throws(() => claim(db, "claimed", "hotfix"), /is in lane "docs", not in lane "hotfix"/);
  assert.throws(() => claim(db, "implicit", "docs"), /is in no lane/);
  assert.deepEqual(snapshot(), before);
  assert.equal(orderById(db, "t/claimed").lane, "docs");
  db.close();
});

test("a feature with a spike gives its lane to every slice and to the landing order", () => {
  const db = openDb(join(root, "feature.sqlite"));
  const requestId = createRequest(db, { repo: "/repo", text: "x" });
  db.prepare("UPDATE requests SET state = 'drafted' WHERE request_id = ?").run(requestId);
  assert.equal(requestRows(db)[0]!.lane, null);
  const slice = (id: string, kind: string) =>
    ({ id, title: id, slug: id, goal: "g", after: [], kind, need: "n", files: [] });
  const brief = { need: "n", decisions: { follows: [], needs_adr: null }, assumptions: [], slices: [], settled: [] };
  const landing = { title: "Land", slug: "land", goal: "g", brief: "b", role: "implementer", checks: [], files: [] };
  const made = handIn(
    db, requestId, { id: "t", hash: "h", lane: "docs" }, () => [slice("s1", "spike"), slice("s2", "feat")],
    () => ({ title: "f", target: "churn/f", brief, landing }),
  );

  assert.deepEqual(made.map(({ orderId }) => orderById(db, orderId).lane), ["docs", "docs", "docs"]);
  assert.equal(requestRows(db)[0]!.lane, "docs");
  assert.equal(requestList(requestRows(db))[0]!.lane, "docs");
  db.close();
});

test("after a reopen, the roster and the events agree on the lane", () => {
  const path = join(root, "reopen.sqlite");
  const first = openDb(path);
  const { orderId } = order(first, "laned", "docs");
  const implicit = order(first, "plain").orderId;
  for (const [id, slug] of [[orderId, "laned"], [implicit, "plain"]] as const) {
    blockOrder(first, id, "stuck");
    addInput(first, id, "more");
    claim(first, slug);
    setMerged(first, id, "commit");
  }
  first.close();

  const db = openDb(path);
  assert.deepEqual(shownOrders(db).sort(), [[orderId, "docs"], [implicit, null]]);
  const of = (id: string) => events(db).filter((e) => e.data.id === id || e.data.orderId === id);
  const names = ["order.blocked", "order.reopened", "attempt.started", "order.merged"];
  assert.deepEqual(of(orderId).map((e) => [e.name, e.data.lane]), names.map((name) => [name, "docs"]));
  assert.deepEqual(of(implicit).map((e) => [e.name, "lane" in e.data]), names.map((name) => [name, false]));
  db.close();
});
