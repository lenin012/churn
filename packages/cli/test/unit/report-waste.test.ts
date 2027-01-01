import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createOrder, openDb } from "../../src/db.ts";
import { reportOf, reportText } from "../../src/report.ts";
import { coldStartsOf, gapFlagsOf, recordedLaunch, transcriptFlagsOf, wasteFlagsOf, wasteText, type ColdStartEvidence, type MeasuredCarry, type MeasuredPrefix } from "../../src/report-waste.ts";
import { transcriptObservations } from "../../src/report-waste-transcripts.ts";

type Attempt = Parameters<typeof wasteFlagsOf>[1][number];
type Order = Parameters<typeof wasteFlagsOf>[0][number];
const card = { path: "test", models: { known: { input_cost_per_token: 1, output_cost_per_token: 2 } } };
const order = { orderId: "factory/order" } as Order;
const attempt = (id: string, day: number, changes: Partial<Attempt> = {}): Attempt => ({
  attemptId: id, orderId: order.orderId, taskId: "task", role: "implementer", result: "failed", outcome: null,
  startedAt: `2026-01-0${day}T00:00:00Z`, endedAt: `2026-01-0${day}T01:00:00Z`, baseCommit: "a", headCommit: "a",
  sessionId: null, resumed: null, inputTokens: 10, outputTokens: 2, cacheReadTokens: 0, cacheCreationTokens: 0,
  cacheCreation5mTokens: null, cacheCreation1hTokens: null, reasoningOutputTokens: null, refusedCalls: null,
  model: "known", modelCalls: null, stoppedBy: null, tokensLowerBound: null, modelParts: null, harness: null,
  modelSource: null, promptCacheTtl: null, ...changes,
});
const from = Date.parse("2026-01-01T00:00:00Z");
const to = Date.parse("2026-01-09T00:00:00Z");

test("inter-task gaps use the union of coverage and the unrounded order share", () => {
  const at = (hour: number) => new Date(from + hour * 3600000).toISOString();
  const open = { ...order, state: "open", createdAt: at(0) } as Order;
  const rows = [attempt("a", 1, { taskId: "a", startedAt: at(1), endedAt: at(2) }),
    attempt("retry", 1, { taskId: "a", startedAt: at(3), endedAt: at(4) }),
    attempt("b", 1, { taskId: "b", role: "reviewer", startedAt: at(8), endedAt: at(9) })];
  const gates = [{ orderId: order.orderId, startedAt: at(5), endedAt: at(6) },
    { orderId: order.orderId, startedAt: at(5.5), endedAt: at(6.5) }];
  const end = from + 10 * 3600000;
  assert.deepEqual(gapFlagsOf([open], rows, gates, from, end), []); // 2.5 / 10 is exactly 25%.
  const flags = gapFlagsOf([open], rows, gates, from, end - 1);
  assert.equal(flags.length, 1);
  assert.equal(flags[0]!.durationSeconds, 9000);
  assert.equal(flags[0]!.taskId, "b");
  assert.equal(flags[0]!.role, "reviewer");
  assert.ok(!("usage" in flags[0]!) && !("listPriceUsd" in flags[0]!));
  assert.match(wasteText(flags).join("\n"), /9000s inter-task idle/);
  assert.deepEqual(JSON.parse(JSON.stringify(flags)), flags);
  assert.equal(gapFlagsOf([open], rows, [], Date.parse(at(8)), end).length, 1);
  assert.equal(gapFlagsOf([open], rows, [], from, Date.parse(at(8))).length, 0);
  const merged = { ...open, state: "merged", mergedAt: at(10) } as Order;
  assert.equal(gapFlagsOf([merged], rows, [], from, to).length, 1);
  assert.deepEqual(gapFlagsOf([{ ...merged, mergedAt: null }], rows, [], from, to), []);
  assert.deepEqual(gapFlagsOf([open], [{ ...rows[0]!, endedAt: null }, ...rows.slice(1)], [], from, end), []);
  assert.deepEqual(gapFlagsOf([{ ...open, state: "cancelled", updatedAt: at(10) } as Order],
    [{ ...rows[0]!, stoppedBy: "cancel" }, ...rows.slice(1)], [], from, to), []);
});

