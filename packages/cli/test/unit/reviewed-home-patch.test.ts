// How a patch of a project home that a review reads is stored, from its proposal to the owner's offer.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, test } from "node:test";
import {
  approveHomePatch, claimAttempt, completeHomePatch, copyRecords, createOrder, createRequest, type Db, handIn,
  homePatchOf, isLastTask, latestReview, migrations, openDb, orderById, proposeHomePatch, readyHomePatches,
} from "../../src/db.ts";

const root = mkdtempSync(join(tmpdir(), "churn-home-patch-"));
after(() => rmSync(root, { recursive: true, force: true }));

const order = (db: Db, slug: string, options: { reviewedPatch?: boolean } = { reviewedPatch: true }) =>
  createOrder(db, {
    factory: "t", repo: "/repo", slug, title: slug, goal: "g", direct: true, definitionHash: "h", homeCommit: "base",
    homePatch: true, ...options,
  }).orderId;

function claim(db: Db, slug: string, role: string) {
  const claimed = claimAttempt(db, {
    factory: "t", repo: "/repo", slug, title: slug, goal: "g", definitionHash: "h", role, checks: [], minutes: 1,
    lastRunDir: 0, runDir: (id) => join(root, id),
  });
  assert.ok("attemptId" in claimed);
  return claimed.attemptId;
}

const propose = (db: Db, slug: string, path: string, tree: string) =>
  proposeHomePatch(db, claim(db, slug, "implementer"), path, tree);
const states = (db: Db, orderId: string) =>
  db.prepare("SELECT role, state FROM tasks WHERE order_id = ? ORDER BY n").all(orderId).map((t) => [t.role, t.state]);

test("an older database migrates, and its patches are not reviewed ones", () => {
  const path = join(root, "old.sqlite");
  const version = migrations.findIndex((migration) => migration.includes("ADD COLUMN reviewed INTEGER"));
  const old = new DatabaseSync(path);
  old.exec("CREATE TABLE schema_version (version INTEGER NOT NULL)");
  for (const migration of migrations.slice(0, version)) old.exec(migration);
  old.prepare("INSERT INTO schema_version VALUES (?)").run(version);
  old.exec(`INSERT INTO orders (order_id, factory, repo, slug, title, goal, state, branch, definition_hash, created_at, updated_at)
      VALUES ('t/o', 't', '/repo', 'o', 'o', 'g', 'open', 'churn/o', 'h', 'at', 'at');
    INSERT INTO home_patches (order_id, base_commit) VALUES ('t/o', 'base');`);
  old.close();

  const db = openDb(path);
  assert.deepEqual(homePatchOf(db, "t/o"), { base: "base", patch: null, reviewed: false, proposed: null, tree: null });
  db.close();
});

test("a hand-in stores that the patch is to be reviewed", () => {
  const db = openDb(join(root, "hand-in.sqlite"));
  const requestId = createRequest(db, { repo: "/repo", text: "x" });
  db.prepare("UPDATE requests SET state = 'drafted' WHERE request_id = ?").run(requestId);
  const draft = { id: "s1", title: "s", slug: "s", goal: "g", after: [], kind: "feat", need: "n", files: [] };
  const factory = { id: "t", hash: "h", homeCommit: "base", homePatch: true, reviewedPatch: true };
  const [made] = handIn(db, requestId, factory, () => [draft]);
  assert.equal(homePatchOf(db, made!.orderId)!.reviewed, true);
  db.close();
});

