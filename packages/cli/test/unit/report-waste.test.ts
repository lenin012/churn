import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createOrder, openDb } from "../../src/db.ts";
import { reportOf, reportText } from "../../src/report.ts";
import { coldStartsOf, recordedLaunch, wasteFlagsOf, wasteText, type ColdStartEvidence } from "../../src/report-waste.ts";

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
    predecessorId: "a", predecessorRole: "implementer", harness: "claude-code", predecessorHarness: "claude-code",
    taskNumber: 2, eligibleRoute: true, resumed: 0, launchAt: "2026-01-02T00:00:00Z",
    reason: { attemptId: "b", predecessorId: "a", conclusion: "missed" } };
  assert.equal(coldStartsOf([row], from, to).findings.length, 1);
  const result = coldStartsOf([{ ...row, reason: null }, { ...row, reason: { ...row.reason!, conclusion: "unreadable" } },
    { ...row, taskNumber: 1 }, { ...row, resumed: 1 }, { ...row, role: "tester-fixer" },
    { ...row, harness: "codex" }, { ...row, eligibleRoute: false },
    { ...row, reason: { ...row.reason!, conclusion: "excluded" } }, { ...row, launchAt: null }], from, to);
  assert.equal(result.missingReasons, 2);
  assert.deepEqual(result.findings, []);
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
