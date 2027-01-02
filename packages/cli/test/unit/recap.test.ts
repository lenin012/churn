// What `churn recap` reads of one project.
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { statePaths } from "@churn/journal";
import {
  addAnswer, addInput, blockOrder, cancelOrder, claimAttempt, createOrder, createRequest, type Db, discardRequest, failRequest,
  insertOperation, openDb, setDefaultLanding, setMerged, updateGrant,
} from "../../src/db.ts";
import { driverAuthority, issueDriverGrant } from "../../src/driver-grant.ts";
import { canonical } from "../../src/project-home.ts";
import { readRecap, recapRead, recapSource } from "../../src/recap-records.ts";
import { carriedOf, recapOf } from "../../src/recap.ts";
import { reportOf } from "../../src/report.ts";
import { homePatchState } from "../../src/roster.ts";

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
  const requestId = createRequest(db, { repo: "/still", text: "x", carriedBy: "driver" });
  db.exec("PRAGMA query_only = ON");
  const found = source("/still", db);
  assert.deepEqual(found.groups.map((group) => group.key), ["t/one"]);
  assert.deepEqual(found.carried.map(({ target }) => target), [requestId]);
  db.close();
});

const asked = (db: Db, requestId: string) =>
  db.prepare("UPDATE requests SET state = 'asked' WHERE request_id = ?").run(requestId);

test("the three carried commands are read, and nothing else is", () => {
  const db = openDb(join(root, "carried.sqlite"));
  const orderId = order(db, "/carried", "one");
  const elsewhere = order(db, "/elsewhere", "two");
  const carried = createRequest(db, { repo: "/carried", text: "x", carriedBy: "driver" });
  const plain = createRequest(db, { repo: "/carried", text: "x" });
  createRequest(db, { repo: "/elsewhere", text: "x", carriedBy: "driver" });
  asked(db, plain);
  addAnswer(db, plain, "mine");
  asked(db, plain);
  addAnswer(db, plain, "granted", { operationId: "o", grantId: "g" });
  asked(db, plain);
  addAnswer(db, plain, "carried", undefined, "driver");
  addInput(db, orderId, "mine", "say");
  addInput(db, orderId, "carried", "say", "driver");
  addInput(db, elsewhere, "carried", "say", "driver");

  const found = source("/carried", db).carried;
  assert.deepEqual(found.map(({ command, target }) => [command, target]), [
    ["curate new", carried],
    ["curate answer", plain],
    ["say", orderId],
  ]);
  assert.ok(found.every(({ at }) => !Number.isNaN(Date.parse(at))));
  db.close();
});

test("the first store wins for a carried action copied to two stores", () => {
  const path = join(root, "carried-first.sqlite");
  const first = openDb(path);
  const orderId = order(first, "/twice", "one");
  const requestId = createRequest(first, { repo: "/twice", text: "x", carriedBy: "driver" });
  asked(first, requestId);
  addAnswer(first, requestId, "carried", undefined, "driver");
  addInput(first, orderId, "carried", "say", "driver");
  first.close();
  copyFileSync(path, join(root, "carried-second.sqlite"));
  const second = openDb(join(root, "carried-second.sqlite"));
  const again = openDb(path);

  const found = source("/twice", again, second).carried;
  assert.deepEqual(found.map(({ command }) => command), ["curate new", "curate answer", "say"]);
  again.close();
  second.close();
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
  assert.equal(found.patchGaps.length, 1);
  assert.match(found.patchGaps[0]!, /^The home patch of t\/patch is not listed/);
});

test("an applied or superseded patch is neither listed nor a gap", () => {
  const db = openDb(join(root, "settled.sqlite"));
  const orderId = order(db, "/settled", "patch", "patch", true);
  setMerged(db, orderId, "c");
  db.prepare("UPDATE home_patches SET patch_path = '/home.patch' WHERE order_id = ?").run(orderId);
  const ready = { base: "home", patch: "/home.patch" };
  const needsYou = (state: object) => {
    const read = recapRead(db, "/settled");
    Object.assign(read.rows[0]!, state);
    const found = recapOf(recapSource("/settled", [read], []), { from, to, card }).needsYou;
    return [found.items.map((item) => item.kind), found.gaps.length];
  };
  const home = { path: "/home", commit: "home" };
  assert.deepEqual(needsYou(homePatchState(home, ready, () => false)), [["homePatch"], 0]);
  assert.deepEqual(needsYou(homePatchState(home, ready, () => true)), [[], 0]);
  assert.deepEqual(needsYou(homePatchState({ ...home, commit: "later" }, ready, () => false)), [[], 0]);
  assert.deepEqual(needsYou(homePatchState(undefined, ready, () => false)), [[], 1]);
  db.close();
});