test("a proposal is not offered, and only an approval of exactly it offers it", () => {
  const db = openDb(join(root, "approve.sqlite"));
  const orderId = order(db, "o");
  propose(db, "o", "/first.patch", "tree1");

  assert.deepEqual(homePatchOf(db, orderId),
    { base: "base", patch: null, reviewed: true, proposed: "/first.patch", tree: "tree1" });
  assert.deepEqual(readyHomePatches(db), []);
  assert.equal(orderById(db, orderId).state, "open");
  assert.deepEqual(states(db, orderId), [["implementer", "passed"]]);

  const review = claim(db, "o", "reviewer");
  const snapshot = () => ["orders", "tasks", "attempts", "events", "home_patches"]
    .map((table) => db.prepare(`SELECT * FROM ${table}`).all());
  const before = snapshot();
  for (const change of ["home:other:tree1", "home:base:other"]) {
    assert.throws(() => approveHomePatch(db, review, change), /is not the proposed patch of t\/o/);
  }
  assert.deepEqual(snapshot(), before);

  // A second proposal replaces the first, whose change no longer approves.
  propose(db, "o", "/second.patch", "tree2");
  assert.throws(() => approveHomePatch(db, review, "home:base:tree1"), /is not the proposed patch/);
  approveHomePatch(db, review, "home:base:tree2");

  const { state, reason } = orderById(db, orderId);
  assert.deepEqual([state, reason], ["merged", null]);
  assert.equal(db.prepare("SELECT merged_commit FROM orders WHERE order_id = ?").get(orderId)!.merged_commit, null);
  assert.equal(latestReview(db, orderId)!.change, "home:base:tree2");
  assert.deepEqual(states(db, orderId).map(([, state]) => state), ["passed", "passed", "passed"]);
  assert.deepEqual(
    readyHomePatches(db).map(({ patch, reviewed, tree }) => ({ patch, reviewed, tree })),
    [{ patch: "/second.patch", reviewed: true, tree: "tree2" }],
  );
  db.close();
});

test("a review task does not keep the implementer from being the last one, and other tasks do", () => {
  const db = openDb(join(root, "last.sqlite"));
  order(db, "o");
  order(db, "plain", {});
  for (const slug of ["o", "plain"]) claim(db, slug, "reviewer");
  const reviewed = claim(db, "o", "implementer");
  assert.equal(isLastTask(db, reviewed, "reviewer"), true);
  assert.equal(isLastTask(db, reviewed), false);
  assert.equal(isLastTask(db, claim(db, "plain", "implementer"), "reviewer"), false);
  claim(db, "o", "planner");
  assert.equal(isLastTask(db, reviewed, "reviewer"), false);
  db.close();
});

test("an approval leaves the order open for a task added meanwhile, and a dropped attempt changes nothing", () => {
  const db = openDb(join(root, "open.sqlite"));
  const orderId = order(db, "o");
  propose(db, "o", "/p.patch", "tree");
  const dropped = claim(db, "o", "reviewer");
  db.prepare("UPDATE attempts SET result = 'lost' WHERE attempt_id = ?").run(dropped);
  const before = db.prepare("SELECT * FROM home_patches").all();
  proposeHomePatch(db, dropped, "/other.patch", "other");
  approveHomePatch(db, dropped, "home:base:tree");
  assert.deepEqual(db.prepare("SELECT * FROM home_patches").all(), before);
  assert.equal(latestReview(db, orderId), undefined);

  claim(db, "o", "implementer");
  approveHomePatch(db, claim(db, "o", "second-reviewer"), "home:base:tree");
  assert.equal(orderById(db, orderId).state, "open");
  assert.equal(homePatchOf(db, orderId)!.patch, null);
  db.close();
});

test("a copy of the records moves both paths", () => {
  const from = openDb(join(root, "from.sqlite"));
  const to = openDb(join(root, "to.sqlite"));
  const approved = order(from, "approved");
  propose(from, "approved", "/old/a.patch", "tree");
  approveHomePatch(from, claim(from, "approved", "reviewer"), "home:base:tree");
  const waiting = order(from, "waiting");
  propose(from, "waiting", "/old/w.patch", "tree");

  copyRecords(from, to, [approved, waiting], (path) => path.replace("/old/", "/new/"));
  assert.deepEqual([approved, waiting].map((id) => [homePatchOf(to, id)!.patch, homePatchOf(to, id)!.proposed]), [
    ["/new/a.patch", "/new/a.patch"],
    [null, "/new/w.patch"],
  ]);
  from.close();
  to.close();
});

test("a patch that nothing reviews completes as before", () => {
  const db = openDb(join(root, "plain.sqlite"));
  const orderId = order(db, "o", {});
  completeHomePatch(db, claim(db, "o", "implementer"), "/p.patch");
  assert.equal(orderById(db, orderId).state, "merged");
  assert.deepEqual(readyHomePatches(db).map(({ patch, reviewed, tree }) => [patch, reviewed, tree]), [
    ["/p.patch", false, null],
  ]);
  assert.throws(() => createOrder(db, {
    factory: "t", repo: "/repo", slug: "x", title: "x", goal: "g", direct: true, definitionHash: "h", reviewedPatch: true,
  }), /only a patch of a project home/);
  db.close();
});
