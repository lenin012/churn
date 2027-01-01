import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync,mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { addPiRun, createOrder, type Db, openDb, setDefaultLanding, setRestoredMetric } from "../../src/db.ts";
import { reportOf, reportText } from "../../src/report.ts";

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
  summary?: string;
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
    `INSERT INTO attempts (attempt_id, order_id, task_id, starter_pid, run_dir, result, stopped_by, outcome, summary,
       minutes, started_at, ended_at, base_commit, head_commit)
       VALUES (?, ?, ?, 1, '/nowhere', ?, ?, ?, ?, 30, ?, ?, 'base', ?)`,
  ).run(id, orderId, `${orderId}#${task}`, r.result ?? "reported", r.stoppedBy ?? null, r.outcome ?? null,
    r.summary ?? null, at(from), to === null ? null : at(to), head);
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

/** What the landing of a merged order observed, and what a restore found of it. */
const stored = (db: Db, slug: string, commit: string, changedLines: number | null, firstPass: boolean | null) =>
  setDefaultLanding(db, `t/${slug}`, {
    attemptId: "a", target: "main", commit, homeCommit: null, changedLines, firstPass,
  });
const restoredValue = (db: Db, slug: string, commit: string, metric: "changed_lines" | "first_pass", value: number) =>
  assert.ok(setRestoredMetric(db, `t/${slug}`, {
    commit, metric, value, source: "group_records", base: null, target: null,
  }));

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
stored(db, "solo", solo!, null, true);
restoredValue(db, "solo", solo!, "changed_lines", 3);
stored(db, "docs", docs!, 5, null);
stored(db, "land", land!, 7, false);
stored(db, "whole", whole!, 6, null);
restoredValue(db, "whole", whole!, "first_pass", 1);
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
for (const slug of ["unhanded", "dated"]) stored(db, slug, "x", null, true);
// Work and checks that would have shares if the totals could be known.
for (const slug of ["unhanded", "undated", "dated"]) {
  attempt(db, slug, 0, null, { to: 15, started: true });
  gateRun(db, slug, 15, 24);
}
// Ten landings with leads of 1 to 10 minutes, so that the 90th percentile is not the longest.
for (let n = 1; n <= 10; n++) order(db, `ten-${n}`, { repo: "/tens", merged: ["x", n] });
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
for (const slug of ["clean", "twice", "resumed", "reviewed", "retried", "unmerged"]) {
  const lane = ["clean", "twice", "resumed"].includes(slug) ? "good" : "bad";
  order(db, slug, { repo: "/yield", lane, merged: ["x", 90] });
  stored(db, slug, "x", null, lane === "good");
}
attempt(db, "clean", 1, null, { started: true });
blocked(db, "clean", 5, 8);
ownerGate(db, "clean", 5, 8);
attempt(db, "twice", 1, null, { started: true });
attempt(db, "twice", 3, null, { started: true, task: 2, k: 2 });
attempt(db, "resumed", 1, null, { started: true, result: "stopped", stoppedBy: "hold" });
attempt(db, "resumed", 3, null, { started: true, k: 2 });
attempt(db, "reviewed", 10, null, { role: "reviewer", outcome: "changes_requested" });
attempt(db, "reviewed", 20, null, { role: "reviewer", k: 2, task: 2, outcome: "too_large" });
attempt(db, "retried", 30, null, { result: "no_report" });
attempt(db, "retried", 40, null, { k: 2 });
for (const [minute, cause] of [[50, "conflict"], [60, "check"], [70, "review"]] as const) {
  event(db, "unmerged", minute, { cause }, "merge_failed");
}

// Reviews and the kinds of their findings, in the repository `/kinds`.
for (const [slug, lane] of [["kinds-a", "a"], ["kinds-landed", "b"], ["kinds-open", "b"], ["kinds-c", "c"],
  ["kinds-d", "d"]] as const) {
  order(db, slug, { repo: "/kinds", lane, merged: slug === "kinds-landed" ? ["x", 40] : undefined });
}
stored(db, "kinds-landed", "x", null, false);
const firstFindings = ["- required [missing-test] a.ts:1: x", "- required [wrong-behavior] new: a.ts:2: y",
  "- note: a.ts:3: z", "- fixed [outside-plan] a.ts:4: w", "- required [style] a.ts:5: v"].join("\n");
for (const [slug, task, minute, outcome, summary] of [
  ["kinds-a", 1, 11, "changes_requested", firstFindings],
  ["kinds-a", 2, 21, "changes_requested", "required [missing-test] a.ts:1: x"],
  ["kinds-landed", 1, 31, "too_large", "required [outside-plan] a.ts:1: x"],
  ["kinds-landed", 2, 35, "approve", "required [other] a.ts:1: x"],
  ["kinds-open", 1, 33, "changes_requested", "No kind here."],
  ["kinds-c", 1, 36, "changes_requested", "No kind here."],
] as const) {
  attempt(db, slug, minute - 1, null, { role: "reviewer", task, k: task, to: minute, outcome, summary });
}
// One review with finding records, whose prose names the kind again.
order(db, "kinds-e", { repo: "/kinds", lane: "e" });
attempt(db, "kinds-e", 36, null, {
  role: "reviewer", to: 37, outcome: "changes_requested", summary: "required [weakened-check] a.ts:1: x",
});
db.prepare("UPDATE attempts SET findings = ? WHERE attempt_id = 'kinds-e/reviewer/1'").run(JSON.stringify([
  { id: "F1", file: "a.ts", startLine: 1, endLine: 1, kind: "weakened-check", required: true, text: "x", state: "open" },
]));

/** A blocked order whose latest block, if it has one, began at `minute`. */
function stuck(slug: string, minute: number | null, f: { cause?: string; action?: string; updated?: number } = {}) {
  order(db, slug, { repo: "/blocks", state: "blocked", updated: f.updated ?? minute ?? 0 });
  db.prepare("UPDATE orders SET block_cause = ?, owner_action = ? WHERE order_id = ?").run(
    f.cause ?? null, f.action ? JSON.stringify({ action: { kind: f.action } }) : null, `t/${slug}`);
  if (minute !== null) change(db, "order.blocked", slug, minute);
}
// The unanswered gate outranks the block cause.
stuck("gated", 10, { cause: "grant" });
ownerGate(db, "gated", 10, null);
order(db, "past", { repo: "/blocks" });
blocked(db, "past", 5, 8);
ownerGate(db, "past", 5, 8);
change(db, "order.blocked", "past", 20);
change(db, "order.reopened", "past", 21);
// Its former block does not take the present kind.
change(db, "order.blocked", "again", 12);
change(db, "order.reopened", "again", 15);
stuck("again", 30, { cause: "foreman_run" });
stuck("later", 14, { cause: "not_started", updated: 40 });
stuck("reopened", 16);
change(db, "order.reopened", "reopened", 17);
stuck("bare", null, { action: "reply" });
for (const [slug, minute, f] of [
  ["run", 31, { cause: "foreman_run" }], ["grant", 32, { cause: "grant" }], ["merge", 33, { action: "merge" }],
  ["reply", 34, { action: "reply" }], ["release", 35, { action: "release" }], ["fix", 36, { action: "fix" }],
] as const) stuck(slug, minute, f);

