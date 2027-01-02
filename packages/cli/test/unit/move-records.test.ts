import assert from "node:assert/strict";
import { test } from "node:test";
import { copyRecords, openDb, recordsOf } from "../../src/db.ts";
import { addOrder, addRepoRows, addRequest, at, dump, insert } from "../move-records-fixtures.ts";

const newDb = () => openDb(":memory:");

const newPath = (path: string) => path.replace("/old/", "/new/");

test("recordsOf says which slugs another repository has too", () => {
  const db = newDb();
  addOrder(db, "/a", "own");
  addOrder(db, "/a", "both");
  insert(db, "orders", {
    order_id: "u/both", factory: "u", repo: "/b", slug: "both", title: "b", goal: "g", state: "merged", branch: "b",
    definition_hash: "h", created_at: at, updated_at: at,
  });
  addRequest(db, "/a", "q");
  assert.deepEqual(recordsOf(db, "/a"), {
    orders: [
      { orderId: "t/own", slug: "own", factory: "t", createdAt: at, sharedSlug: false },
      { orderId: "t/both", slug: "both", factory: "t", createdAt: at, sharedSlug: true },
    ],
    requests: ["q"],
  });
});

test("copying a repository's own rows adds them once to the rows that the destination has", () => {
  const [from, to] = [newDb(), newDb()];
  addRepoRows(from, "/a", "a");
  addRepoRows(to, "/a", "kept");
  insert(to, "grants", {
    grant_id: "kept-grant", repo: "/a", level: "outcome", side: "personal", account: "a", route: "r", criteria: "[]",
    scope: "{}", actions: "[]", choices: "[]", limits: "{}", state: "active", version: 1, expires_at: at, created_at: at,
    updated_at: at,
  });
  insert(to, "worker_harness", { repo: "/a", harness: "codex", changed_at: at });
  const [source, kept] = [dump(from), dump(to)];
  const expected = Object.fromEntries(Object.entries(kept).map(([table, rows]) => [table, [...rows, ...source[table]!]]));

  copyRecords(from, to, [], newPath, "/a");
  copyRecords(from, to, [], newPath, "/a");
  assert.deepEqual(dump(to), expected);
});
