import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createOrder, type Db, openDb } from "../../src/db.ts";
import { reportOf } from "../../src/report.ts";

const cli = fileURLToPath(new URL("../../src/main.ts", import.meta.url));
const root = realpathSync(mkdtempSync(join(tmpdir(), "churn-report-")));
after(() => rmSync(root, { recursive: true, force: true }));
const repo = join(root, "repo");
const linked = join(root, "linked");
const database = join(root, "state/projects/t/churn.sqlite");
const env = {
  PATH: process.env.PATH!, HOME: root, HC_SESSION: "churn-report-test",
  CHURN_STATE_DIR: join(root, "state"), CHURN_CONFIG_DIR: join(root, "config"),
};
// For `reportOf`, which is also called in this process.
Object.assign(process.env, env);

const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trim();
function commit(file: string, lines: number, message: string) {
  writeFileSync(join(repo, file), "line\n".repeat(lines));
  git("add", file);
  git("commit", "-q", "-m", message);
  return git("rev-parse", "HEAD");
}
const worked = (slug: string, file: string, lines: number) =>
  commit(file, lines, `change ${file}\n\nWork order ${slug}, attempt ${slug}/implementer/1.`);

mkdirSync(repo);
git("init", "-q", "-b", "main");
git("config", "user.name", "test");
git("config", "user.email", "test@example.invalid");
git("config", "commit.gpgsign", "false");
commit("base", 50, "base");
const [solo, docs, first, second, land, whole] = ([["solo", 3], ["docs", 5], ["first", 2], ["second", 4], ["land", 1],
  ["whole", 6]] as const).map(([slug, lines]) => worked(slug, slug, lines));
git("worktree", "add", "-q", linked);

const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 10, minute)).toISOString();
const ms = (minute: number) => Date.parse(at(minute));

/** `merged` is the commit and the minute of a merge; without a minute, the merge left no event. */
interface Fixture {
  repo?: string; lane?: string; created?: number; updated?: number; homePatch?: boolean;
  state?: "open" | "blocked" | "merged" | "cancelled"; merged?: [commit: string, minute?: number];
}

function order(db: Db, slug: string, f: Fixture = {}) {
  createOrder(db, {
    factory: "t", repo: f.repo ?? repo, slug, title: slug, goal: "g", direct: false, definitionHash: "", lane: f.lane,
    homePatch: f.homePatch, homeCommit: f.homePatch ? "home" : null,
  });
  const created = f.created ?? 0;
  const minute = f.merged?.[1];
  db.prepare("UPDATE orders SET created_at = ?, updated_at = ?, state = ?, merged_commit = ? WHERE order_id = ?").run(
    at(created), at(f.updated ?? minute ?? created), f.state ?? (f.merged ? "merged" : "open"),
    f.merged?.[0] ?? null, `t/${slug}`);
  if (minute === undefined) return;
  db.prepare("INSERT INTO outbox (name, data, at) VALUES ('order.merged', ?, ?)")
    .run(JSON.stringify({ id: `t/${slug}` }), at(minute));
}

interface Run {
  to?: number | null; role?: string; task?: number; k?: number; result?: string; stoppedBy?: string; outcome?: string;
  /** Whether the outbox has its start. */
  started?: boolean;
}

function attempt(db: Db, slug: string, from: number, head: string | null, r: Run = {}) {
  const orderId = `t/${slug}`;
  const { role = "implementer", task = 1, k = 1, to = from + 1 } = r;
  const id = `${slug}/${role}/${k}`;
  db.prepare(
    `INSERT OR IGNORE INTO tasks (task_id, order_id, n, role, brief, state, checks, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'b', 'passed', '[]', ?, ?)`,
  ).run(`${orderId}#${task}`, orderId, task, role, at(from), at(from));
  db.prepare(
    `INSERT INTO attempts (attempt_id, order_id, task_id, starter_pid, run_dir, result, stopped_by, outcome, minutes,
       started_at, ended_at, base_commit, head_commit) VALUES (?, ?, ?, 1, '/nowhere', ?, ?, ?, 30, ?, ?, 'base', ?)`,
  ).run(id, orderId, `${orderId}#${task}`, r.result ?? "reported", r.stoppedBy ?? null, r.outcome ?? null, at(from),
    to === null ? null : at(to), head);
  if (r.started) change(db, "attempt.started", slug, from, { id, orderId });
}

