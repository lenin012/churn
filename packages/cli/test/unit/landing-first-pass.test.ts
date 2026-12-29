// Whether a landed group went through at the first try, and what is read to tell.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { claimAttempt, createOrder, createRequest, firstPassEvidence, openDb } from "../../src/db.ts";
import { type FirstPassEvidence, firstPassOf } from "../../src/landing-first-pass.ts";

const root = mkdtempSync(join(tmpdir(), "churn-first-pass-"));
after(() => rmSync(root, { recursive: true, force: true }));

const at = (second: number) => new Date(second * 1000).toISOString();

type Attempt = FirstPassEvidence["attempts"][number];
const attempt = (attemptId: string, taskId: string, start: number, over: Partial<Attempt> = {}): Attempt =>
  ({ attemptId, taskId, result: "reported", outcome: "done", startedAt: at(start), endedAt: at(start + 5), ...over });

/** The evidence of attempts whose starts were all recorded. */
const evidence = (attempts: Attempt[], over: Partial<FirstPassEvidence> = {}): FirstPassEvidence => ({
  attempts, started: new Set(attempts.map((a) => a.attemptId)), changes: [], events: [], ownerGates: [], ...over,
});

test("first pass is false after rework, and unknown where a failed merge may have left no record", () => {
  const one = attempt("a", "t#1", 0);
  const blocked = { name: "order.blocked", orderId: "o", at: at(10) };
  const gated = { changes: [blocked], ownerGates: [{ orderId: "o", openedAt: at(10) }] };
  for (const [name, found, expected] of [
    ["clean", evidence([one]), true],
    ["clean with an owner gate", evidence([one], gated), true],
    ["two tasks", evidence([one, attempt("b", "t#2", 10)]), true],
    ["stopped then resumed", evidence([attempt("a", "t#1", 0, { result: "stopped" }), attempt("b", "t#1", 10)]), true],
    ["changes requested", evidence([attempt("a", "t#1", 0, { outcome: "changes_requested" })]), false],
    ["too large", evidence([attempt("a", "t#1", 0, { outcome: "too_large" })]), false],
    ["retried", evidence([one, attempt("b", "t#1", 10)]), false],
    ["merge failed", evidence([one], { events: [{ kind: "merge_failed" }] }), false],
    ["block without a gate", evidence([one], { changes: [blocked] }), null],
    ["attempt with no recorded start", evidence([one], { started: new Set() }), null],
  ] as const) assert.equal(firstPassOf(found), expected, name);
});

test("the evidence of a landing order is its own and its slices', and no other order's", () => {
  const db = openDb(join(root, "evidence.sqlite"));
  const claim = (slug: string) =>
    claimAttempt(db, {
      factory: "t", repo: "/repo", slug, title: slug, goal: "g", definitionHash: "h", role: "implementer", checks: [],
      minutes: 1, lastRunDir: 0, runDir: (id) => join(root, id),
    });
  const { orderId: landing } = createOrder(db, {
    factory: "t", repo: "/repo", slug: "land", title: "land", goal: "g", direct: false, definitionHash: "h",
  });
  claim("slice");
  claim("stranger");
  const requestId = createRequest(db, { repo: "/repo", text: "x" });
  db.prepare(
    `INSERT INTO features (request_id, repo, title, target, brief, created_at, landing_order_id)
     VALUES (?, '/repo', 'f', 'main', 'b', 'at', 't/land')`,
  ).run(requestId);
  db.prepare("INSERT INTO feature_slices (order_id, feature_id, slice_id) VALUES ('t/slice', ?, 's1')").run(requestId);
  const review = (slug: string) => db.prepare(
    "UPDATE attempts SET result = 'reported', outcome = 'changes_requested' WHERE order_id = ?",
  ).run(`t/${slug}`);

  review("stranger");
  assert.deepEqual(firstPassEvidence(db, landing).attempts.map((a) => a.attemptId), ["slice/implementer/1"]);
  assert.equal(firstPassOf(firstPassEvidence(db, landing)), true);
  review("slice");
  assert.equal(firstPassOf(firstPassEvidence(db, landing)), false);
  db.close();
});