// Full runs of the main repository, not in the order they were asked for.
for (const [id, asked, state, source, of] of [
  ["failed", 40, "failed", "periodic", repo], ["running", 60, "running", "periodic", repo],
  ["passed", 0, "passed", "periodic", repo], ["interrupted", 50, "interrupted", "periodic", repo],
  ["late", 100, "passed", "periodic", repo], ["manual", 45, "passed", "manual", repo],
  ["theirs", 45, "passed", "periodic", "/elsewhere"],
] as const) {
  db.prepare(
    `INSERT INTO full_check_runs (run_id, repo, source, commit_sha, state, pid, asked_at, ended_at)
     VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
  ).run(id, of, source, state === "running" ? null : "c", state, at(asked), state === "running" ? null : at(asked + 1));
}

// Usage in `/usage`, over minutes 10 to 40. Millions of tokens, so that each price is the card's rate.
const M = 1_000_000;
/** input, cache read, cache creation, output. */
type Tokens = [number, number, number, number];
function used(db: Db, id: string, model: string | null, [input, read, creation, out]: Tokens,
  calls: number | null = null, refused: number | null = null) {
  db.prepare(`UPDATE attempts SET model = ?, input_tokens = ?, cache_read_tokens = ?, cache_creation_tokens = ?,
    output_tokens = ?, model_calls = ?, refused_calls = ? WHERE attempt_id = ?`)
    .run(model, input, read, creation, out, calls, refused, id);
}
order(db, "u-one", { repo: "/usage", merged: ["x", 30] });
order(db, "u-two", { repo: "/usage" });
attempt(db, "u-one", 9, null, { to: 10 });
used(db, "u-one/implementer/1", "claude-sonnet-5-6", [M, 0, 2 * M, 0], 4, 2);
db.exec(`UPDATE attempts SET cache_creation_5m_tokens = ${M}, cache_creation_1h_tokens = ${M}
  WHERE attempt_id = 'u-one/implementer/1'`);
attempt(db, "u-one", 20, null, { role: "reviewer", task: 2, outcome: "changes_requested" });
used(db, "u-one/reviewer/1", "unlisted-model", [10, 0, 0, 0]);
attempt(db, "u-one", 22, null, { k: 2 });
used(db, "u-one/implementer/2", "claude-sonnet-5-6", [0, 0, M, M], 2, 0);
// Starts as the review ends, so it is not rework.
attempt(db, "u-one", 21, null, { k: 3, to: 24, result: "no_report" });
used(db, "u-one/implementer/3", null, [5, 0, 0, 0]);
// Ends at the end of the window.
attempt(db, "u-one", 39, null, { k: 4, to: 40 });
used(db, "u-one/implementer/4", "claude-sonnet-5-6", [M, 0, 0, 0]);
// Its rework began before the window.
event(db, "u-two", 5, { cause: "check" }, "merge_failed");
attempt(db, "u-two", 11, null);
used(db, "u-two/implementer/1", "claude-sonnet-5-6", [0, M, 0, 0]);
const curated = (requestId: string, runId: string, end: number) => addPiRun(db, {
  runId, kind: "curator", requestId, model: "claude-sonnet-5-6",
  tokens: { input: 0, cacheRead: 0, cacheCreation: 0, output: M }, startedAt: at(end - 1), endedAt: at(end),
});
request(db, "u-request", 0, "drafted", "/usage");
curated("u-request", "u-curator", 30);
request(db, "only-request", 0, "drafted", "/asked-only");
curated("only-request", "only-curator", 20);

// Settled orders, in a repository whose commits a test removes. An order of `n` million output tokens costs $10n.
const settled = join(root, "settled");
const inSettled = (...args: string[]) => execFileSync("git", ["-C", settled, "-c", "user.name=test",
  "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8" }).trim();
mkdirSync(settled);
inSettled("init", "-q", "-b", "main");
inSettled("commit", "-q", "--allow-empty", "-m", "landed");
const sha = inSettled("rev-parse", "HEAD");
function spent(slug: string, millions: number) {
  attempt(db, slug, 1, null);
  used(db, `${slug}/implementer/1`, "claude-sonnet-5-6", [0, 0, 0, millions * M]);
}
[1, 2, 3, 4, 6, 6, 7, 8, 9, 10].forEach((millions, index) => {
  const slug = `s-${String(index + 1).padStart(2, "0")}`;
  order(db, slug, { repo: settled, merged: [sha, 11 + index] });
  spent(slug, millions);
  // The first changed no line, and the second landed before lines were counted.
  if (index !== 1) {
    db.prepare(`INSERT INTO default_landings (order_id, attempt_id, target, commit_sha, changed_lines)
      VALUES (?, 'a', 'main', ?, ?)`).run(`t/${slug}`, sha, index ? 100 : 0);
  }
});
request(db, "s-request", 0, "handed_in", settled);
link(db, "s-03", "s-request");
addPiRun(db, {
  runId: "s-curator", kind: "curator", requestId: "s-request", model: "claude-sonnet-5-6",
  tokens: { input: 0, cacheRead: 0, cacheCreation: 0, output: 0 }, startedAt: at(0), endedAt: at(1),
});
order(db, "s-cancelled", { repo: settled, state: "cancelled", updated: 30 });
spent("s-cancelled", 2);
// Cancelled at a time that the records cannot tell.
order(db, "s-unsure", { repo: settled, state: "cancelled", updated: 150 });
attempt(db, "s-unsure", 10, null, { result: "stopped", stoppedBy: "cancel" });
order(db, "s-open", { repo: settled });
spent("s-open", 50);

// Landed groups that are wholly, partly and not priced, each of 100 lines.
for (const [slug, minute] of [["p-full", 11], ["p-part", 12], ["p-none", 13]] as const) {
  order(db, slug, { repo: "/partly", merged: ["x", minute] });
  db.prepare(`INSERT INTO default_landings (order_id, attempt_id, target, commit_sha, changed_lines)
    VALUES (?, 'a', 'main', 'x', 100)`).run(`t/${slug}`);
}
spent("p-full", 1);
spent("p-part", 2);
attempt(db, "p-part", 3, null, { role: "reviewer", task: 2 });
used(db, "p-part/reviewer/1", "unlisted-model", [0, 0, 0, 0]);
attempt(db, "p-none", 1, null);
used(db, "p-none/implementer/1", null, [11, 0, 0, 0]);

// One run of each kind, for a test that copies the database.
request(db, "copied", 0, "handed_in", "/copied");
order(db, "copied", { repo: "/copied", merged: ["x", 30] });
link(db, "copied", "copied");
spent("copied", 1);
curated("copied", "copied-curator", 20);
addPiRun(db, {
  runId: "copied-foreman", kind: "foreman", orderId: "t/copied", model: "claude-sonnet-5-6",
  tokens: { input: 0, cacheRead: 0, cacheCreation: 0, output: M }, startedAt: at(21), endedAt: at(22),
});

// A standalone order, a one-order feature, a sliced feature and a cancelled one, in `/identity`.
const titled = (slug: string, title: string) =>
  db.prepare("UPDATE orders SET title = ? WHERE order_id = ?").run(title, `t/${slug}`);
function sliced(id: string, title: string, f: Fixture) {
  request(db, id, 0, "handed_in", "/identity");
  order(db, `${id}-slice`, { ...f, repo: "/identity", merged: f.merged && ["x", 20] });
  order(db, `${id}-land`, { ...f, repo: "/identity" });
  db.prepare(
    `INSERT INTO features (request_id, repo, title, target, brief, created_at, landing_order_id)
     VALUES (?, '/identity', ?, ?, '{}', ?, ?)`,
  ).run(id, title, `churn-feature/${id}`, at(0), `t/${id}-land`);
  db.prepare("INSERT INTO feature_slices (order_id, feature_id, slice_id) VALUES (?, ?, 's')").run(`t/${id}-slice`, id);
  link(db, `${id}-slice`, id);
  spent(`${id}-slice`, 1);
  spent(`${id}-land`, 1);
}
order(db, "i-solo", { repo: "/identity", merged: ["x", 30] });
titled("i-solo", "Solo title");
spent("i-solo", 1);
request(db, "i-one", 0, "handed_in", "/identity");
order(db, "i-whole", { repo: "/identity", merged: ["x", 30] });
titled("i-whole", "One-order title");
db.prepare("INSERT INTO one_order_features (order_id, request_id, reviewer, verifier) VALUES ('t/i-whole', 'i-one', 'r', 'v')")
  .run();
spent("i-whole", 1);
sliced("i-sliced", "Sliced title", { merged: ["x", 30] });
sliced("i-gone", "Cancelled title", { state: "cancelled", updated: 30 });

// Cache lifetimes by role in `/lifetimes`, over minutes 10 to 40.
order(db, "lifetimes", { repo: "/lifetimes" });
/** One run of a role, and the cache creation recorded for each lifetime; without `tokens`, nothing is recorded. */
function cached(role: string, task: number, k: number, to: number, tokens?: Tokens,
  five: number | null = null, hour: number | null = null) {
  attempt(db, "lifetimes", to - 1, null, { role, task, k, to });
  if (!tokens) return;
  const id = `lifetimes/${role}/${k}`;
  used(db, id, "claude-sonnet-5-6", tokens);
  db.prepare("UPDATE attempts SET cache_creation_5m_tokens = ?, cache_creation_1h_tokens = ? WHERE attempt_id = ?")
    .run(five, hour, id);
}
cached("planner", 1, 1, 11, [1, 2, 300, 3], 300, 0);
cached("planner", 1, 2, 12, [1, 2, 200, 3], 200, 0);
cached("planner", 1, 3, 50, [M, M, M, M], 0, M);
cached("reviewer", 2, 1, 13, [1, 2, 100, 3], 60, 40);
cached("reviewer", 2, 2, 14, [1, 2, 70, 3]);
cached("tester-fixer", 3, 1, 15, [1, 2, 80, 3], 80);
cached("architect", 4, 1, 16);

// Writes against the declared lifetime in `/wrong-lifetimes`, over minutes 10 to 40.
order(db, "wrong-lifetimes", { repo: "/wrong-lifetimes" });
([
  ["implementer", "5m", 100, 60, 40], ["implementer", "5m", 100, 0, 30], ["implementer", "5m", 100, 100, 0],
  // Ends after the window.
  ["implementer", "5m", 100, 0, 100, 50],
  ["tester-fixer", "1h", 80, 50, 30], ["reviewer", "5m", 100, null, null], ["planner", null, 100, 0, 100],
] as const).forEach(([role, lifetime, total, five, hour, end], index) => {
  const id = `wrong-lifetimes/${role}/${index + 1}`;
  const to = end ?? 11 + index;
  attempt(db, "wrong-lifetimes", to - 1, null, { role, task: index + 1, k: index + 1, to });
  used(db, id, "claude-sonnet-5-6", [0, 0, total, 0]);
  db.prepare(`UPDATE attempts SET prompt_cache_ttl = ?, cache_creation_5m_tokens = ?, cache_creation_1h_tokens = ?
    WHERE attempt_id = ?`).run(lifetime, five, hour, id);
});

// Attempts split by model in `/split`, and attempts whose tokens are complete, a lower bound or neither in `/bounds`.
const part = (model: string, input: number) =>
  ({ model, tokens: { input, cacheRead: 0, cacheCreation: 0, output: 0 } });
function measured(slug: string, k: number, model: string | null, input: number, lowerBound: number | null,
  parts: ReturnType<typeof part>[] | null = null) {
  attempt(db, slug, 10 + k, null, { task: k, k });
  const id = `${slug}/implementer/${k}`;
  used(db, id, model, [input, 0, 0, 0]);
  db.prepare("UPDATE attempts SET tokens_lower_bound = ?, model_parts = ? WHERE attempt_id = ?")
    .run(lowerBound, parts && JSON.stringify(parts), id);
}
for (const slug of ["priced", "unpriced", "unsplit"]) order(db, slug, { repo: "/split" });
measured("priced", 1, "main", 3 * M, 0, [part("main", 2 * M), part("helper", M)]);
measured("unpriced", 1, "main", 2 * M, 0, [part("main", M), part("unlisted", M)]);
measured("unsplit", 1, null, 7, 0);
order(db, "bounds", { repo: "/bounds", merged: ["x", 30] });
measured("bounds", 1, "main", M, 1);
measured("bounds", 2, "main", M, 0);
measured("bounds", 3, "main", M, null);

// Recorded, restored and inferred models in `/restored`, with known, mixed and unknown cache lifetimes.
order(db, "restored", { repo: "/restored" });
([
  // Known lifetimes of a recorded model, and mixed ones of a restored and of a run that names no harness.
  ["claude-code", null, M, M], ["claude-code", "restored", M, null], ["claude-code", "inferred", null, null],
  [null, "restored", null, null],
] as const).forEach(([harness, source, five, hour], index) => {
  const id = `restored/implementer/${index + 1}`;
  attempt(db, "restored", 10 + index, null, { task: index + 1, k: index + 1 });
  used(db, id, "claude-sonnet-5-6", [0, 0, 2 * M, 0]);
  db.prepare(`UPDATE attempts SET harness = ?, model_source = ?, cache_creation_5m_tokens = ?,
    cache_creation_1h_tokens = ? WHERE attempt_id = ?`).run(harness, source, five, hour, id);
});

// A repository that lacks the commit that its landing names, for a test that watches what Git is asked.
const bare = join(root, "bare");
mkdirSync(bare);
execFileSync("git", ["-C", bare, "init", "-q", "-b", "main"]);
const missing = "0".repeat(40);
order(db, "missing", { repo: bare, merged: [missing, 10] });
stored(db, "missing", missing, 9, false);
db.close();

const run = (args: string[], cwd = repo, extra: Record<string, string> = {}) =>
  spawnSync(process.execPath, [cli, ...args], { cwd, env: { ...env, ...extra }, encoding: "utf8" });
const churn = (args: string[], cwd?: string, extra?: Record<string, string>) => run(["report", ...args], cwd, extra);
function reportJson(args: string[], cwd?: string, extra?: Record<string, string>) {
  const result = churn([...args, "--json"], cwd, extra);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

const summary = (landed: number | null, openNow: number, changedLines: number | null, median: number | null,
  p90: number | null, cancelled: number | null = 0) =>
  ({ output: { landed, cancelled, openNow, changedLines }, leadTime: { medianSeconds: median, p90Seconds: p90 } });
/** A summary without the measures that have their own tests. */
const basic = ({
  timeShares, firstPassYield, firstPassUnknownGroups, restoredFirstPassGroups, restoredChangedLinesGroups, rework,
  ownerBlocks, ...rest
}: Record<string, unknown>) => rest;
/** The yield, the landings with no known result, and those with a restored result and restored lines. */
type Passes = [number | null, number, number, number];
const passes = (found: ReturnType<typeof full>): Passes =>
  [found.firstPassYield, found.firstPassUnknownGroups, found.restoredFirstPassGroups, found.restoredChangedLinesGroups];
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
  for (const fixturePath of ["/direct", "/failed", "/pending", "/early"]) {
    const { timeShares, rework } = full(fixturePath);
    assert.equal(timeShares.waitingForOwner, null, fixturePath);
    assert.equal(timeShares.mergeGate, null, fixturePath);
    assert.deepEqual(rework.reviewChangesByOrder, [{ orderId: `t/${fixturePath.slice(1)}`, count: 0 }]);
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
    ["t/clean 0", "t/twice 0", "t/resumed 0", "t/reviewed 2", "t/retried 0", "t/unmerged 0"]);
  assert.equal(all.rework.requiredFindingsByKind, null);
  assert.equal(all.rework.reviewsWithoutRecordedKinds, 2);
  assert.deepEqual(all.rework.mergeFailuresByCause, { conflict: 1, check: 1, review: 1 });
  assert.deepEqual(all.rework.attemptsByResult, { reported: 7, stopped: 1, no_report: 1 });
  assert.deepEqual(all.rework.abnormalAttemptsByResult, { stopped: 1, no_report: 1 });
  // What happened at the start of the window counts, and what happened at its end does not.
  const edge = full("/yield", 31, 70).rework;
  assert.deepEqual(edge.mergeFailuresByCause, { conflict: 1, check: 1 });
  assert.deepEqual(edge.attemptsByResult, { no_report: 1, reported: 1 });
  assert.deepEqual(full("/yield", 70, 71).rework.mergeFailuresByCause, { review: 1 });
});

test("required findings are counted by kind, in every review of the window that did not approve", () => {
  const found = reportOf("/kinds", ms(0), ms(100));
  const counted = ({ rework }: typeof found.overall) =>
    [rework.requiredFindingsByKind, rework.reviewsWithoutRecordedKinds];
  assert.deepEqual(counted(found.overall),
    [{ "missing-test": 2, "wrong-behavior": 1, "outside-plan": 1, "weakened-check": 1 }, 2]);
  assert.deepEqual(found.lanes.map((lane) => [lane.lane, ...counted(lane)]), [
    ["a", { "missing-test": 2, "wrong-behavior": 1 }, 0],
    ["b", { "outside-plan": 1 }, 1],
    ["c", null, 1],
    ["d", {}, 0],
    ["e", { "weakened-check": 1 }, 0],
  ]);
  assert.deepEqual(counted(full("/kinds", 21, 31)), [{ "missing-test": 1 }, 0]);
  const [, , , c, d] = reportText(found).split(/^(?=Lane )/m);
  assert.match(c!, /requiredFindingsByKind: not recorded\n/);
  assert.match(d!, /requiredFindingsByKind: none\n/);
  assert.deepEqual(found.overall.rework.reviewChangesByOrder, [{ orderId: "t/kinds-landed", count: 1 }]);
  assert.equal(found.overall.firstPassYield, 0);
});

/** `found` with its numbers to nine places: the report does not round dollars. */
const nine = (found: unknown) => JSON.parse(JSON.stringify(found),
  (_, value) => (typeof value === "number" && !Number.isInteger(value) ? Number(value.toFixed(9)) : value));
const windowOf = (of: string, from = 10, to = 40) => nine(reportOf(of, ms(from), ms(to)).usage.window);
const tokens = (input: number, cacheRead: number, cacheCreation: number, output: number) =>
  ({ input, cacheRead, cacheCreation, output });

test("the window prices the runs that ended in it, by role and model", () => {
  const found = windowOf("/usage");
  const { byRole, byModel, withoutModel, failedAttempts, rework, byHarness, ...all } = found;
  assert.ok(byHarness.unclassified);
  assert.deepEqual(all, {
    runs: 6,
    tokens: tokens(M + 15, M, 3 * M, 2 * M),
    listPriceUsd: 31.1,
    listPriceUsdByKind: tokens(2, 0.1, 9, 20),
    partial: true,
    unpricedRuns: 2,
    missingTokenRuns: 0,
    lowerBoundRuns: 0,
    missingModelRuns: 1,
    fiveMinuteRateRuns: 1,
    oneHourRateRuns: 0,
    recordedModelRuns: 4,
    restoredModelRuns: 0,
    inferredModelRuns: 0,
    missingPriceModels: ["unlisted-model"],
    ordersLanded: 1,
    restoredLandingTimes: 0,
    listPriceUsdPerLanding: 31.1,
  });
  assert.deepEqual(Object.keys(byRole), ["curator", "implementer", "reviewer"]);
  const { refusedCalls, missingRefusalRuns, perRun, runs } = byRole.implementer;
  assert.deepEqual({ runs, refusedCalls, missingRefusalRuns, perRun }, {
    runs: 4,
    refusedCalls: 2,
    missingRefusalRuns: 2,
    perRun: {
      cacheCreation: 750_000, cacheRead: 250_000, modelCalls: 3, refusedCalls: 1, listPriceUsd: 7.033333333,
      partial: true, unpricedRuns: 1,
    },
  });
  assert.deepEqual([byRole.reviewer.listPriceUsd, byRole.reviewer.perRun.listPriceUsd], [null, null]);
  assert.deepEqual(Object.entries(byModel).map(([model, some]: [string, any]) => [model, some.runs, some.listPriceUsd]),
    [["claude-sonnet-5-6", 4, 31.1], ["unlisted-model", 1, null]]);
  assert.deepEqual([withoutModel.runs, failedAttempts.runs, failedAttempts.tokens], [1, 1, tokens(5, 0, 0, 0)]);
  // The second implementer of `u-one`, and the one of `u-two`.
  assert.deepEqual([rework.runs, rework.listPriceUsd], [2, 12.6]);
});

test("a role's tokens show the cache lifetimes only where every run recorded them", () => {
  const { byRole, byModel, tokens: all } = windowOf("/lifetimes");
  const role = (input: number, cacheRead: number, cacheCreation: number, cacheCreation5m: number | null,
    cacheCreation1h: number | null, output: number) =>
    ({ input, cacheRead, cacheCreation, cacheCreation5m, cacheCreation1h, output });
  assert.deepEqual(Object.entries(byRole).map(([name, some]: [string, any]) => [name, some.tokens]), [
    ["architect", null],
    ["planner", role(2, 4, 500, 500, 0, 6)],
    ["reviewer", role(2, 4, 170, null, null, 6)],
    ["tester-fixer", role(1, 2, 80, 80, null, 3)],
  ]);
  assert.deepEqual(Object.keys(byRole.planner.tokens), Object.keys(role(0, 0, 0, 0, 0, 0)));
  const kinds = ["input", "cacheRead", "cacheCreation", "output"];
  assert.deepEqual(Object.keys(all), kinds);
  assert.deepEqual(Object.keys(byModel["claude-sonnet-5-6"].tokens), kinds);
  const text = reportText(reportOf("/lifetimes", ms(10), ms(40)));
  const lines = (name: string, five: string, hour: string) => new RegExp(
    `^      ${name}:\n        runs: \\d\n        tokens:\n(          .*\n){3}` +
    `          cacheCreation5m: ${five}\n          cacheCreation1h: ${hour}\n`, "m");
  assert.match(text, lines("planner", "500", "0"));
  assert.match(text, lines("reviewer", "not recorded", "not recorded"));
  assert.match(text, lines("tester-fixer", "80", "not recorded"));
  assert.match(text, /^      architect:\n        runs: 1\n        tokens: not recorded$/m);
});

test("a role counts the runs and tokens written at the wrong lifetime, in JSON and text", () => {
  const found = reportOf("/wrong-lifetimes", ms(10), ms(40));
  const expected = [["implementer", 2, 70], ["planner", 0, 0], ["reviewer", 0, 0], ["tester-fixer", 1, 50]] as const;
  assert.deepEqual(
    Object.entries(found.usage.window.byRole).map(([name, some]: [string, any]) =>
      [name, some.wrongLifetimeRuns, some.wrongLifetimeTokens]),
    expected,
  );
  const text = reportText(found);
  for (const [name, runs, tokens] of expected) {
    assert.match(text, new RegExp(
      `^      ${name}:\n(        .*\n)+?        wrongLifetimeRuns: ${runs}\n        wrongLifetimeTokens: ${tokens}\n`, "m"));
  }
});

/** A card whose dollars per million input tokens are these. */
const inputCard = (rates: Record<string, number>) => ({
  path: "card",
  models: Object.fromEntries(Object.entries(rates).map(([model, rate]) => [model, { input_cost_per_token: rate / M }])),
});
const twoModels = inputCard({ main: 2, helper: 1 });

test("a split attempt is priced by its parts, and counts once in each of its models", () => {
  const found = reportOf("/split", ms(10), ms(40), twoModels);
  const { byModel, withoutModel, ...all } = nine(found.usage.window);
  assert.deepEqual(
    [all.runs, all.tokens, all.listPriceUsd, all.partial, all.unpricedRuns, all.missingModelRuns, all.missingPriceModels],
    [3, tokens(5 * M + 7, 0, 0, 0), 5, true, 2, 1, ["unlisted"]],
  );
  const each = ({ runs, tokens: used, listPriceUsd }: any) => [runs, used.input, listPriceUsd];
  assert.deepEqual(Object.entries(byModel).map(([model, some]) => [model, ...each(some)]), [
    ["helper", 1, M, 1], ["main", 2, 3 * M, 6], ["unlisted", 1, M, null],
  ]);
  assert.deepEqual(each(withoutModel), [1, 7, null]);
  const text = reportText(found);
  assert.match(text, /^    listPriceUsd: \$5\.00 \(partial: 2 runs without a price\)$/m);
  assert.match(text, /^  basis: .*helpers and subagents included.*`lowerBoundRuns` counts.*Lead runs are not counted\.$/m);
  assert.match(text, /^    missingPriceModels: unlisted$/m);
  assert.match(text, /^      main:\n        runs: 2$/m);
});

test("attempts whose tokens are only a lower bound are counted, and leave no figure partial", () => {
  const found = reportOf("/bounds", ms(0), ms(100), twoModels);
  const { window, settledOrders: { landed, mostExpensive } } = nine(found.usage);
  assert.deepEqual(
    [window.runs, window.listPriceUsd, window.partial, window.missingTokenRuns, window.lowerBoundRuns],
    [3, 6, false, 0, 1],
  );
  assert.deepEqual([landed.lowerBoundRuns, mostExpensive[0].lowerBoundRuns], [1, 1]);
  assert.match(reportText(found), /^    lowerBoundRuns: 1$/m);
});

test("restored and inferred models and assumed cache lifetimes are counted, in JSON and text", () => {
  const found = reportOf("/restored", ms(0), ms(100));
  const window: any = nine(found.usage.window);
  // 6.5 of known lifetimes, 6.5 and 8 of Claude Code, and 5 at the 5-minute rate.
  assert.deepEqual(
    [window.runs, window.listPriceUsd, window.recordedModelRuns, window.restoredModelRuns, window.inferredModelRuns,
      window.oneHourRateRuns, window.fiveMinuteRateRuns],
    [4, 26, 1, 2, 1, 2, 1],
  );
  const text = reportText(found);
  for (const line of ["oneHourRateRuns: 2", "recordedModelRuns: 1", "restoredModelRuns: 2", "inferredModelRuns: 1"]) {
    assert.match(text, new RegExp(`^    ${line}$`, "m"));
  }
  assert.match(text, /^  basis: .*`restoredModelRuns`.*`oneHourRateRuns`.*Lead runs are not counted\.$/m);
});

test("a repository with only requests has its curator runs, and no price per landing", () => {
  const { runs, listPriceUsd, ordersLanded, listPriceUsdPerLanding, rework } = windowOf("/asked-only");
  assert.deepEqual([runs, listPriceUsd, ordersLanded, listPriceUsdPerLanding, rework.runs], [1, 10, 0, null, 0]);
});

test("landing cohorts price lifetime worker attempts and include undated landings", () => {
  const found = reportOf("/partly", ms(0), ms(100));
  const cohort = found.usage.window.byHarness.unclassified!;
  assert.equal(cohort.ordersLanded, 3);
  assert.equal(cohort.listPriceUsdPerLanding, 15);
  assert.equal(cohort.partialPriceLandings, 1);
  assert.equal(cohort.unpricedLandings, 1);
  assert.equal(found.usage.settledOrders.landingsByHarness.unclassified!.length, 3);
  const undated = reportOf("/undated", ms(0), ms(100)).usage.window.byHarness.unclassified!;
  assert.equal(undated.ordersLanded, null);
  assert.equal(undated.listPriceUsdPerLanding, null);
  assert.equal(undated.undatedGroups, 1);
});

test("harness comparisons include retries, lifetime cost, first pass and previous windows", () => {
  const db = openDb(database);
  for (const [slug, minute] of [["hc-claude", 30], ["hc-codex", 20], ["hc-codex-two", 35],
    ["hc-previous", 15], ["hc-empty", 25]] as const) {
    order(db, slug, { repo: "/harness-cohorts", merged: ["x", minute] });
  }
  order(db, "hc-unlanded", { repo: "/harness-cohorts" });
  attempt(db, "hc-claude", 2, null, { to: 5 });
  attempt(db, "hc-claude", 11, null, { to: 12, k: 2, result: "no_report" });
  attempt(db, "hc-claude", 12, null, { to: 13, k: 3, result: "not_started" });
  attempt(db, "hc-codex", 10, null, { to: 20 });
  attempt(db, "hc-codex-two", 21, null, { to: 22 });
  attempt(db, "hc-codex-two", 23, null, { to: 24, k: 2 });
  attempt(db, "hc-previous", 2, null, { to: 4 });
  attempt(db, "hc-unlanded", 5, null, { to: 6 });
  stored(db, "hc-claude", "x", 1, false);
  stored(db, "hc-codex", "x", 1, true);
  stored(db, "hc-codex-two", "x", 1, false);
  stored(db, "hc-previous", "x", 1, true);
  db.exec(`UPDATE attempts SET harness = 'claude-code', model = 'main', input_tokens = 1000000,
    cache_read_tokens = 0, cache_creation_tokens = 0, output_tokens = 0, refused_calls = 0
    WHERE attempt_id = 'hc-claude/implementer/1';
    UPDATE attempts SET harness = 'claude-code' WHERE attempt_id = 'hc-claude/implementer/2';
    UPDATE attempts SET harness = 'codex', model = 'main', input_tokens = 1000000,
    cache_read_tokens = 0, cache_creation_tokens = 0, output_tokens = 0, refused_calls = 2
    WHERE attempt_id = 'hc-codex/implementer/1';
    UPDATE attempts SET harness = 'codex', model = 'main', input_tokens = 2000000,
    cache_read_tokens = 0, cache_creation_tokens = 0, output_tokens = 0 WHERE attempt_id = 'hc-codex-two/implementer/1';
    UPDATE attempts SET harness = 'codex' WHERE attempt_id = 'hc-codex-two/implementer/2';
    UPDATE attempts SET harness = 'codex', model = 'helper', input_tokens = 1000000,
    cache_read_tokens = 0, cache_creation_tokens = 0, output_tokens = 0 WHERE attempt_id = 'hc-previous/implementer/1';
    UPDATE attempts SET harness = 'codex' WHERE attempt_id = 'hc-unlanded/implementer/1'`);
  db.close();
  const found = reportOf("/harness-cohorts", ms(20), ms(40), twoModels, true);
  const claude = found.usage.window.byHarness["claude-code"]!;
  const codex = found.usage.window.byHarness.codex!;
  assert.deepEqual([claude.runs, claude.runsByTask, claude.refusedCalls, claude.missingRefusalRuns],
    [0, {}, null, 0]);
  assert.deepEqual([claude.ordersLanded, claude.firstPassYield, claude.listPriceUsdPerLanding, claude.partialPriceLandings],
    [1, 0, 2, 1]);
  assert.deepEqual([codex.runs, codex.refusedCalls, codex.ordersLanded, codex.firstPassYield, codex.listPriceUsdPerLanding],
    [3, 2, 2, 0.5, 3]);
  assert.equal(found.usage.window.byHarness.unclassified!.ordersLanded, 1);
  const previous = found.previous!.usage.window.byHarness["claude-code"]!;
  assert.deepEqual([previous.runs, previous.refusedCalls, previous.missingRefusalRuns, previous.runsByTask],
    [2, 0, 1, { "t/hc-claude#1": 2 }]);
  const previousCodex = found.previous!.usage.window.byHarness.codex!;
  assert.deepEqual([previousCodex.ordersLanded, previousCodex.firstPassYield, previousCodex.listPriceUsdPerLanding], [1, 1, 1]);
  assert.equal(previousCodex.partial, true);
  const landings = found.usage.settledOrders.landingsByHarness;
  assert.deepEqual(landings["claude-code"]!.map((entry) => entry.listPriceUsd), [2]);
  assert.deepEqual(landings.codex!.map((entry) => entry.listPriceUsd).toSorted(), [2, 4]);
  const text = reportText(found);
  assert.match(text, /listPriceUsdPerLanding: \$2\.00 \(partial: 1 partially priced, 0 unpriced landings\)/);
  assert.match(text, /listPriceUsdPerLanding: \$3\.00 \(partial: 1 partially priced, 0 unpriced landings\)/);
  assert.match(text, /listPriceUsdPerLanding: \$1\.00\n/);
});

test("feature landing cohorts use every worker and unknown harness overrides mixed", () => {
  const db = openDb(database);
  for (const name of ["mixed", "unknown"]) {
    const feature = `cohort-${name}`;
    request(db, feature, 0, "handed_in", "/feature-cohorts");
    for (const [suffix, minute] of [["slice", 15], ["land", 30]] as const) {
      order(db, `${feature}-${suffix}`, { repo: "/feature-cohorts", merged: ["x", minute] });
    }
    db.prepare(`INSERT INTO features (request_id, repo, title, target, brief, created_at, landing_order_id)
      VALUES (?, '/feature-cohorts', ?, ?, '{}', ?, ?)`).run(feature, feature, feature, at(0), `t/${feature}-land`);
    db.prepare("INSERT INTO feature_slices (order_id, feature_id, slice_id) VALUES (?, ?, 'slice')")
      .run(`t/${feature}-slice`, feature);
    attempt(db, `${feature}-slice`, 2, null, { to: 5 });
    attempt(db, `${feature}-land`, 20, null, { to: 22 });
    if (name === "unknown") attempt(db, `${feature}-land`, 23, null, { to: 24, k: 2 });
    if (name === "mixed") restoredValue(db, `${feature}-land`, "x", "first_pass", 1);
    stored(db, `${feature}-land`, "x", 1, name === "mixed" ? false : null);
    db.prepare(`UPDATE attempts SET harness = 'claude-code', model = 'main', input_tokens = 1000000,
      cache_read_tokens = 0, cache_creation_tokens = 0, output_tokens = 0 WHERE attempt_id = ?`)
      .run(`${feature}-slice/implementer/1`);
    db.prepare(`UPDATE attempts SET harness = 'codex', model = 'main', input_tokens = 1000000,
      cache_read_tokens = 0, cache_creation_tokens = 0, output_tokens = 0 WHERE attempt_id = ?`)
      .run(`${feature}-land/implementer/1`);
  }
  db.close();
  const found = reportOf("/feature-cohorts", ms(10), ms(40), twoModels, true);
  const { mixed, unclassified, codex } = found.usage.window.byHarness;
  assert.deepEqual([mixed!.ordersLanded, mixed!.firstPassYield, mixed!.listPriceUsdPerLanding], [1, 0, 4]);
  assert.ok(!("runs" in mixed!));
  assert.deepEqual([unclassified!.ordersLanded, unclassified!.firstPassYield, unclassified!.firstPassUnknownGroups,
    unclassified!.listPriceUsdPerLanding, unclassified!.partialPriceLandings], [1, null, 1, 4, 1]);
  assert.deepEqual([codex!.runs, codex!.ordersLanded, codex!.runsByTask],
    [2, 0, { "t/cohort-mixed-land#1": 1, "t/cohort-unknown-land#1": 1 }]);
  const entries = found.usage.settledOrders.landingsByHarness;
  assert.deepEqual([entries.mixed![0]!.id, entries.mixed![0]!.listPriceUsd, entries.mixed![0]!.partial],
    ["cohort-mixed", 4, false]);
  assert.deepEqual([entries.unclassified![0]!.id, entries.unclassified![0]!.unpricedRuns], ["cohort-unknown", 1]);
  assert.deepEqual([found.usage.window.listPriceUsd, found.usage.window.listPriceUsdPerLanding], [4, 2]);
  assert.equal(found.previous!.usage.window.byHarness["claude-code"]!.runs, 2);
  assert.match(reportText(found), /mixed:\n\s+ordersLanded: 1\n\s+firstPassYield: 0/);
});

test("the usage text rounds dollars and labels partial figures", () => {
  const text = reportText(reportOf("/usage", ms(10), ms(40)));
  assert.match(text, /^to: .*\n\nUsage\n  basis: .*not a bill.*\n  window:\n    runs: 6\n/m);
  assert.match(text, /^    listPriceUsd: \$31\.10 \(partial: 2 runs without a price\)$/m);
  assert.match(text, /^    listPriceUsdByKind: \(partial: 2 runs without a price\)\n      input: \$2\.00\n      cacheRead: \$0\.1000$/m);
  assert.match(text, /^    listPriceUsdPerLanding: \$31\.10 \(partial: 2 runs without a price\)$/m);
  assert.match(text, /^    missingPriceModels: unlisted-model$/m);
  // The average of a role, under its `perRun`.
  assert.match(text, /^          listPriceUsd: \$7\.03 \(partial: 1 run without a price\)$/m);
  assert.ok(text.indexOf("\nUsage\n") < text.indexOf("\nProject\n"));
});

const settledOrders = () => reportOf(settled, ms(0), ms(100)).usage.settledOrders;

test("settled orders give medians, per-line figures, the unlanded ones and the most expensive", () => {
  const { undatedGroups, orders, landed, withoutLanding, mostExpensive } = nine(settledOrders());
  assert.equal(undatedGroups, 1);
  assert.deepEqual(orders.map(({ id }: { id: string }) => id),
    ["t/s-01", "t/s-02", "t/s-03", "t/s-04", "t/s-05", "t/s-06", "t/s-07", "t/s-08", "t/s-09", "t/s-10", "t/s-cancelled"]
      .toSorted());
  const zero = { median: 0, p90: 0 };
  assert.deepEqual(landed, {
    groups: 10,
    listPriceUsd: { median: 60, p90: 90 },
    tokens: { input: zero, cacheRead: zero, cacheCreation: zero, output: { median: 6 * M, p90: 9 * M } },
    listPriceUsdPerChangedLine: 530 / 800,
    tokensPerChangedLine: { input: 0, cacheRead: 0, cacheCreation: 0, output: (53 * M) / 800 },
    missingLineGroups: 1,
    partial: false,
    unpricedRuns: 0,
    missingTokenRuns: 0,
    lowerBoundRuns: 0,
  });
  assert.deepEqual([withoutLanding.groups, withoutLanding.runs, withoutLanding.listPriceUsd], [1, 1, 20]);
  assert.deepEqual(mostExpensive.map((m: any) => [m.id, m.listPriceUsd, m.runs, m.changedLines]), [
    ["t/s-10", 100, 1, 100], ["t/s-09", 90, 1, 100], ["t/s-08", 80, 1, 100], ["t/s-07", 70, 1, 100],
    ["t/s-05", 60, 1, 100],
  ]);
});

test("a landed group with no priced run is in no dollar figure, and one priced in part makes them partial", () => {
  const found = reportOf("/partly", ms(0), ms(100));
  const { landed, mostExpensive } = nine(found.usage.settledOrders);
  const zero = { median: 0, p90: 0 };
  assert.deepEqual(landed, {
    groups: 3,
    listPriceUsd: { median: 15, p90: 20 },
    tokens: { input: { median: 0, p90: 11 }, cacheRead: zero, cacheCreation: zero, output: { median: M, p90: 2 * M } },
    listPriceUsdPerChangedLine: 0.15,
    tokensPerChangedLine: { input: 0.036666667, cacheRead: 0, cacheCreation: 0, output: 10_000 },
    missingLineGroups: 0,
    partial: true,
    unpricedRuns: 2,
    missingTokenRuns: 0,
    lowerBoundRuns: 0,
  });
  assert.deepEqual(mostExpensive.map((m: any) => [m.id, m.listPriceUsd, m.partial, m.unpricedRuns]),
    [["t/p-part", 20, true, 1], ["t/p-full", 10, false, 0]]);
  // Averages are rounded in the text only.
  assert.match(reportText(found), /^      tokensPerChangedLine:\n        input: 0\.04$/m);
});

test("records that a killed move left in two databases count once", (t) => {
  const usage = () => reportOf("/copied", ms(0), ms(100)).usage;
  const before = usage();
  assert.deepEqual([before.window.runs, nine(before.window.listPriceUsd)], [3, 30]);
  assert.equal(before.settledOrders.landingsByHarness.unclassified![0]!.listPriceUsd, 10);
  assert.equal(before.window.byHarness.unclassified!.listPriceUsdPerLanding, 10);
  const dir = join(root, "state/projects/copy");
  mkdirSync(dir);
  t.after(() => rmSync(dir, { recursive: true }));
  const copy = join(dir, "churn.sqlite");
  copyFileSync(database, copy);
  assert.deepEqual(usage(), before);
  // The copy is read: a run that only it holds counts.
  const other = openDb(copy);
  addPiRun(other, { runId: "copy-only", kind: "curator", requestId: "copied", startedAt: at(1), endedAt: at(2) });
  other.close();
  assert.equal(usage().window.runs, 4);
});

test("a settled order's figures are those of its lifetime in timing", () => {
  for (const { id, title, orderId, landed, changedLines, ...summary } of settledOrders().orders) {
    const result = run(["timing", id, "--json"]);
    assert.equal(result.status, 0, result.stderr);
    const [timing] = JSON.parse(result.stdout).timings;
    assert.deepEqual(summary, timing.lifetime, id);
    assert.equal(title, timing.title, id);
  }
});

test("each settled row has its group's title and an order that names it, never a request", () => {
  const { orders, mostExpensive } = reportOf("/identity", ms(0), ms(100)).usage.settledOrders;
  const named = (rows: { id: string; title: string; orderId: string }[]) =>
    rows.map(({ id, title, orderId }) => [id, title, orderId]).toSorted();
  const expected = [
    ["i-gone", "Cancelled title", "t/i-gone-land"],
    ["i-one", "One-order title", "t/i-whole"],
    ["i-sliced", "Sliced title", "t/i-sliced-land"],
    ["t/i-solo", "Solo title", "t/i-solo"],
  ];
  assert.deepEqual(named(orders), expected);
  assert.deepEqual(named(mostExpensive), expected);
  for (const [id, title, orderId] of expected) {
    const result = run(["timing", orderId!, "--json"]);
    assert.equal(result.status, 0, result.stderr);
    const [timing] = JSON.parse(result.stdout).timings;
    assert.deepEqual([timing.id, timing.title], [id, title]);
  }
});

test("the previous window has the usage of the window of the same length before", () => {
  const found = reportOf("/usage", ms(30), ms(50), undefined, true);
  const before = reportOf("/usage", ms(10), ms(30));
  assert.deepEqual(found.previous, { from: before.from, to: before.to, usage: { window: before.usage.window } });
  // The landing and the curator run at minute 30 are only in the current window.
  const counted = ({ ordersLanded, byRole }: typeof before.usage.window) =>
    [ordersLanded, (byRole as Record<string, { runs: number }>).curator?.runs ?? 0];
  assert.deepEqual(counted(found.usage.window), [1, 1]);
  assert.deepEqual(counted(found.previous!.usage.window), [0, 0]);
  // An undated landing that may be in the window before leaves its count unknown.
  assert.equal(reportOf("/undated", ms(30), ms(50), undefined, true).previous!.usage.window.ordersLanded, null);
});

test("the command adds the previous window only when asked", () => {
  const found = reportJson(["--days", "3", "--previous"]);
  assert.equal(found.previous.to, found.from);
  for (const { from, to } of [found, found.previous]) assert.equal(Date.parse(to) - Date.parse(from), 3 * 86_400_000);
  const printed = churn(["--previous"]);
  assert.equal(printed.status, 0, printed.stderr);
  const blocks = printed.stdout.split("\n\n");
  const titles = blocks.map((block) => block.split("\n", 1)[0]!);
  const before = titles.indexOf("Previous window");
  assert.equal(titles[1], "Usage");
  assert.match(blocks[1]!, /\n  settledOrders:(\n    .*)+$/);
  assert.deepEqual(titles.slice(2, before), ["Waste flags", "Driver"].filter((title) => titles.includes(title)));
  const window = /^Previous window\n  from: (\S+)\n  to: (\S+)\n  window:(\n    .*)+$/.exec(blocks[before]!);
  assert.ok(window, printed.stdout);
  const [, from, to] = window;
  assert.equal(Date.parse(to!) - Date.parse(from!), 7 * 86_400_000);
  assert.ok(blocks[0]!.includes(`\nfrom: ${to}\n`));
  assert.deepEqual(titles.slice(before + 1, before + 3), ["Why the price per landing changed", "Project"]);
  assert.equal("previous" in reportJson([]), false);
  assert.doesNotMatch(churn([]).stdout, /Previous window/);
  assert.match(run(["timing", "--previous"]).stderr, /usage:/);
});

test("usage reads no commit, and writes nothing", () => {
  const before = readFileSync(database);
  const found = reportOf(settled, ms(0), ms(100)).usage;
  rmSync(join(settled, ".git"), { recursive: true });
  assert.deepEqual(reportOf(settled, ms(0), ms(100)).usage, found);
  assert.deepEqual(readFileSync(database), before);
});

test("the usage text lists the settled orders, and labels the partial figures", () => {
  const text = reportText(reportOf("/usage", ms(10), ms(40)));
  assert.match(text, /^  settledOrders:\n    undatedGroups: 0\n    orders:\n      t\/u-one:\n        title: u-one\n        orderId: t\/u-one\n        landed: true\n/m);
  assert.match(text, /^      listPriceUsd: \(partial: 2 runs without a price\)\n        median: \$/m);
});

test("standalone orders and features count once each, by lane", () => {
  const { fullRuns, usage, ...found } = reportOf(repo, ms(0), ms(100));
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
  assert.deepEqual([found.overall, ...found.lanes].map(passes),
    [[0.6667, 1, 1, 1], [1, 0, 0, 1], [0.5, 0, 1, 0], [null, 1, 0, 0]]);
});

test("a report and a timing read the stored metrics, and ask Git for no history or diff", () => {
  const bin = join(root, "shim");
  mkdirSync(bin);
  const log = join(root, "git.log");
  const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  writeFileSync(join(bin, "git"), `#!/bin/sh\necho "$*" >> '${log}'\nexec '${real}' "$@"\n`, { mode: 0o755 });
  const path = { PATH: `${bin}:${env.PATH}` };

  const found = reportJson(["--days", "100000"], bare, path);
  assert.deepEqual([found.overall.output.changedLines, found.overall.firstPassYield], [9, 0]);
  const timed = run(["timing", "--json"], bare, path);
  assert.equal(timed.status, 0, timed.stderr);
  const [timing] = JSON.parse(timed.stdout).timings;
  assert.deepEqual([timing.changedLines, timing.firstPass], [9, false]);

  const asked = readFileSync(log, "utf8");
  assert.ok(asked, "the shim ran");
  assert.doesNotMatch(asked, /(^| )(log|diff|diff-tree|config|merge-base)( |$)/m);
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
  const { timeShares, firstPassYield } = full("/unknown", 0, 100);
  assert.deepEqual(timeShares,
    { workersByRole: { implementer: null }, mergeGate: null, waitingForOwner: null, ...unrecorded });
  // The yield does not need the start.
  assert.equal(firstPassYield, 1);
});