function change(db: Db, name: string, slug: string, minute: number, data: object = { id: `t/${slug}` }) {
  db.prepare("INSERT INTO outbox (name, data, at) VALUES (?, ?, ?)").run(name, JSON.stringify(data), at(minute));
}
const event = (db: Db, slug: string, minute: number, payload: object, kind = "input") =>
  db.prepare("INSERT INTO events (event_id, order_id, kind, payload, created_at) VALUES (?, ?, ?, ?, ?)")
    .run(`${kind}:${slug}:${minute}`, `t/${slug}`, kind, JSON.stringify(payload), at(minute));
/** A block that an input ends, one of the owner unless it names a grant. */
function blocked(db: Db, slug: string, from: number, to: number, payload: object = {}) {
  change(db, "order.blocked", slug, from);
  change(db, "order.reopened", slug, to);
  event(db, slug, to, payload);
}
const ownerGate = (db: Db, slug: string, from: number, to: number | null) => db.prepare(
  `INSERT INTO owner_gates (attempt_id, order_id, change, digest, code, answers, opened_at, answered_at)
   VALUES (?, ?, 'c', 'd', 'e', '[]', ?, ?)`,
).run(`${slug}/implementer/1`, `t/${slug}`, at(from), to === null ? null : at(to));
const gateRun = (db: Db, slug: string, from: number, to: number) =>
  db.prepare("INSERT INTO gate_runs (order_id, name, commit_sha, started_at, ended_at) VALUES (?, 'unit', 'c', ?, ?)")
    .run(`t/${slug}`, at(from), at(to));

const request = (db: Db, id: string, handedIn: number, state = "handed_in", of = repo) => db.prepare(
  "INSERT INTO requests (request_id, repo, text, state, runner_pid, created_at, updated_at) VALUES (?, ?, 't', ?, 1, ?, ?)",
).run(id, of, state, at(0), at(handedIn));
const link = (db: Db, slug: string, requestId: string) =>
  db.prepare("INSERT INTO request_orders (order_id, request_id) VALUES (?, ?)").run(`t/${slug}`, requestId);

const db = openDb(database);
order(db, "solo", { merged: [solo!, 10] });
attempt(db, "solo", 1, solo!);
request(db, "docs", 5);
order(db, "docs", { lane: "docs", merged: [docs!, 25] });
link(db, "docs", "docs");
attempt(db, "docs", 6, docs!);
// A feature of three orders, whose slices have merges of their own.
request(db, "three", 0);
for (const [slug, minute] of [["first", 12], ["second", 14], ["land", 30]] as const) {
  order(db, slug, { lane: "code", merged: [land!, minute] });
}
db.prepare(
  `INSERT INTO features (request_id, repo, title, target, brief, created_at, landing_order_id)
   VALUES ('three', ?, 'Three', 'churn-feature/three', '{}', ?, 't/land')`,
).run(repo, at(0));
for (const slug of ["first", "second"]) {
  db.prepare("INSERT INTO feature_slices (order_id, feature_id, slice_id) VALUES (?, 'three', ?)").run(`t/${slug}`, slug);
  link(db, slug, "three");
}
for (const [slug, head] of [["first", first!], ["second", second!], ["land", land!]] as const) attempt(db, slug, 2, head);
request(db, "whole", 10);
order(db, "whole", { lane: "code", merged: [whole!, 50] });
db.prepare("INSERT INTO one_order_features (order_id, request_id, reviewer, verifier) VALUES ('t/whole', 'whole', 'r', 'v')")
  .run();
