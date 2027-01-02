// What `churn recap` reads of one project.
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { statePaths } from "@churn/journal";
import {
  claimAttempt, createOrder, createRequest, type Db, failRequest, insertOperation, openDb, updateGrant,
} from "../../src/db.ts";
import { driverAuthority, issueDriverGrant } from "../../src/driver-grant.ts";
import { canonical } from "../../src/project-home.ts";
import { readRecap, recapRead, recapSource } from "../../src/recap-records.ts";

const root = mkdtempSync(join(tmpdir(), "churn-recap-"));
const previous = { CHURN_STATE_DIR: process.env.CHURN_STATE_DIR, CHURN_CONFIG_DIR: process.env.CHURN_CONFIG_DIR,
  HC_SESSION: process.env.HC_SESSION };

before(() => {
  process.env.CHURN_STATE_DIR = join(root, "state");
  process.env.CHURN_CONFIG_DIR = join(root, "config");
  process.env.HC_SESSION = "test-recap";
});
after(() => {
  for (const [key, value] of Object.entries(previous)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(root, { recursive: true, force: true });
});

const order = (db: Db, repo: string, slug: string, title = slug, homePatch = false) => createOrder(db, {
  factory: "t", repo, slug, title, goal: "g", direct: true, definitionHash: "h", homePatch,
  homeCommit: homePatch ? "home" : null,
}).orderId;

/** An order with its first task, which the reviews need. */
const reviewedOrder = (db: Db, repo: string, slug: string, title = slug) => {
  const claim = claimAttempt(db, { factory: "t", repo, slug, title, goal: "g", definitionHash: "h", role: "reviewer",
    checks: [], minutes: 1, lastRunDir: 0, runDir: (id) => join(root, id) });
  assert.ok("attemptId" in claim);
  return `t/${slug}`;
};

const review = (db: Db, orderId: string, n: number, outcome: string, findings: string | null, reviewed: string | null = "c") =>
  db.prepare(
    `INSERT INTO attempts (attempt_id, order_id, task_id, starter_pid, run_dir, result, outcome, findings, reviewed_change,
       minutes, started_at, ended_at) VALUES (?, ?, ?, 1, '/nowhere', 'reported', ?, ?, ?, 1, 'at', 'end')`,
  ).run(`${orderId}/extra/${n}`, orderId, `${orderId}#1`, outcome, findings, reviewed);

const finding = (text: string) => JSON.stringify([
  { id: "a", file: "a.ts", startLine: 1, endLine: 1, kind: "other", required: false, text, state: "open" },
]);

const source = (project: string, ...dbs: Db[]) => recapSource(project, dbs.map((db) => recapRead(db, project)), []);

test("a second project in the same store is excluded, and an alias path of the project is included", () => {
  const db = openDb(join(root, "alias.sqlite"));
  const project = join(root, "project");
  mkdirSync(project);
  const alias = join(root, "alias");
  symlinkSync(project, alias);
  order(db, project, "direct");
  order(db, alias, "aliased");
  order(db, join(root, "elsewhere"), "other");
  const mine = createRequest(db, { repo: alias, text: "x" });
  const theirs = createRequest(db, { repo: join(root, "elsewhere"), text: "x" });
  failRequest(db, mine, "broke");
  failRequest(db, theirs, "broke");

  const found = source(canonical(project), db);
  assert.deepEqual(found.groups.map((group) => group.key).sort(), ["t/aliased", "t/direct"]);
  assert.deepEqual(found.rows.map((row) => row.order_id).sort(), ["t/aliased", "t/direct"]);
  assert.deepEqual(found.requests.map((request) => request.requestId), [mine]);
  assert.deepEqual(found.failures.map((failure) => failure.requestId), [mine]);
  assert.ok(!Number.isNaN(Date.parse(found.failures[0]!.at)));
  assert.deepEqual(found.gaps, []);
  // A read of every path gives the same records of the project.
  assert.deepEqual(recapSource(canonical(project), [recapRead(db)], []), found);
  db.close();
});

test("the first store wins for an order copied to two stores", () => {
  const path = join(root, "first.sqlite");
  const first = openDb(path);
  const orderId = reviewedOrder(first, "/copied", "one", "first title");
  review(first, orderId, 1, "approve", finding("from the first"));
  const requestId = createRequest(first, { repo: "/copied", text: "first text" });
  first.close();
  copyFileSync(path, join(root, "second.sqlite"));
  const second = openDb(join(root, "second.sqlite"));
  second.exec("UPDATE orders SET title = 'second title'");
  second.exec("UPDATE requests SET text = 'second text'");
  review(second, orderId, 2, "approve", finding("from the second"));
  failRequest(second, requestId, "only in the copy");
  const again = openDb(path);

  const found = source("/copied", again, second);
  assert.deepEqual(found.groups.map((group) => group.orders[0]!.title), ["first title"]);
  assert.deepEqual(found.rows.map((row) => (row as unknown as { title: string }).title), ["first title"]);
  assert.deepEqual(found.requests.map((request) => request.text), ["first text"]);
  assert.deepEqual(found.reviews.map((r) => r.findings![0]!.text), ["from the first"]);
  assert.deepEqual(found.failures, []);
  again.close();
  second.close();
});

test("approving and earlier reviews both give their findings", () => {
  const db = openDb(join(root, "reviews.sqlite"));
  const orderId = reviewedOrder(db, "/reviewed", "one");
  review(db, orderId, 1, "changes_requested", finding("earlier"));
  review(db, orderId, 2, "approve", finding("approving"));
  review(db, orderId, 3, "approve", null);
  review(db, orderId, 4, "done", finding("no review"), null);
  assert.deepEqual(source("/reviewed", db).reviews.map((r) => [r.orderId, r.outcome, r.findings?.[0]!.text ?? null]), [
    [orderId, "changes_requested", "earlier"],
    [orderId, "approve", "approving"],
    [orderId, "approve", null],
  ]);
  db.close();
});

test("only committed driver operations under this project's driver grants are read", () => {
  const db = openDb(join(root, "operations.sqlite"));
  const until = new Date(Date.now() + 3_600_000).toISOString();
  const authority = driverAuthority({ repo: "/driven", side: "work", account: "account", route: "route" });
  const grant = issueDriverGrant(db, authority, until);
  const other = issueDriverGrant(db, { ...authority, repo: "/elsewhere" }, until);
  const add = (id: string, target: string, change: { grantId?: string; actor?: string; outcome?: "committed" | "refused" } = {}) =>
    insertOperation(db, { id, repo: "/driven", grantId: grant.grantId, confirmationId: null, actor: "driver", model: null,
      action: "answer", target, revision: null, inputHash: "h", outcome: "committed", result: {}, ...change });
  const requestId = createRequest(db, { repo: "/driven", text: "x" });
  const entry = db.prepare("INSERT INTO request_entries (request_id, kind, body, at) VALUES (?, 'answer', ?, 'at')");
  entry.run(requestId, JSON.stringify({ text: "a", delegated: { operationId: "justified", justification: "because" } }));
  entry.run(requestId, JSON.stringify({ text: "b", delegated: { operationId: "another", justification: "not this one" } }));
  add("justified", requestId);
  add("bare", requestId);
  add("refused", requestId, { outcome: "refused" });
  add("owned", requestId, { actor: "owner" });
  add("theirs", requestId, { grantId: other.grantId });

  const found = source("/driven", db).operations;
  assert.deepEqual(found.map(({ id, action, target, grantId, justification }) =>
    [id, action, target, grantId, justification]), [
    ["justified", "answer", requestId, grant.grantId, "because"],
    ["bare", "answer", requestId, grant.grantId, null],
  ]);
  assert.ok(found.every(({ at }) => !Number.isNaN(Date.parse(at))));
  updateGrant(db, { ...grant, state: "revoked" });
  assert.equal(source("/driven", db).operations.length, 2);
  db.exec("UPDATE grants SET route = 'supervised'");
  assert.deepEqual(source("/driven", db).operations, []);
  db.close();
});

test("reading works with `PRAGMA query_only` on", () => {
  const db = openDb(join(root, "query-only.sqlite"));
  order(db, "/still", "one");
  db.exec("PRAGMA query_only = ON");
  assert.deepEqual(source("/still", db).groups.map((group) => group.key), ["t/one"]);
  db.close();
});

test("an unread store adds a gap and the readable stores still count", async () => {
  const paths = statePaths(process.env);
  const db = openDb(paths.db);
  order(db, "/partly", "one");
  db.close();
  const broken = statePaths(process.env, "broken").db;
  mkdirSync(dirname(broken), { recursive: true });
  writeFileSync(broken, "private words that are no database ".repeat(20));

  const found = await readRecap("/partly");
  assert.deepEqual(found.groups.map((group) => group.key), ["t/one"]);
  assert.deepEqual(found.gaps, [`The records in ${broken} could not be read (unreadable), so they are missing.`]);
  rmSync(dirname(broken), { recursive: true });
});

test("a ready patch without a usable home is disclosed as a gap", async () => {
  const db = openDb(statePaths(process.env).db);
  const orderId = order(db, "/patched", "patch", "patch", true);
  db.prepare("UPDATE home_patches SET patch_path = '/nowhere.patch' WHERE order_id = ?").run(orderId);
  db.close();

  const found = await readRecap("/patched");
  assert.equal(found.gaps.length, 1);
  assert.match(found.gaps[0]!, /^The home patch of t\/patch is not listed/);
});