const at = (hour: number, day = 1) => new Date(Date.UTC(2026, 2, day, hour)).toISOString();
const from = Date.parse(at(0));
const to = Date.parse(at(0, 2));
const card = { path: "card", models: { m: {
  input_cost_per_token: 1, output_cost_per_token: 1, cache_read_input_token_cost: 1, cache_creation_input_token_cost: 1,
} } };
const recap = (db: Db, project: string) => recapOf(source(project, db), { from, to, card });

const setOrder = (db: Db, orderId: string, updated: string, created = at(1)) =>
  db.prepare("UPDATE orders SET created_at = ?, updated_at = ? WHERE order_id = ?").run(created, updated, orderId);

/** The newest outbox event of this name about the id gets the time. */
const timeEvent = (db: Db, name: string, id: string, time: string) => db.prepare(
  `UPDATE outbox SET at = ? WHERE seq = (SELECT max(seq) FROM outbox WHERE name = ? AND json_extract(data, '$.id') = ?)`,
).run(time, name, id);

const land = (db: Db, orderId: string, time: string, changedLines: number, firstPass: boolean) => {
  setDefaultLanding(db, orderId, { attemptId: "a", target: "main", commit: `c-${orderId}`, homeCommit: null,
    changedLines, firstPass });
  setMerged(db, orderId, `c-${orderId}`);
  timeEvent(db, "order.merged", orderId, time);
  setOrder(db, orderId, time);
};

/** The order's first attempt ended, with ten input tokens of `model`. */
const spent = (db: Db, orderId: string, ended: string, model = "m") => db.prepare(
  `UPDATE attempts SET result = 'reported', outcome = 'done', started_at = ?, ended_at = ?, model = ?, input_tokens = 10,
     cache_read_tokens = 0, cache_creation_tokens = 0, output_tokens = 0 WHERE order_id = ?`,
).run(at(1), ended, model, orderId);

const block = (db: Db, orderId: string, reason: string, time: string) => {
  blockOrder(db, orderId, reason);
  timeEvent(db, "order.blocked", orderId, time);
  setOrder(db, orderId, time);
};

const notes = (...entries: { text: string; required?: boolean; state?: "open" | "fixed" }[]) =>
  JSON.stringify(entries.map((entry, i) => ({ id: `n${i}`, file: "a.ts", startLine: 1, endLine: 2, kind: "other",
    required: false, state: "open", ...entry })));

test("two landings report their metrics, and notes from earlier and approving reviews appear once", () => {
  const db = openDb(join(root, "landings.sqlite"));
  const first = reviewedOrder(db, "/two", "first");
  const second = reviewedOrder(db, "/two", "second");
  spent(db, first, at(2));
  spent(db, second, at(2));
  review(db, first, 1, "changes_requested", notes({ text: "same" }, { text: "must", required: true }));
  review(db, first, 2, "approve", notes({ text: "same" }, { text: "done", state: "fixed" }, { text: "more" }));
  review(db, second, 1, "approve", notes({ text: "same" }));
  review(db, second, 2, "approve", null);
  // Each review is a run too, here one that used nothing.
  db.exec(`UPDATE attempts SET model = 'm', input_tokens = 0, cache_read_tokens = 0, cache_creation_tokens = 0,
    output_tokens = 0 WHERE input_tokens IS NULL`);
  land(db, first, at(3), 12, true);
  land(db, second, at(4), 5, false);
  db.prepare("DELETE FROM outbox WHERE name = 'order.merged' AND json_extract(data, '$.id') = ?").run(second);
  db.prepare(
    "INSERT INTO restored_landings (order_id, commit_sha, target, committed_at, restored_at) VALUES (?, ?, 'main', ?, 'at')",
  ).run(second, `c-${second}`, at(4));

  const found = recap(db, "/two");
  assert.deepEqual(Object.keys(found), ["repo", "from", "to", "needsYou", "landed", "reviewerNotes", "doneInYourName",
    "stopped", "spend"]);
  assert.deepEqual(found.landed.items, [
    { id: first, order: first, title: "first", commit: `c-${first}`, at: at(3), restored: false, changedLines: 12,
      firstPass: true, leadMs: 2 * 3_600_000, listPriceUsd: 10, partial: false },
    { id: second, order: second, title: "second", commit: `c-${second}`, at: at(4), restored: true, changedLines: 5,
      firstPass: false, leadMs: 3 * 3_600_000, listPriceUsd: 10, partial: false },
  ]);
  assert.deepEqual(found.reviewerNotes.items.map((n) => [n.order, n.landing, n.file, n.startLine, n.endLine, n.text]), [
    [first, first, "a.ts", 1, 2, "same"],
    [first, first, "a.ts", 1, 2, "more"],
    [second, second, "a.ts", 1, 2, "same"],
  ]);
  assert.equal(found.reviewerNotes.gaps.length, 1);
  assert.match(found.reviewerNotes.gaps[0]!, /^1 landed order has a review without finding records/);
  assert.deepEqual([found.spend.listPriceUsd, found.spend.listPriceUsdPerLanding, found.spend.ordersLanded,
    found.spend.firstPassShare, found.spend.firstPassUnknown], [20, 10, 2, 0.5, 0]);
  assert.match(found.spend.basis, /Driver sessions are not counted/);
  assert.deepEqual(found.spend.gaps, []);
  db.close();
});