attempt(db, "whole", 11, whole!);
order(db, "patch", { homePatch: true, state: "merged", updated: 20 });
order(db, "busy");
order(db, "old", { lane: "docs", created: -500_000, state: "blocked" });
order(db, "foreign-open", { repo: "/elsewhere", lane: "other" });
order(db, "foreign-merged", { repo: "/elsewhere", merged: ["x", 15] });
// A request that was not handed in gives no start, and a repository that is gone gives no diff.
request(db, "draft", 0, "drafted", "/unknown");
order(db, "unhanded", { repo: "/unknown", merged: ["x", 10] });
link(db, "unhanded", "draft");
order(db, "undated", { repo: "/undated", lane: "docs", merged: ["x"], updated: 20 });
order(db, "dated", { repo: "/undated", merged: ["x", 30] });
order(db, "stopped", { repo: "/stopped", state: "cancelled", updated: 30 });
attempt(db, "stopped", 10, null, { result: "stopped", stoppedBy: "cancel" });
order(db, "dropped", { repo: "/dropped", state: "cancelled", updated: 30 });

// Time shares: Hand in at 10, landed at 100.
request(db, "shares", 10, "handed_in", "/shares");
order(db, "shares", { repo: "/shares", merged: ["x", 100] });
link(db, "shares", "shares");
attempt(db, "shares", 0, null, { to: 30, started: true });
attempt(db, "shares", 20, null, { to: 40, started: true, task: 2, k: 2 });
attempt(db, "shares", 50, null, { to: 60, started: true, task: 3, role: "reviewer" });
gateRun(db, "shares", 55, 70);
gateRun(db, "shares", 65, 73);
blocked(db, "shares", 41, 50);
blocked(db, "shares", 72, 80, { delegated: "grant" });
blocked(db, "shares", 82, 91);
ownerGate(db, "shares", 82, 91);

// Each of these leaves the wait for the owner unknown.
for (const slug of ["direct", "failed", "pending", "early"]) {
  order(db, slug, { repo: `/${slug}`, merged: ["x"], updated: 10 });
  change(db, "order.merged", slug, 10);
  attempt(db, slug, 1, null, { started: slug !== "early", to: slug === "direct" ? null : 2 });
}
db.prepare("DELETE FROM outbox WHERE name = 'order.merged' AND json_extract(data, '$.id') = 't/direct'").run();
change(db, "order.blocked", "direct", 5);
change(db, "order.merged", "direct", 10);
change(db, "order.blocked", "failed", 5);
event(db, "failed", 8, { cause: "check" }, "merge_failed");
change(db, "order.reopened", "failed", 8);
ownerGate(db, "pending", 5, null);

// First pass in the lane `good`, and not in `bad`.
for (const slug of ["clean", "second", "resumed", "reviewed", "retried", "unmerged"]) {
  const lane = ["clean", "second", "resumed"].includes(slug) ? "good" : "bad";
  order(db, slug, { repo: "/yield", lane, merged: ["x", 90] });
}
attempt(db, "clean", 1, null, { started: true });
blocked(db, "clean", 5, 8);
ownerGate(db, "clean", 5, 8);
attempt(db, "second", 1, null, { started: true });
attempt(db, "second", 3, null, { started: true, task: 2, k: 2 });
attempt(db, "resumed", 1, null, { started: true, result: "stopped", stoppedBy: "hold" });
attempt(db, "resumed", 3, null, { started: true, k: 2 });
attempt(db, "reviewed", 10, null, { role: "reviewer", outcome: "changes_requested" });
attempt(db, "reviewed", 20, null, { role: "reviewer", k: 2, task: 2, outcome: "too_large" });
attempt(db, "retried", 30, null, { result: "no_report" });
attempt(db, "retried", 40, null, { k: 2 });
for (const [minute, cause] of [[50, "conflict"], [60, "check"], [70, "review"]] as const) {
  event(db, "unmerged", minute, { cause }, "merge_failed");
}
db.close();

const run = (args: string[], cwd = repo, extra: Record<string, string> = {}) =>
  spawnSync(process.execPath, [cli, ...args], { cwd, env: { ...env, ...extra }, encoding: "utf8" });
