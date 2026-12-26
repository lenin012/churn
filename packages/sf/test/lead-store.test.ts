// What a lead's order of the queue is stored in (ADR 0037).
import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import {
  blockOrder, claimAttempt, createOrder, migrations, openDb, queueDigest, setLeadWaits, setMerged, setNotStarted, waitsFor,
} from "../src/db.ts";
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

const make = (repo: string, slug: string, extra: Partial<Parameters<typeof createOrder>[1]> = {}) =>
  withDb((db) =>
    createOrder(db, { factory: "t", repo, slug, title: slug, goal: "g", direct: true, definitionHash: "h", ...extra }),
  ).orderId;

/** Gives the order an attempt, as `sf start` does, and returns its id. */
const attempt = (repo: string, slug: string) =>
  withDb((db) => {
    const claimed = claimAttempt(db, {
      factory: "t", repo, slug, title: slug, goal: "g", definitionHash: "h", role: "implementer", checks: [],
      minutes: 1, lastRunDir: 0, runDir: (id) => join(root, id),
    });
    assert.ok("attemptId" in claimed);
    return claimed.attemptId;
  });

const setWaits = (repo: string, waits: [order: string, waitsFor: string[], reason?: string][]) =>
  withDb((db) =>
    setLeadWaits(db, repo, waits.map(([order, waitsFor, reason = "why"]) => ({ order, waitsFor, reason }))),
  );

const rows = () =>
  withDb((db) =>
    db.prepare("SELECT order_id, depends_on, reason FROM order_dependencies ORDER BY order_id, depends_on").all(),
  );

const waitsOf = (orderId: string) => withDb((db) => waitsFor(db, orderId).map((wait) => [wait.order, wait.reason]));

test("the digest holds the unfinished orders of a repository, oldest first", () => {
  const goal = `  ${"x".repeat(400)}  `;
  const first = make("/digest", "d-first", { goal, kind: "fix", need: "Need it.", files: ["a.ts", "b.ts"] });
  const second = make("/digest", "d-second", { goal, dependsOn: [first] });
  const merged = make("/digest", "d-merged");
  make("/elsewhere", "d-other");
  const third = make("/digest", "d-third", { dependsOn: [merged] });
  attempt("/digest", "d-first");
  const notStarted = attempt("/digest", "d-second");
  withDb((db) => {
    setNotStarted(db, notStarted, "no agent");
    setMerged(db, merged, "c");
    blockOrder(db, third, "stuck");
  });

  assert.deepEqual(withDb((db) => queueDigest(db, "/digest")), [
    {
      id: first, title: "d-first", state: "open", kind: "fix", need: "Need it.", files: ["a.ts", "b.ts"],
      started: true, waits: [],
    },
    {
      id: second, title: "d-second", state: "open", kind: null, need: "x".repeat(300), files: [],
      started: false, waits: [{ order: first, reason: null }],
    },
    { id: third, title: "d-third", state: "blocked", kind: null, need: "g", files: [], started: false, waits: [] },
  ]);
});

test("the lead's waits replace its earlier ones, and leave the slice waits", () => {
  const a = make("/replace", "r-a");
  const b = make("/replace", "r-b");
  const slice = make("/replace", "r-slice", { dependsOn: [a] });
  const c = make("/replace", "r-c");

  setWaits("/replace", [[slice, [a, b], "one"], [c, [a], "one"]]);
  assert.deepEqual(waitsOf(slice), [[a, null], [b, "one"]]);
  assert.deepEqual(waitsOf(c), [[a, "one"]]);

  setWaits("/replace", [[slice, [c], "two"]]);
  assert.deepEqual(waitsOf(slice), [[a, null], [c, "two"]]);
  assert.deepEqual(waitsOf(c), []);
});

test("a lead wait whose dependency has merged is kept", () => {
  const a = make("/kept", "k-a");
  const b = make("/kept", "k-b");
  setWaits("/kept", [[b, [a]]]);
  withDb((db) => setMerged(db, a, "c"));
  setWaits("/kept", [[b, []]]);
  assert.ok(rows().some((row) => row.order_id === b && row.depends_on === a));
});

test("the entry of a released order is ignored", () => {
  const a = make("/released", "o-a");
  const b = make("/released", "o-b");
  withDb((db) => db.prepare("UPDATE orders SET owner_released = 1 WHERE order_id = ?").run(b));
  setWaits("/released", [[b, [a, "t/unknown"]]]);
  assert.deepEqual(waitsOf(b), []);
});

test("a refused set of waits changes nothing", () => {
  const a = make("/refused", "f-a");
  const b = make("/refused", "f-b");
  const slice = make("/refused", "f-slice", { dependsOn: [a] });
  const merged = make("/refused", "f-merged");
  const running = make("/refused", "f-running");
  const other = make("/elsewhere", "f-other");
  attempt("/refused", "f-running");
  withDb((db) => setMerged(db, merged, "c"));
  setWaits("/refused", [[b, [a]]]);
  const before = rows();

  const refusals: [Parameters<typeof setWaits>[1], RegExp][] = [
    [[[a, [b]], [b, [a]]], /cycle/],
    [[[a, [slice]]], /cycle/],
    [[[a, [a]]], /cycle/],
    [[["t/unknown", []]], /not an unfinished work order/],
    [[[a, ["t/unknown"]]], /not an unfinished work order/],
    [[[merged, []]], /not an unfinished work order/],
    [[[a, [merged]]], /not an unfinished work order/],
    [[[other, []]], /not an unfinished work order/],
    [[[a, [other]]], /not an unfinished work order/],
    [[[running, [a]]], /has started/],
  ];
  for (const [waits, message] of refusals) {
    assert.throws(() => setWaits("/refused", waits), message);
    assert.deepEqual(rows(), before);
  }
  setWaits("/refused", [[running, []], [b, [a]]]);
  assert.deepEqual(rows(), before);
});

test("sf roster shows the reason the lead gave", () => {
  const a = create("lead-a");
  const b = create("lead-b");
  setWaits(repo, [[b, [a], "Both change one file."]]);
  const result = sf(["roster", "--json"]);
  assert.equal(result.status, 0, result.stderr);
  const order = JSON.parse(result.stdout).repos[0].orders.find((o: { order: string }) => o.order === b);
  assert.deepEqual(order.waitsFor.map((wait: { reason: string }) => wait.reason), ["Both change one file."]);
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