test("handoff share includes gaps outside the window and excludes overlapping attempt work", () => {
  const at = (hour: number) => new Date(from + hour * 3600000).toISOString();
  const open = { ...order, state: "open", createdAt: at(0) } as Order;
  const rows = [attempt("a", 1, { taskId: "a", startedAt: at(0), endedAt: at(1) }),
    attempt("b", 1, { taskId: "b", startedAt: at(5), endedAt: at(6) }),
    attempt("c", 1, { taskId: "c", startedAt: at(10), endedAt: at(11) })];
  const flags = gapFlagsOf([open], rows, [], Date.parse(at(9)), Date.parse(at(20)));
  assert.equal(flags.length, 1);
  assert.equal(flags[0]!.orderShare, 0.4);
  assert.equal(flags[0]!.taskId, "c");
  const overlap = attempt("overlap", 1, { taskId: "other", startedAt: at(0), endedAt: at(7) });
  const covered = gapFlagsOf([open], [overlap, ...rows], [], from, Date.parse(at(11)));
  assert.equal(covered.find((flag) => flag.taskId === "c")!.durationSeconds, 10800);
  assert.equal(covered[0]!.orderShare, 3 / 11);
});

test("reports maximal streaks and their recorded usage and local price", () => {
  const rows = [attempt("1", 1), attempt("2", 2, { tokensLowerBound: 1 }), attempt("3", 3, { headCommit: "b" }),
    attempt("4", 4), attempt("5", 5, { model: "unknown" })];
  const findings = wasteFlagsOf([order], rows, from, to, card);
  assert.equal(findings.length, 2);
  assert.equal(findings[0]!.streakLength, 2);
  assert.equal(findings[0]!.usage.tokens!.input, 20);
  assert.equal(findings[0]!.usage.listPriceUsd, 28);
  assert.equal(findings[0]!.usage.lowerBoundRuns, 1);
  assert.equal(findings[1]!.usage.listPriceUsd, null);
  assert.match(wasteText(findings).join("\n"), /Waste flags/);
  assert.match(wasteText(findings).join("\n"), /factory\/order, task task, role implementer/);
  assert.deepEqual(JSON.parse(JSON.stringify(findings)), findings);
});

test("unknown, unfinished and outside-window attempts break streaks and tasks stay separate", () => {
  const rows = [attempt("1", 1), attempt("2", 2, { headCommit: null }), attempt("3", 3),
    attempt("4", 4, { endedAt: null }), attempt("5", 5), attempt("6", 6, { taskId: "other" }),
    attempt("7", 7, { taskId: "other", inputTokens: null })];
  const findings = wasteFlagsOf([order], rows, Date.parse("2026-01-02T00:00:00Z"), to, card);
  assert.equal(findings.length, 1);
  assert.equal(findings[0]!.taskId, "other");
  assert.equal(findings[0]!.usage.missingTokenRuns, 1);
  assert.equal(findings[0]!.usage.listPriceUsd, null);
  assert.deepEqual(wasteFlagsOf([], rows, from, to, card), []);
  assert.deepEqual(wasteFlagsOf([order], [attempt("a", 1), attempt("b", 2)], from, Date.parse("2026-01-02T01:00:00Z"), card), []);
});