const churn = (args: string[], cwd?: string, extra?: Record<string, string>) => run(["report", ...args], cwd, extra);
function reportJson(args: string[], cwd?: string, extra?: Record<string, string>) {
  const result = churn(args, cwd, extra);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

const summary = (landed: number | null, openNow: number, changedLines: number | null, median: number | null,
  p90: number | null, cancelled: number | null = 0) =>
  ({ output: { landed, cancelled, openNow, changedLines }, leadTime: { medianSeconds: median, p90Seconds: p90 } });
/** A summary without the measures that have their own tests. */
const basic = ({ timeShares, firstPassYield, rework, ...rest }: Record<string, unknown>) => rest;
const full = (of: string, from = 0, to = 200) => reportOf(of, ms(from), ms(to)).overall;
const overall = (of: string, from: number, to: number) => basic(full(of, from, to));
const output = (of: string, from: number, to: number) => full(of, from, to).output;
const unrecorded = { waitingForWorker: null, waitingForOrder: null, held: null };

test("time shares are of the lead time, clipped to it, and each measure may overlap another", () => {
  assert.deepEqual(full("/shares").timeShares, {
    workersByRole: { implementer: 0.3333, reviewer: 0.1111 }, mergeGate: 0.2, waitingForOwner: 0.2, ...unrecorded,
  });
});

test("a wait or a run that the records cannot bound gives no share", () => {
  for (const of of ["/direct", "/failed", "/pending", "/early"]) {
    const { timeShares, firstPassYield, rework } = full(of);
    assert.equal(timeShares.waitingForOwner, null, of);
    assert.equal(timeShares.mergeGate, null, of);
    // A failed merge is known to be one; the others may hide one, or are clean.
    assert.equal(firstPassYield, of === "/failed" ? 0 : of === "/pending" ? 1 : null, of);
    assert.deepEqual(rework.reviewChangesByOrder, [{ orderId: `t/${of.slice(1)}`, count: 0 }]);
  }
  assert.deepEqual(full("/direct").timeShares.workersByRole, { implementer: null });
  const none = full("/shares", 150, 200);
  assert.deepEqual(none.timeShares, { workersByRole: {}, mergeGate: null, waitingForOwner: null, ...unrecorded });
  assert.equal(none.firstPassYield, null);
});

test("first-pass yield and rework", () => {
  const { overall: all, lanes } = reportOf("/yield", ms(0), ms(100));
  assert.deepEqual([all.firstPassYield, ...lanes.map((lane) => lane.firstPassYield)], [0.5, 0, 1]);
  assert.deepEqual(all.rework.reviewChangesByOrder.map(({ orderId, count }) => `${orderId} ${count}`),
    ["t/clean 0", "t/second 0", "t/resumed 0", "t/reviewed 2", "t/retried 0", "t/unmerged 0"]);
  assert.deepEqual(all.rework.mergeFailuresByCause, { conflict: 1, check: 1, review: 1 });
  assert.deepEqual(all.rework.attemptsByResult, { reported: 7, stopped: 1, no_report: 1 });
  assert.deepEqual(all.rework.abnormalAttemptsByResult, { stopped: 1, no_report: 1 });
  // What happened at the start of the window counts, and what happened at its end does not.
  const edge = full("/yield", 31, 70).rework;
  assert.deepEqual(edge.mergeFailuresByCause, { conflict: 1, check: 1 });
  assert.deepEqual(edge.attemptsByResult, { no_report: 1, reported: 1 });
  assert.deepEqual(full("/yield", 70, 71).rework.mergeFailuresByCause, { review: 1 });
});

test("standalone orders and features count once each, by lane", () => {
  const found = reportOf(repo, ms(0), ms(100));
  assert.deepEqual({ ...found, overall: basic(found.overall), lanes: found.lanes.map(basic) }, {
    repo,
    from: at(0),
    to: at(100),
    overall: summary(4, 2, 21, 1500, 2400),
    lanes: [
      { lane: null, ...summary(1, 1, 3, 600, 600) },
      { lane: "code", ...summary(2, 0, 13, 2100, 2400) },
      { lane: "docs", ...summary(1, 1, 5, 1200, 1200) },
    ],
  });
});

test("a landing at the start of the window counts, and one at its end does not", () => {
  assert.deepEqual(overall(repo, 25, 50), summary(2, 2, 12, 1500, 1800));
  assert.deepEqual(overall(repo, 11, 100), summary(3, 2, 18, 1800, 2400));
  assert.deepEqual(overall(repo, 100, 200), summary(0, 2, 0, null, null));
});

test("an unknown start or diff gives null, not a part", () => {
  assert.deepEqual(overall("/unknown", 0, 100), summary(1, 0, null, null, null));
  // An unlinked order starts when it was made.
  assert.deepEqual(overall("/elsewhere", 0, 100), summary(1, 1, null, 900, 900));
});

test("an undated landing that may be in the window leaves its scopes without totals", () => {
  const inside = reportOf("/undated", ms(0), ms(100));
  assert.deepEqual(basic(inside.overall), summary(null, 0, null, null, null));
  assert.deepEqual(inside.lanes.map(basic), [
    { lane: null, ...summary(1, 0, null, 1800, 1800) },
    { lane: "docs", ...summary(null, 0, null, null, null) },
  ]);
  assert.deepEqual(overall("/undated", 21, 100), summary(1, 0, null, 1800, 1800));
});

test("a cancellation counts where its time can be told", () => {
  for (const [of, from, to, count] of [["/stopped", 0, 100, 1], ["/stopped", 20, 100, null], ["/stopped", 31, 100, 0],
    ["/dropped", 30, 100, 1], ["/dropped", 0, 30, 0]] as const) {
    assert.equal(output(of, from, to).cancelled, count, `${of} ${from} ${to}`);
  }
});

test("the command reads the project of the checkout, and changes nothing", () => {
  const before = readFileSync(database);
  const wide = ["--days", "100000"];
  const expected = reportJson(wide);
  assert.equal(expected.repo, repo);
  assert.equal(expected.overall.output.openNow, 2);
  assert.deepEqual(reportJson([...wide, "--json"], linked).overall, expected.overall);
  assert.deepEqual(reportJson([...wide, "--repo", repo], root).overall, expected.overall);
  for (const [args, days] of [[[], 7], [["--days", "3"], 3]] as const) {
    const { from, to } = reportJson([...args]);
    assert.equal(Date.parse(to) - Date.parse(from), days * 86_400_000);
  }
  assert.deepEqual(readFileSync(database), before);
});

test("wrong arguments are refused", () => {
  for (const days of ["0", "-1", "1.5", "x", "99999999999999999999"]) {
    const result = churn([`--days=${days}`]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /--days must be a positive whole number/);
  }
  for (const args of [["extra"], ["--port", "1"], ["--repo", ""]]) {
    const result = churn(args);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /usage:/);
  }
  assert.match(run(["timing", "--days", "1"]).stderr, /usage:/);
});