test("p90 is the nearest rank, not the longest lead", () => {
  assert.deepEqual(overall("/tens", 0, 100), summary(10, 0, null, 330, 540));
});

test("an undated landing that may be in the window leaves its scopes without totals", () => {
  const inside = reportOf("/undated", ms(0), ms(100));
  assert.deepEqual(basic(inside.overall), summary(null, 0, null, null, null));
  assert.deepEqual(inside.lanes.map(basic), [
    { lane: null, ...summary(1, 0, null, 1800, 1800) },
    { lane: "docs", ...summary(null, 0, null, null, null) },
  ]);
  assert.deepEqual(overall("/undated", 21, 100), summary(1, 0, null, 1800, 1800));
  const none = { mergeGate: null, waitingForOwner: null, ...unrecorded };
  const some = { workersByRole: { implementer: 0.5 }, mergeGate: 0.3, waitingForOwner: 0, ...unrecorded };
  const measured = [inside.overall, ...inside.lanes, full("/undated", 21, 100)]
    .map(({ timeShares, firstPassYield }) => ({ timeShares, firstPassYield }));
  assert.deepEqual(measured, [
    // The yield is of the dated landings, whatever an undated one may add to the window.
    { timeShares: { workersByRole: { implementer: null }, ...none }, firstPassYield: 1 },
    { timeShares: some, firstPassYield: 1 },
    { timeShares: { workersByRole: {}, ...none }, firstPassYield: null },
    { timeShares: some, firstPassYield: 1 },
  ]);
});