test("report deduplicates state copies, isolates repositories, and leaves usage unchanged", () => {
  const root = mkdtempSync(join(tmpdir(), "churn-report-waste-"));
  const env = { CHURN_STATE_DIR: process.env.CHURN_STATE_DIR, CHURN_CONFIG_DIR: process.env.CHURN_CONFIG_DIR, HC_SESSION: process.env.HC_SESSION };
  Object.assign(process.env, { CHURN_STATE_DIR: join(root, "state"), CHURN_CONFIG_DIR: join(root, "config"), HC_SESSION: "report-waste-test" });
  try {
    const repo = join(root, "repo");
    const other = join(root, "other");
    const path = join(root, "state/projects/a/churn.sqlite");
    const db = openDb(path);
    for (const [slug, repository] of [["mine", repo], ["theirs", other]]) {
      createOrder(db, { factory: "t", repo: repository!, slug: slug!, title: slug!, goal: "g", direct: false, definitionHash: "" });
      db.prepare(`INSERT INTO tasks (task_id, order_id, n, role, brief, state, checks, created_at, updated_at)
        VALUES (?, ?, 1, 'implementer', '', 'waiting', '[]', ?, ?)`).run(`t/${slug}#1`, `t/${slug}`, "2026-01-01", "2026-01-01");
      for (const day of [2, 3]) db.prepare(`INSERT INTO attempts
        (attempt_id, order_id, task_id, starter_pid, run_dir, result, minutes, started_at, ended_at, base_commit, head_commit,
         input_tokens, output_tokens, cache_read_tokens, cache_creation_tokens, model)
        VALUES (?, ?, ?, 1, '/unused', 'no_report', 1, ?, ?, 'a', 'b', 10, 2, 0, 0, 'known')`)
        .run(`${slug}-${day}`, `t/${slug}`, `t/${slug}#1`, `2026-01-0${day}T00:00:00Z`, `2026-01-0${day}T01:00:00Z`);
    }
    db.close();
    const baseline = reportOf(repo, from, to, card, true);
    assert.equal(baseline.wasteFlags, undefined);
    assert.doesNotMatch(reportText(baseline), /\nWaste flags\n/);
    const update = openDb(path);
    update.prepare("UPDATE attempts SET head_commit = 'a'").run();
    update.close();
    const single = reportOf(repo, from, to, card, true);
    const copy = openDb(join(root, "state/projects/copy/churn.sqlite"));
    createOrder(copy, { factory: "t", repo, slug: "mine", title: "mine", goal: "g", direct: false, definitionHash: "" });
    copy.prepare(`INSERT INTO tasks (task_id, order_id, n, role, brief, state, checks, created_at, updated_at)
      VALUES ('t/mine#1', 't/mine', 1, 'implementer', '', 'waiting', '[]', '2026-01-01', '2026-01-01')`).run();
    for (const day of [2, 3]) copy.prepare(`INSERT INTO attempts
      (attempt_id, order_id, task_id, starter_pid, run_dir, result, minutes, started_at, ended_at, base_commit, head_commit)
      VALUES (?, 't/mine', 't/mine#1', 1, '/unused', 'no_report', 1, ?, ?, 'a', 'a')`)
      .run(`mine-${day}`, `2026-01-0${day}T00:00:00Z`, `2026-01-0${day}T01:00:00Z`);
    copy.close();
    const report = reportOf(repo, from, to, card, true);
    assert.equal(report.wasteFlags!.length, 1);
    assert.deepEqual(report.wasteFlags, single.wasteFlags);
    assert.deepEqual(report.usage, baseline.usage);
    assert.deepEqual(report.previous, baseline.previous);
    assert.deepEqual(JSON.parse(JSON.stringify(report)).wasteFlags, report.wasteFlags);
    const finding = report.wasteFlags![0]!;
    assert.equal(finding.kind, "no_new_commit");
    const text = reportText(report);
    assert.match(text, /\nWaste flags\n/);
    assert.ok(text.includes(`${finding.orderId}, task ${finding.taskId}, role ${finding.role}: ${finding.streakLength} consecutive attempts`));
    assert.ok(text.includes(JSON.stringify(finding.recordedTokens)));
    assert.ok(text.includes(JSON.stringify(finding.usage)));
    assert.ok(text.includes(finding.remedy));
    assert.ok(!text.includes("t/theirs"));
    assert.equal(reportOf(other, from, to, card).wasteFlags![0]!.orderId, "t/theirs");
    assert.equal(reportOf(repo, Date.parse("2026-01-03T01:00:00Z"), to, card).wasteFlags, undefined);
  } finally {
    for (const [key, value] of Object.entries(env)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
    rmSync(root, { recursive: true, force: true });
  }
});

test("cold follow-ons require attributable evidence and exclude policy and safety cases", () => {
  const row: ColdStartEvidence = { orderId: order.orderId, taskId: "second", role: "implementer", attemptId: "b",
    predecessorId: "a", predecessorRole: "implementer", predecessorTaskId: "first", roleKind: "implement", harness: "claude-code", predecessorHarness: "claude-code",
    taskNumber: 2, eligibleRoute: true, resumed: 0, launchAt: "2026-01-02T00:00:00Z",
    reason: { attemptId: "b", predecessorId: "a", conclusion: "missed" } };
  assert.equal(coldStartsOf([row], from, to).findings.length, 1);
  const result = coldStartsOf([{ ...row, reason: null }, { ...row, reason: { ...row.reason!, conclusion: "unreadable" } },
    { ...row, taskNumber: 1 }, { ...row, resumed: 1 }, { ...row, roleKind: "verify" }, { ...row, predecessorTaskId: "second" },
    { ...row, harness: "codex" }, { ...row, eligibleRoute: false },
    { ...row, reason: { ...row.reason!, conclusion: "excluded" } }, { ...row, launchAt: null }], from, to);
  assert.equal(result.missingReasons, 2);
  assert.deepEqual(result.findings, []);
  assert.equal(coldStartsOf([{ ...row, role: "build", predecessorRole: "build" }], from, to).findings.length, 1);
});

test("assembled report counts evidenced cold follow-ons only alongside findings", () => {
  const root = mkdtempSync(join(tmpdir(), "churn-cold-report-"));
  const env = { CHURN_STATE_DIR: process.env.CHURN_STATE_DIR, CHURN_CONFIG_DIR: process.env.CHURN_CONFIG_DIR, HC_SESSION: process.env.HC_SESSION };
  Object.assign(process.env, { CHURN_STATE_DIR: join(root, "state"), CHURN_CONFIG_DIR: join(root, "config"), HC_SESSION: "cold-test" });
  try {
    const repo = join(root, "repo");
    const db = openDb(join(root, "state/projects/a/churn.sqlite"));
    createOrder(db, { factory: "t", repo, slug: "cold", title: "cold", goal: "g", direct: false, definitionHash: "" });
    for (const n of [1, 2]) {
      db.prepare(`INSERT INTO tasks (task_id, order_id, n, role, brief, state, checks, created_at, updated_at)
        VALUES (?, 't/cold', ?, 'build', '', 'waiting', '[]', '2026-01-01', '2026-01-01')`).run(`t/cold#${n}`, n);
      const dir = join(root, `run${n}`);
      mkdirSync(dir);
      writeFileSync(join(dir, "attempt.json"), JSON.stringify({ id: `a${n}`, homePatch: { makes: true } }));
      writeFileSync(join(dir, "attempt-result.json"), JSON.stringify({ startedAt: `2026-01-0${n + 1}T00:00:00Z` }));
      db.prepare(`INSERT INTO attempts (attempt_id, order_id, task_id, starter_pid, run_dir, result, outcome, minutes,
        started_at, ended_at, base_commit, head_commit, session_id, resumed, harness)
        VALUES (?, 't/cold', ?, 1, ?, 'reported', 'done', 1, ?, ?, 'a', 'b', ?, 0, 'claude-code')`)
        .run(`a${n}`, `t/cold#${n}`, dir, `2026-01-0${n + 1}T00:00:00Z`, `2026-01-0${n + 1}T01:00:00Z`, `s${n}`);
    }
    db.close();
    const empty = reportOf(repo, from, to, card);
    assert.equal(empty.wasteFlags, undefined);
    assert.equal(empty.missingResumeReasons, undefined);
    const update = openDb(join(root, "state/projects/a/churn.sqlite"));
    update.prepare(`INSERT INTO attempts (attempt_id, order_id, task_id, starter_pid, run_dir, result, minutes,
      started_at, ended_at, base_commit, head_commit) VALUES ('retry', 't/cold', 't/cold#1', 1, '/unused', 'no_report', 1,
      '2026-01-04T00:00:00Z', '2026-01-04T01:00:00Z', 'a', 'a')`).run();
    update.prepare("UPDATE attempts SET head_commit = 'a' WHERE attempt_id = 'a1'").run();
    update.close();
    const report = reportOf(repo, from, to, card);
    assert.equal(report.missingResumeReasons, 1);
    assert.equal(JSON.parse(JSON.stringify(report)).missingResumeReasons, 1);
    assert.match(reportText(report), /Cold follow-on starts with missing or unreadable reasons: 1/);
    const retryDir = join(root, "same-task");
    mkdirSync(retryDir);
    writeFileSync(join(retryDir, "attempt.json"), JSON.stringify({ id: "same-task", homePatch: { makes: true } }));
    writeFileSync(join(retryDir, "attempt-result.json"), JSON.stringify({ startedAt: "2026-01-05T00:00:00Z" }));
    const retryDb = openDb(join(root, "state/projects/a/churn.sqlite"));
    retryDb.prepare("UPDATE attempts SET result = 'not_started' WHERE attempt_id = 'retry'").run();
    retryDb.prepare(`INSERT INTO attempts (attempt_id, order_id, task_id, starter_pid, run_dir, result, minutes,
      started_at, ended_at, base_commit, head_commit, resumed, harness)
      VALUES ('same-task', 't/cold', 't/cold#2', 1, ?, 'no_report', 1,
      '2026-01-05T00:00:00Z', '2026-01-05T01:00:00Z', 'a', 'b', 0, 'claude-code')`).run(retryDir);
    retryDb.close();
    assert.equal(reportOf(repo, from, to, card).missingResumeReasons, 1);
  } finally {
    for (const [key, value] of Object.entries(env)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
    rmSync(root, { recursive: true, force: true });
  }
});

test("assembled handoff uses launch inside the window when the claim precedes it", () => {
  const root = mkdtempSync(join(tmpdir(), "churn-gap-report-"));
  const env = { CHURN_STATE_DIR: process.env.CHURN_STATE_DIR, CHURN_CONFIG_DIR: process.env.CHURN_CONFIG_DIR, HC_SESSION: process.env.HC_SESSION };
  Object.assign(process.env, { CHURN_STATE_DIR: join(root, "state"), CHURN_CONFIG_DIR: join(root, "config"), HC_SESSION: "gap-test" });
  try {
    const repo = join(root, "repo");
    const db = openDb(join(root, "state/projects/a/churn.sqlite"));
    createOrder(db, { factory: "t", repo, slug: "gap", title: "gap", goal: "g", direct: false, definitionHash: "" });
    db.prepare("UPDATE orders SET created_at = '2026-01-01T00:00:00Z' WHERE order_id = 't/gap'").run();
    for (const n of [1, 2]) {
      db.prepare(`INSERT INTO tasks (task_id, order_id, n, role, brief, state, checks, created_at, updated_at)
        VALUES (?, 't/gap', ?, 'build', '', 'waiting', '[]', '2026-01-01', '2026-01-01')`).run(`t/gap#${n}`, n);
      const dir = join(root, `gap${n}`);
      mkdirSync(dir);
      writeFileSync(join(dir, "attempt.json"), JSON.stringify({ id: `gap${n}` }));
      writeFileSync(join(dir, "attempt-result.json"), JSON.stringify({ startedAt: n === 1 ? "2026-01-01T01:00:00Z" : "2026-01-01T08:00:00Z" }));
      db.prepare(`INSERT INTO attempts (attempt_id, order_id, task_id, starter_pid, run_dir, result, minutes, started_at, ended_at)
        VALUES (?, 't/gap', ?, 1, ?, 'no_report', 1, ?, ?)`).run(`gap${n}`, `t/gap#${n}`, dir,
        n === 1 ? "2026-01-01T01:00:00Z" : "2026-01-01T04:00:00Z",
        n === 1 ? "2026-01-01T02:00:00Z" : "2026-01-01T09:00:00Z");
    }
    db.prepare(`INSERT INTO tasks (task_id, order_id, n, role, brief, state, checks, created_at, updated_at)
      VALUES ('t/gap#3', 't/gap', 3, 'build', '', 'waiting', '[]', '2026-01-01', '2026-01-01')`).run();
    db.prepare(`INSERT INTO attempts (attempt_id, order_id, task_id, starter_pid, run_dir, result, minutes, started_at)
      VALUES ('gap3', 't/gap', 't/gap#3', 1, ?, 'running', 1, '2026-01-01T11:00:00Z')`).run(join(root, "gap3"));
    db.close();
    const report = reportOf(repo, Date.parse("2026-01-01T06:00:00Z"), Date.parse("2026-01-01T10:00:00Z"), card);
    const gap = report.wasteFlags!.find((flag) => flag.kind === "inter_task_gap");
    assert.equal(gap?.durationSeconds, 21600);
    assert.equal(gap?.orderShare, 0.6);
    assert.equal(gap?.taskId, "t/gap#2");
    assert.match(reportText(report), /21600s inter-task idle/);
    const update = openDb(join(root, "state/projects/a/churn.sqlite"));
    update.prepare("UPDATE orders SET state = 'merged' WHERE order_id = 't/gap'").run();
    update.prepare("INSERT INTO outbox (name, data, at) VALUES (?, ?, ?)")
      .run("order.merged", JSON.stringify({ id: "t/gap" }), "2026-01-01T20:00:00Z");
    update.prepare("UPDATE attempts SET ended_at = '2026-01-01T08:00:00Z' WHERE attempt_id = 'gap2'").run();
    update.prepare("UPDATE attempts SET result = 'no_report', ended_at = '2026-01-01T13:00:00Z' WHERE attempt_id = 'gap3'").run();
    update.close();
    writeFileSync(join(root, "gap2", "attempt-result.json"), JSON.stringify({ startedAt: "2026-01-01T06:00:00Z" }));
    mkdirSync(join(root, "gap3"));
    writeFileSync(join(root, "gap3", "attempt.json"), JSON.stringify({ id: "gap3" }));
    writeFileSync(join(root, "gap3", "attempt-result.json"), JSON.stringify({ startedAt: "2026-01-01T12:00:00Z" }));
    const terminalReport = reportOf(repo, Date.parse("2026-01-01T00:00:00Z"), Date.parse("2026-01-01T10:00:00Z"), card);
    const gaps = terminalReport.wasteFlags!.filter((flag) => flag.kind === "inter_task_gap");
    assert.equal(gaps.length, 1);
    assert.equal(gaps[0]!.taskId, "t/gap#2");
    assert.equal(gaps[0]!.durationSeconds, 14400);
    assert.equal(gaps[0]!.orderShare, 0.4);
  } finally {
    for (const [key, value] of Object.entries(env)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
    rmSync(root, { recursive: true, force: true });
  }
});

test("launch time comes from the matching wrapper result", () => {
  const dir = mkdtempSync(join(tmpdir(), "churn-launch-"));
  try {
    assert.equal(recordedLaunch(dir, "a"), null);
    writeFileSync(join(dir, "attempt.json"), JSON.stringify({ id: "a", secrets: ["private"] }));
    writeFileSync(join(dir, "attempt-result.json"), JSON.stringify({ startedAt: "2026-01-02T00:00:00Z" }));
    assert.equal(recordedLaunch(dir, "a"), "2026-01-02T00:00:00Z");
    assert.equal(recordedLaunch(dir, "b"), null);
    writeFileSync(join(dir, "attempt-result.json"), "invalid");
    assert.equal(recordedLaunch(dir, "a"), null);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("transcript measurements require explicit carry and a repeated measured prefix", () => {
  const base = { orderId: "o", taskId: "t", role: "implementer", attemptId: "a", sessionId: "s",
    requestId: "r", at: "2026-01-02T00:00:00Z", tokens: 9000, model: "known", category: "input" as const };
  const carry: MeasuredCarry = { ...base, resultId: "tool", resultTokens: 4097,
    resultAt: "2026-01-01T00:00:00Z", context: "c", resultContext: "c" };
  const prefix: MeasuredPrefix = { ...base, identity: "digest" };
  const earlier = { ...prefix, attemptId: "earlier", sessionId: "other", requestId: "old", at: "2026-01-01T00:00:00Z" };
  const flags = transcriptFlagsOf([carry, carry], [earlier, prefix, prefix], from, to, card);
  assert.equal(flags.length, 2);
  assert.equal(flags[0]!.requests, 1);
  assert.equal(flags[0]!.resultTokens, 4097);
  assert.equal(flags[0]!.listPriceUsd, 9000);
  assert.equal(transcriptFlagsOf([{ ...carry, resultTokens: 4096 }, { ...carry, context: "broken" }], [], from, to, card).length, 0);
  assert.equal(transcriptFlagsOf([], [{ ...earlier, tokens: 8192 }, { ...prefix, tokens: 8192 }], from, to, card).length, 0);
  assert.equal(transcriptFlagsOf([{ ...carry, model: "unknown" }], [], from, to, card)[0]!.listPriceUsd, null);
  assert.equal(transcriptFlagsOf([{ ...carry, tokens: null }], [], from, to, card).length, 0);
});

test("transcript reader accepts only recorded identity and real harness records", () => {
  const dir = mkdtempSync(join(tmpdir(), "churn-transcript-"));
  try {
    const path = join(dir, "session.jsonl");
    const artifact = { attemptId: "a", runDir: dir, transcriptPath: path, sessionId: "s", harness: "claude-code",
      startedAt: "2026-01-01T00:00:00Z", endedAt: "2026-01-03T00:00:00Z" };
    writeFileSync(join(dir, "attempt.json"), JSON.stringify({ id: "a", sessionId: "s", transcriptPath: path, transcriptOffset: 0 }));
    const time = "2026-01-02T00:00:00Z";
    const lines = [{ type: "user", timestamp: time, sessionId: "s", message: { content: [{ type: "tool_result", tool_use_id: "x" }] } },
      { type: "assistant", timestamp: time, sessionId: "s", message: { id: "r", usage: { input_tokens: 9000 } } }];
    writeFileSync(path, lines.map((line) => JSON.stringify(line)).join("\n") + "\n");
    assert.deepEqual(transcriptObservations(artifact), { results: ["x"], requests: ["r"] });
    assert.equal(transcriptObservations({ ...artifact, sessionId: "other" }), null);
    const old = JSON.stringify(lines[0]) + "\n";
    const resumed = [{ ...lines[0], timestamp: artifact.startedAt }, lines[0], lines[0],
      { ...lines[0], sessionId: "other" }, { ...lines[0], timestamp: artifact.endedAt }, lines[1]];
    writeFileSync(path, old + resumed.map((line) => JSON.stringify(line)).join("\n") + "\n");
    writeFileSync(join(dir, "attempt.json"), JSON.stringify({ id: "a", sessionId: "s", transcriptPath: path, transcriptOffset: Buffer.byteLength(old) }));
    assert.deepEqual(transcriptObservations(artifact), { results: ["x"], requests: ["r"] });
    assert.deepEqual(transcriptObservations({ ...artifact, startedAt: "2026-01-02T01:00:00Z" }), { results: [], requests: [] });
    writeFileSync(join(dir, "attempt.json"), JSON.stringify({ id: "a", sessionId: "s", transcriptPath: path, transcriptOffset: 1 }));
    assert.equal(transcriptObservations(artifact), null);
    writeFileSync(join(dir, "attempt.json"), JSON.stringify({ id: "a", sessionId: "s", transcriptPath: path, transcriptOffset: 0 }));
    writeFileSync(path, "invalid\n");
    assert.equal(transcriptObservations(artifact), null);
    assert.equal(transcriptObservations({ ...artifact, runDir: join(dir, "missing") }), null);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("measured observations respect request, session, context and window boundaries", () => {
  const row: MeasuredCarry = { orderId: "o", taskId: "t", role: "implementer", attemptId: "a", sessionId: "s",
    requestId: "one", at: "2026-01-02T00:00:00Z", tokens: 100, model: "known", category: "input",
    resultId: "tool", resultTokens: 4097, resultAt: "2026-01-01T00:00:00Z", context: "before", resultContext: "before" };
  const second = { ...row, attemptId: "b", requestId: "two", at: "2026-01-03T00:00:00Z", tokens: 200 };
  const flags = transcriptFlagsOf([row, row, second, { ...second, requestId: "break", context: "after" },
    { ...row, requestId: "edge", at: "2026-01-09T00:00:00Z" },
    { ...row, requestId: "early", at: row.resultAt },
    { ...row, sessionId: "other", requestId: "separate", resultTokens: 4096 }], [], from, to, card);
  assert.equal(flags.length, 1);
  assert.equal(flags[0]!.requests, 2);
  assert.equal(flags[0]!.tokens, 300);
  assert.equal(flags[0]!.listPriceUsd, 300);
  const split = transcriptFlagsOf([row, { ...second, taskId: "next" }], [], from, to, card);
  assert.deepEqual(split.map((flag) => [flag.taskId, flag.resultTokens, flag.tokens, flag.listPriceUsd]),
    [["t", 4097, 100, 100], ["next", 4097, 200, 200]]);
  assert.deepEqual(transcriptFlagsOf([row, { ...row, tokens: 101 }], [], from, to, card), []);
  assert.equal(transcriptFlagsOf([{ ...row, category: null }], [], from, to, card)[0]!.listPriceUsd, null);
  const prefix: MeasuredPrefix = { ...row, identity: "same", tokens: 8193 };
  const earlier = { ...prefix, attemptId: "old", sessionId: "old", requestId: "old", at: "2025-12-31T00:00:00Z" };
  assert.equal(transcriptFlagsOf([], [earlier, prefix], from, to, card)[0]!.tokens, 8193);
  assert.deepEqual(transcriptFlagsOf([], [{ ...earlier, attemptId: "a" }, prefix], from, to, card), []);
  assert.deepEqual(transcriptFlagsOf([], [{ ...earlier, role: "reviewer" }, prefix], from, to, card), []);
  assert.deepEqual(transcriptFlagsOf([], [{ ...earlier, identity: null }, prefix], from, to, card), []);
});

test("actual harness transcripts cannot establish report findings from aggregate usage", () => {
  const root = mkdtempSync(join(tmpdir(), "churn-report-transcripts-"));
  const env = { CHURN_STATE_DIR: process.env.CHURN_STATE_DIR, CHURN_CONFIG_DIR: process.env.CHURN_CONFIG_DIR, HC_SESSION: process.env.HC_SESSION };
  Object.assign(process.env, { CHURN_STATE_DIR: join(root, "state"), CHURN_CONFIG_DIR: join(root, "config"), HC_SESSION: "report-transcripts-test" });
  try {
    const repo = join(root, "repo");
    const db = openDb(join(root, "state/projects/a/churn.sqlite"));
    createOrder(db, { factory: "t", repo, slug: "transcripts", title: "transcripts", goal: "g", direct: false, definitionHash: "" });
    db.prepare(`INSERT INTO tasks (task_id, order_id, n, role, brief, state, checks, created_at, updated_at)
      VALUES ('t/transcripts#1', 't/transcripts', 1, 'implementer', '', 'waiting', '[]', '2026-01-01', '2026-01-01')`).run();
    for (const harness of ["codex", "claude-code"]) {
      const dir = join(root, harness);
      mkdirSync(dir);
      const path = join(dir, "session.jsonl");
      const at = "2026-01-02T00:30:00Z";
      const lines = harness === "codex" ? [
        { timestamp: at, type: "response_item", payload: { type: "function_call_output", call_id: "tool", output: "private" } },
        { timestamp: at, type: "event_msg", payload: { type: "token_count", info: { last_token_usage: { input_tokens: 50000 } } } },
      ] : [
        { timestamp: at, type: "user", sessionId: harness, message: { content: [{ type: "tool_result", tool_use_id: "tool", content: "private" }] } },
        { timestamp: at, type: "assistant", sessionId: harness, message: { id: "request", model: "known", usage: { input_tokens: 50000, output_tokens: 1 } } },
      ];
      writeFileSync(path, lines.map((line) => JSON.stringify(line)).join("\n") + "\n");
      writeFileSync(join(dir, "attempt.json"), JSON.stringify({ id: harness, sessionId: harness, transcriptPath: path, transcriptOffset: 0 }));
      const artifact = { attemptId: harness, runDir: dir, transcriptPath: path, sessionId: harness, harness,
        startedAt: "2026-01-02T00:00:00Z", endedAt: "2026-01-02T01:00:00Z" };
      assert.deepEqual(transcriptObservations(artifact), { results: ["tool"], requests: harness === "codex" ? [] : ["request"] });
      db.prepare(`INSERT INTO attempts (attempt_id, order_id, task_id, starter_pid, run_dir, result, minutes, started_at,
        ended_at, base_commit, head_commit, session_id, harness, transcript_path)
        VALUES (?, 't/transcripts', 't/transcripts#1', 1, ?, 'no_report', 1, ?, ?, 'a', 'b', ?, ?, ?)`)
        .run(harness, dir, artifact.startedAt, artifact.endedAt, harness, harness, path);
    }
    db.close();
    const report = reportOf(repo, from, to, card, true);
    assert.equal(report.wasteFlags, undefined);
    assert.equal(JSON.parse(JSON.stringify(report)).wasteFlags, undefined);
    assert.doesNotMatch(reportText(report), /Waste flags|private/);
  } finally {
    for (const [key, value] of Object.entries(env)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
    rmSync(root, { recursive: true, force: true });
  }
});