test("a protected merge wait from before the window lists its dependent order", () => {
  const db = openDb(join(root, "gate.sqlite"));
  const gate = reviewedOrder(db, "/gated", "gate");
  const waiting = reviewedOrder(db, "/gated", "waiting");
  db.prepare("INSERT INTO order_dependencies (order_id, depends_on) VALUES (?, ?)").run(waiting, gate);
  blockOrder(db, gate, "changes protected paths", {
    action: { kind: "merge", protectedPaths: ["AGENTS.md"] }, next: "`churn merge t/gate`",
  });
  timeEvent(db, "order.blocked", gate, at(1, -3));
  setOrder(db, gate, at(1, -3));

  const found = recap(db, "/gated");
  assert.deepEqual(found.needsYou.items, [{
    kind: "order", id: gate, title: "gate", action: "Merge", reason: "changes protected paths",
    next: `churn merge ${gate}`, protectedPaths: ["AGENTS.md"], since: at(1, -3), dependents: [waiting],
  }]);
  assert.deepEqual(found.stopped.items, []);
  db.close();
});

test("asked and drafted requests and pending patches are included", () => {
  const db = openDb(join(root, "needs.sqlite"));
  const patch = order(db, "/needs", "patch", "patch", true);
  setMerged(db, patch, "c");
  const blocked = reviewedOrder(db, "/needs", "blocked");
  block(db, blocked, "stuck", at(1));
  const entry = db.prepare("INSERT INTO request_entries (request_id, kind, body, at) VALUES (?, ?, ?, 'at')");
  const request = (state: string, time: string) => {
    const id = createRequest(db, { repo: "/needs", text: `${state} request\nmore` });
    db.prepare("UPDATE requests SET state = ?, created_at = ?, updated_at = ? WHERE request_id = ?").run(state, time, time, id);
    return id;
  };
  const asked = request("asked", at(3));
  entry.run(asked, "questions", JSON.stringify({ questions: [{ question: "Which?" }] }));
  const drafted = request("drafted", at(2));
  entry.run(drafted, "order", JSON.stringify({ order: { title: "Draft title" } }));
  request("running", at(4));
  request("discarded", at(1, -3));

  const read = recapRead(db, "/needs");
  // What `addHomePatches` sets of a patch that the owner can apply.
  Object.assign(read.rows.find((row) => row.order_id === patch)!, { homePatch: {} });
  const found = recapOf(recapSource("/needs", [read], []), { from, to, card }).needsYou;
  assert.deepEqual(found.items.map((item) => [item.kind, item.id, item.action, item.title, item.since]), [
    ["order", blocked, "Reply", "blocked", at(1)],
    ["request", asked, "Answer", "asked request", at(3)],
    ["request", drafted, "Hand in", "Draft title", at(2)],
    ["homePatch", patch, "Approve", "patch", null],
  ]);
  assert.equal(found.items[1]!.reason, "1. Which?");
  assert.deepEqual(found.gaps, []);
  db.close();
});

const operation = (id: string, time: string) =>
  ({ id, at: time, action: "hold", target: id, grantId: "g", justification: null });
const emptySource = (db: Db) => source("/none", db);

test("driver actions are filtered and sorted", () => {
  const db = openDb(join(root, "actions.sqlite"));
  const found = recapOf({ ...emptySource(db), operations: [
    { ...operation("later", at(5)), justification: "why" as unknown as null }, operation("old", at(1, -1)),
    operation("earlier", at(2)),
  ] }, { from, to, card }).doneInYourName;
  assert.deepEqual(found.items, [
    { at: at(2), action: "hold", target: "earlier", justification: null },
    { at: at(5), action: "hold", target: "later", justification: "why" },
  ]);
  assert.deepEqual([found.undated, found.gaps], [[], []]);
  db.close();
});