test("a cancellation counts where its time can be told", () => {
  for (const [of, from, to, count] of [["/stopped", 0, 100, 1], ["/stopped", 20, 100, null], ["/stopped", 31, 100, 0],
    ["/dropped", 30, 100, 1], ["/dropped", 0, 30, 0]] as const) {
    assert.equal(output(of, from, to).cancelled, count, `${of} ${from} ${to}`);
  }
});

test("the top kinds of block, the unknown ones, and the age of each present block", () => {
  const blocks = (from = 0, to = 100) => full("/blocks", from, to).ownerBlocks;
  const { topKinds, unknownKindCount, blockedNow } = blocks();
  assert.deepEqual(topKinds.map(({ kind, count }) => `${kind} ${count}`),
    ["foreman_run 2", "owner_gate 2", "fix 1", "grant 1", "merge 1"]);
  // `past` at 20, `again` at 12, `later` and `reopened`.
  assert.equal(unknownKindCount, 4);
  assert.deepEqual(blockedNow.map((b) => `${b.orderId} ${b.kind} ${b.ageSeconds}`), [
    "t/gated owner_gate 5400", "t/again foreman_run 4200", "t/later not_started 5160", "t/reopened null null",
    "t/bare reply null", "t/run foreman_run 4140", "t/grant grant 4080", "t/merge merge 4020", "t/reply reply 3960",
    "t/release release 3900", "t/fix fix 3840",
  ]);
  assert.deepEqual(blocks(10, 30).topKinds, [{ kind: "owner_gate", count: 1 }]);
  assert.equal(blocks(10, 30).unknownKindCount, 4);
  const text = reportText(reportOf("/blocks", ms(0), ms(100)));
  assert.ok(text.includes("      - kind: foreman_run, count: 2\n"), text);
  assert.ok(text.includes("      - orderId: t/gated, kind: owner_gate, ageSeconds: 5400s\n"), text);
  assert.ok(text.includes("      - orderId: t/bare, kind: reply, ageSeconds: not recorded\n"), text);
});

