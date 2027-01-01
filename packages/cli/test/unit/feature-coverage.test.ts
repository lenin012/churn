import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, test } from "node:test";
import {
  blockRejected, claimAttempt, createOrder, createRequest, defaultLanding, finishAttempt, latestReview, mergeRefusal, migrations,
  openDb, orderById, recordResult, setDefaultLanding, setOneOrderFeature,
} from "../../src/db.ts";

const root = mkdtempSync(join(tmpdir(), "churn-feature-coverage-"));
after(() => rmSync(root, { recursive: true, force: true }));

test("an owner cannot merge a one-order feature after a too-large review", () => {
  const db = openDb(join(root, "review.sqlite"));
  try {
    const { orderId } = createOrder(db, {
      factory: "t", repo: "/repo", slug: "feature", title: "Feature", goal: "g", direct: true, definitionHash: "h",
    });
    const requestId = createRequest(db, { repo: "/repo", text: "A feature." });
    setOneOrderFeature(db, orderId, requestId, { reviewer: "reviewer", verifier: "tester-fixer" });
    for (const [role, outcome] of [["implementer", "done"], ["reviewer", "too_large"]] as const) {
      const claim = claimAttempt(db, {
        factory: "t", repo: "/repo", slug: "feature", title: "Feature", goal: "g", definitionHash: "h",
        role, checks: [], minutes: 1, lastRunDir: 0, runDir: (id) => join(root, id),
      });
      assert.ok("attemptId" in claim);
      recordResult(db, claim.attemptId, { result: "reported", outcome, changedLines: 1, endedAt: "at" });
      finishAttempt(db, claim.attemptId, true, undefined, role === "reviewer" ? "c" : undefined);
    }
    assert.equal(latestReview(db, orderId)!.outcome, "too_large");
    assert.match(blockRejected(db, orderId, `ended:${latestReview(db, orderId)!.attemptId}`)!, /^the review says that its findings do not fit one task\./);
    assert.equal(orderById(db, orderId).state, "blocked");
    assert.equal(mergeRefusal(db, orderId, "owner", true), "the tester-fixer has not passed since the review");
  } finally {
    db.close();
  }
});

test("a database from before the landing records keeps its orders and gains the table", () => {
  const path = join(root, "before-landing.sqlite");
  const before = migrations.findIndex((migration) => migration.includes("CREATE TABLE default_landings"));
  const old = new DatabaseSync(path);
  old.exec("CREATE TABLE schema_version (version INTEGER NOT NULL)");
  for (const migration of migrations.slice(0, before)) old.exec(migration);
  old.prepare("INSERT INTO schema_version VALUES (?)").run(before);
  old.prepare(
    `INSERT INTO orders (order_id, factory, repo, slug, title, goal, branch, state, definition_hash, created_at, updated_at)
     VALUES ('t/old', 't', '/r', 'old', 'old', 'g', 'churn/old', 'open', '', 'at', 'at')`,
  ).run();
  old.close();

  const db = openDb(path);
  try {
    assert.equal(orderById(db, "t/old").state, "open");
    assert.equal(defaultLanding(db, "t/old"), undefined);
    const landing = { attemptId: "t/old/reviewer/1", target: "main", commit: "c", homeCommit: "h", changedLines: 7, firstPass: null };
    setDefaultLanding(db, "t/old", landing);
    assert.deepEqual(defaultLanding(db, "t/old"), landing);
  } finally {
    db.close();
  }
});

test("a landing recorded before changed lines were counted has none", () => {
  const path = join(root, "before-changed-lines.sqlite");
  const before = migrations.findIndex((migration) =>
    migration.includes("ALTER TABLE default_landings ADD COLUMN changed_lines"));
  const old = new DatabaseSync(path);
  old.exec("CREATE TABLE schema_version (version INTEGER NOT NULL)");
  for (const migration of migrations.slice(0, before)) old.exec(migration);
  old.prepare("INSERT INTO schema_version VALUES (?)").run(before);
  old.exec(`INSERT INTO orders (order_id, factory, repo, slug, title, goal, branch, state, definition_hash, created_at, updated_at)
      VALUES ('t/old', 't', '/r', 'old', 'old', 'g', 'churn/old', 'open', '', 'at', 'at');
    INSERT INTO default_landings (order_id, attempt_id, target, commit_sha) VALUES ('t/old', 'a', 'main', 'c');`);
  old.close();

  const db = openDb(path);
  try {
    assert.equal(defaultLanding(db, "t/old")!.changedLines, null);
    assert.equal(defaultLanding(db, "t/old")!.firstPass, null);
  } finally {
    db.close();
  }
});