test("the start is included and the end excluded", () => {
  const db = openDb(join(root, "edges.sqlite"));
  const start = reviewedOrder(db, "/edges", "start");
  const end = reviewedOrder(db, "/edges", "end");
  land(db, start, at(0), 1, true);
  land(db, end, at(0, 2), 1, true);
  const atStart = reviewedOrder(db, "/edges", "blocked-start");
  const atEnd = reviewedOrder(db, "/edges", "blocked-end");
  block(db, atStart, "one", at(0));
  block(db, atEnd, "two", at(0, 2));
  const found = recapOf({ ...source("/edges", db), operations: [operation("in", at(0)), operation("out", at(0, 2))] },
    { from, to, card });
  assert.deepEqual(found.landed.items.map((item) => item.order), [start]);
  assert.deepEqual(found.stopped.items.map((item) => item.id), [atStart]);
  assert.deepEqual(found.doneInYourName.items.map((item) => item.target), ["in"]);
  db.close();
});

test("spend agrees with `reportOf` for the same window", () => {
  const db = openDb(statePaths(process.env).db);
  const landed = reviewedOrder(db, "/spend", "spend-landed");
  const open = reviewedOrder(db, "/spend", "spend-open");
  spent(db, landed, at(2));
  spent(db, open, at(3), "unlisted");
  land(db, landed, at(4), 3, true);
  const { spend } = recap(db, "/spend");
  db.close();

  const report = reportOf("/spend", from, to, card);
  const { window } = report.usage;
  assert.deepEqual(
    [spend.listPriceUsd, spend.listPriceUsdPerLanding, spend.ordersLanded, spend.partial, spend.unpricedRuns, spend.firstPassShare],
    [window.listPriceUsd, window.listPriceUsdPerLanding, window.ordersLanded, window.partial, window.unpricedRuns,
      report.overall.firstPassYield],
  );
  assert.equal(spend.listPriceUsd, 10);
});

test("an undated landing is a gap and leaves the price per landing unknown", () => {
  const db = openDb(join(root, "undated.sqlite"));
  const orderId = reviewedOrder(db, "/undated", "one");
  spent(db, orderId, at(2));
  land(db, orderId, at(3), 1, true);
  db.exec("DELETE FROM outbox WHERE name = 'order.merged'");
  const found = recap(db, "/undated");
  assert.deepEqual(found.landed.items, []);
  assert.match(found.landed.gaps[0]!, /^1 landing has no recorded time/);
  assert.deepEqual([found.spend.ordersLanded, found.spend.listPriceUsdPerLanding, found.spend.listPriceUsd], [null, null, 10]);
  assert.deepEqual(found.spend.gaps, found.landed.gaps);
  db.close();
});

test("a past block and a cancellation show no reason", () => {
  const db = openDb(join(root, "stops.sqlite"));
  const orderId = reviewedOrder(db, "/stops", "one");
  block(db, orderId, "first reason", at(1));
  addInput(db, orderId, "go on");
  block(db, orderId, "second reason", at(2));
  const cancelled = reviewedOrder(db, "/stops", "gone");
  cancelOrder(db, cancelled);
  db.prepare("UPDATE attempts SET started_at = ? WHERE order_id = ?").run(at(2), cancelled);
  setOrder(db, cancelled, at(3));
  const failed = createRequest(db, { repo: "/stops", text: "asks" });
  failRequest(db, failed, "curator broke");
  timeEvent(db, "request.failed", failed, at(4));
  db.prepare("UPDATE requests SET updated_at = ? WHERE request_id = ?").run(at(4), failed);

  assert.deepEqual(recap(db, "/stops").stopped.items.map((s) => [s.kind, s.id, s.at, s.label, s.reason]), [
    ["order", orderId, at(1), "Blocked", null],
    ["order", orderId, at(2), "Blocked", "second reason"],
    ["order", cancelled, at(3), "Cancelled by owner", null],
    ["request", failed, at(4), "Request failed", "curator broke"],
  ]);
  db.close();
});

test("an uncertain cancellation is counted as a gap", () => {
  const db = openDb(join(root, "uncertain.sqlite"));
  const orderId = reviewedOrder(db, "/uncertain", "one");
  cancelOrder(db, orderId);
  db.prepare("UPDATE attempts SET started_at = ? WHERE order_id = ?").run(at(1, -2), orderId);
  setOrder(db, orderId, at(3));
  const { stopped } = recap(db, "/uncertain");
  assert.deepEqual(stopped.items, []);
  assert.match(stopped.gaps[0]!, /^1 cancelled order may or may not/);
  db.close();
});