const run_ = (runId: string, asked: number, result: string) => ({
  runId, commit: result === "running" ? null : "c", askedAt: at(asked),
  endedAt: result === "running" ? null : at(asked + 1), result,
});
const fullRuns = [run_("passed", 0, "passed"), run_("failed", 40, "failed"), run_("interrupted", 50, "interrupted"),
  run_("running", 60, "running")];

/** A whole summary of the fixture's repository from minute 0 to 100. */
function expected(output: number[], lead: number, p90: number, share: number, ids: string[], reported: number,
  old: boolean, [firstPassYield, firstPassUnknownGroups, restoredFirstPassGroups, restoredChangedLinesGroups]: Passes) {
  const [landed, openNow, changedLines] = output;
  return {
    output: { landed, cancelled: 0, openNow, changedLines },
    leadTime: { medianSeconds: lead, p90Seconds: p90 },
    timeShares: { workersByRole: { implementer: share }, mergeGate: null, waitingForOwner: null, ...unrecorded },
    firstPassYield, firstPassUnknownGroups, restoredFirstPassGroups, restoredChangedLinesGroups,
    rework: {
      reviewChangesByOrder: ids.map((id) => ({ orderId: `t/${id}`, count: 0 })),
      requiredFindingsByKind: {}, reviewsWithoutRecordedKinds: 0,
      mergeFailuresByCause: {}, attemptsByResult: { reported }, abnormalAttemptsByResult: {},
    },
    ownerBlocks: {
      topKinds: [], unknownKindCount: 0,
      blockedNow: old ? [{ orderId: "t/old", kind: null, ageSeconds: null }] : [],
    },
  };
}