test("without records the report is empty, and creates no state", () => {
  const state = join(root, "none");
  const empty = reportJson([], repo, { CHURN_STATE_DIR: state });
  assert.deepEqual(basic(empty.overall), summary(0, 0, 0, null, null));
  assert.deepEqual(empty.lanes, []);
  assert.equal(existsSync(state), false);
});

test("a database that cannot be read is named, and an older one of another project does no harm", () => {
  const dir = join(root, "state/projects/bad");
  const path = join(dir, "churn.sqlite");
  mkdirSync(dir);
  writeFileSync(path, "not a database, and long enough to have a header of its own\n".repeat(4));
  let result = churn([]);
  assert.equal(result.status, 1);
  assert.ok(result.stderr.includes(path), result.stderr);
  // An older schema is refused only where it has records of this repository.
  for (const [of, status] of [["/theirs", 0], [repo, 1]] as const) {
    rmSync(dir, { recursive: true });
    mkdirSync(dir);
    const older = openDb(path);
    order(older, "other", { repo: of });
    older.exec("UPDATE schema_version SET version = 1");
    older.close();
    result = churn([]);
    assert.equal(result.status, status, result.stderr);
  }
  assert.match(result.stderr, /has schema version 1, not/);
  assert.ok(result.stderr.includes(path), result.stderr);
  rmSync(dir, { recursive: true });
});