test("a discard never shows the earlier failure", () => {
  const db = openDb(join(root, "discard.sqlite"));
  const requestId = createRequest(db, { repo: "/discard", text: "asks" });
  failRequest(db, requestId, "old failure");
  timeEvent(db, "request.failed", requestId, at(1));
  discardRequest(db, requestId);
  db.prepare("UPDATE requests SET updated_at = ? WHERE request_id = ?").run(at(2), requestId);
  const { stopped } = recap(db, "/discard");
  assert.deepEqual(stopped.items.map((s) => [s.label, s.reason]),
    [["Request failed", null], ["Discarded by owner", null]]);
  assert.ok(!JSON.stringify(stopped).includes("old failure"));
  db.close();
});

test("an undated driver action is listed apart", () => {
  const db = openDb(join(root, "undated-action.sqlite"));
  const found = recapOf({ ...emptySource(db), operations: [operation("bad", "sometime")] }, { from, to, card }).doneInYourName;
  assert.deepEqual(found.items, []);
  assert.deepEqual(found.undated, [{ at: "sometime", action: "hold", target: "bad", justification: null }]);
  assert.match(found.gaps[0]!, /^1 driver action has no valid time/);
  db.close();
});

test("carried actions are filtered and sorted, and an undated one is a gap", () => {
  const db = openDb(join(root, "carried-window.sqlite"));
  const action = (target: string, time: string) => ({ command: "say" as const, target, at: time });
  const found = carriedOf({ ...emptySource(db), carried: [
    action("later", at(5)), action("old", at(1, -1)), action("end", at(0, 2)), action("bad", "sometime"),
    action("start", at(0)),
  ] }, { from, to });
  assert.deepEqual(found.items, [action("start", at(0)), action("later", at(5))]);
  assert.deepEqual(found.undated, [action("bad", "sometime")]);
  assert.deepEqual(found.gaps, ["1 carried action has no valid time."]);

  const unread = recapSource("/none", [], [{ path: "x", kind: "unreadable", message: "secret" }]);
  assert.deepEqual(carriedOf(unread, { from, to }).gaps,
    ["The records in x could not be read (unreadable), so they are missing."]);
  db.close();
});

test("missing prices are null or partial, not zero", () => {
  const db = openDb(join(root, "prices.sqlite"));
  const priced = reviewedOrder(db, "/prices", "priced");
  const unpriced = reviewedOrder(db, "/prices", "unpriced");
  spent(db, priced, at(2));
  spent(db, unpriced, at(2), "unlisted");
  land(db, priced, at(3), 1, true);
  land(db, unpriced, at(4), 1, true);
  const some = recap(db, "/prices");
  assert.deepEqual(some.landed.items.map((item) => item.listPriceUsd), [10, null]);
  assert.deepEqual([some.spend.listPriceUsd, some.spend.partial, some.spend.unpricedRuns], [10, true, 1]);

  const none = recapOf(source("/prices", db), { from, to, card: null });
  assert.deepEqual(none.landed.items.map((item) => item.listPriceUsd), [null, null]);
  assert.deepEqual([none.spend.listPriceUsd, none.spend.listPriceUsdPerLanding, none.spend.ordersLanded], [null, null, 2]);
  assert.match(none.spend.gaps.join(), /price card is unavailable/);

  const bad = { path: "private card", models: { m: { ...card.models.m, input_cost_per_token: "3" } } };
  assert.deepEqual(recapOf(source("/prices", db), { from, to, card: bad }), none);
  db.close();
});

test("an empty project has empty sections and no gaps", () => {
  const db = openDb(join(root, "empty.sqlite"));
  const found = recap(db, "/none");
  for (const name of ["needsYou", "landed", "reviewerNotes", "doneInYourName", "stopped"] as const) {
    assert.deepEqual([found[name].items, found[name].gaps], [[], []], name);
  }
  assert.deepEqual([found.spend.listPriceUsd, found.spend.ordersLanded, found.spend.gaps], [null, 0, []]);

  const unread = recapSource("/none", [recapRead(db, "/none")], [{ path: "x", kind: "unreadable", message: "secret" }]);
  const partly = recapOf(unread, { from, to, card });
  for (const name of ["needsYou", "landed", "reviewerNotes", "doneInYourName", "stopped", "spend"] as const) {
    assert.deepEqual(partly[name].gaps, ["The records in x could not be read (unreadable), so they are missing."], name);
  }
  db.close();
});