test("the whole report, and its full runs", () => {
  const { usage, ...found } = reportOf(repo, ms(0), ms(100));
  // The fixture's attempts recorded no usage.
  assert.deepEqual([usage.window.runs, usage.window.tokens, usage.window.listPriceUsd], [6, null, null]);
  assert.deepEqual(found, {
    repo,
    from: at(0),
    to: at(100),
    overall: expected([4, 2, 21], 1500, 2400, 0.04, ["solo", "docs", "land", "whole"], 6, true, [0.6667, 1, 1, 1]),
    lanes: [
      { lane: null, ...expected([1, 1, 3], 600, 600, 0.1, ["solo"], 1, false, [1, 0, 0, 1]) },
      { lane: "code", ...expected([2, 0, 13], 2100, 2400, 0.0286, ["land", "whole"], 4, false, [0.5, 0, 1, 0]) },
      { lane: "docs", ...expected([1, 1, 5], 1200, 1200, 0.05, ["docs"], 1, true, [null, 1, 0, 0]) },
    ],
    fullRuns,
  });
  // The start of the window counts, and its end does not.
  assert.deepEqual(reportOf(repo, ms(40), ms(60)).fullRuns.map((r) => r.runId), ["failed", "interrupted"]);
});

/** The text of `expected`, with the same arguments. */
function section(title: string, output: number[], lead: number, p90: number, share: number, ids: string[],
  reported: number, old: boolean, [yielded, unknown, restored, restoredLines]: Passes) {
  const [landed, openNow, changedLines] = output;
  return `
${title}
  output:
    landed: ${landed}
    cancelled: 0
    openNow: ${openNow}
    changedLines: ${changedLines}
  leadTime:
    medianSeconds: ${lead}s
    p90Seconds: ${p90}s
  timeShares:
    workersByRole:
      implementer: ${share}
    mergeGate: not recorded
    waitingForOwner: not recorded
    waitingForWorker: not recorded
    waitingForOrder: not recorded
    held: not recorded
  firstPassYield: ${yielded ?? "not recorded"}
  firstPassUnknownGroups: ${unknown}
  restoredFirstPassGroups: ${restored}
  restoredChangedLinesGroups: ${restoredLines}
  rework:
    reviewChangesByOrder:
${ids.map((id) => `      - orderId: t/${id}, count: 0`).join("\n")}
    requiredFindingsByKind: none
    reviewsWithoutRecordedKinds: 0
    mergeFailuresByCause: none
    attemptsByResult:
      reported: ${reported}
    abnormalAttemptsByResult: none
  ownerBlocks:
    topKinds: none
    unknownKindCount: 0
    blockedNow:${old ? "\n      - orderId: t/old, kind: not recorded, ageSeconds: not recorded" : " none"}
`;
}

test("the text has every value of the report", () => {
  const runs = fullRuns.map((r) => `  - runId: ${r.runId}, commit: ${r.commit ?? "not recorded"}, askedAt: ${
    r.askedAt}, endedAt: ${r.endedAt ?? "not recorded"}, result: ${r.result}`);
  // The usage section has its own tests.
  const printed = reportText(reportOf(repo, ms(0), ms(100))).replace(/\nUsage\n[\s\S]*?\n(?=\nProject\n)/, "");
  assert.equal(printed, [
    `repo: ${repo}\nfrom: ${at(0)}\nto: ${at(100)}\n`,
    section("Project", [4, 2, 21], 1500, 2400, 0.04, ["solo", "docs", "land", "whole"], 6, true, [0.6667, 1, 1, 1]),
    section("no lane", [1, 1, 3], 600, 600, 0.1, ["solo"], 1, false, [1, 0, 0, 1]),
    section("Lane code", [2, 0, 13], 2100, 2400, 0.0286, ["land", "whole"], 4, false, [0.5, 0, 1, 0]),
    section("Lane docs", [1, 1, 5], 1200, 1200, 0.05, ["docs"], 1, true, [null, 1, 0, 0]),
    `\nfullRuns:\n${runs.join("\n")}`,
  ].join(""));
});

test("the command prints the report of its window, as text or JSON, and changes no byte", () => {
  const before = readFileSync(database);
  const found = reportJson(["--days", "100000"]);
  assert.deepEqual(found, reportOf(repo, Date.parse(found.from), Date.parse(found.to)));
  const printed = churn(["--days", "100000"]);
  assert.equal(printed.status, 0, printed.stderr);
  const [from, to] = ["from", "to"].map((name) => Date.parse(printed.stdout.match(new RegExp(`^${name}: (.*)$`, "m"))![1]!));
  assert.equal(printed.stdout, `${reportText(reportOf(repo, from!, to!))}\n`);
  assert.deepEqual(readFileSync(database), before);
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
  const { usage, ...empty } = reportJson([], repo, { CHURN_STATE_DIR: state });
  const nothing = {
    runs: 0, tokens: null, listPriceUsd: null, listPriceUsdByKind: null, partial: false, unpricedRuns: 0,
    missingTokenRuns: 0, lowerBoundRuns: 0, missingModelRuns: 0, fiveMinuteRateRuns: 0, oneHourRateRuns: 0,
    recordedModelRuns: 0, restoredModelRuns: 0, inferredModelRuns: 0, missingPriceModels: [],
  };
  assert.deepEqual(usage.window, {
    ...nothing, ordersLanded: 0, restoredLandingTimes: 0, listPriceUsdPerLanding: null, byRole: {}, byModel: {}, withoutModel: nothing,
    failedAttempts: nothing, rework: nothing, byHarness: {},
  });
  assert.deepEqual(usage.settledOrders, {
    undatedGroups: 0,
    landingsByHarness: {},
    orders: [],
    landed: {
      groups: 0, listPriceUsd: null, tokens: null, listPriceUsdPerChangedLine: null, tokensPerChangedLine: null,
      missingLineGroups: 0, partial: false, unpricedRuns: 0, missingTokenRuns: 0, lowerBoundRuns: 0,
    },
    withoutLanding: { groups: 0, ...nothing },
    mostExpensive: [],
  });
  assert.deepEqual(empty, {
    repo, from: empty.from, to: empty.to,
    overall: {
      ...summary(0, 0, 0, null, null),
      timeShares: { workersByRole: {}, mergeGate: null, waitingForOwner: null, ...unrecorded },
      firstPassYield: null, firstPassUnknownGroups: 0, restoredFirstPassGroups: 0, restoredChangedLinesGroups: 0,
      rework: {
        reviewChangesByOrder: [], requiredFindingsByKind: {}, reviewsWithoutRecordedKinds: 0,
        mergeFailuresByCause: {}, attemptsByResult: {}, abnormalAttemptsByResult: {},
      },
      ownerBlocks: { topKinds: [], unknownKindCount: 0, blockedNow: [] },
    },
    lanes: [],
    fullRuns: [],
  });
  const text = churn([], repo, { CHURN_STATE_DIR: state }).stdout;
  assert.match(text, /^    listPriceUsd: not recorded$/m);
  assert.match(text, /^lanes: none$/m);
  assert.match(text, /^fullRuns: none$/m);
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
