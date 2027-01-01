import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createOrder, openDb } from "../../src/db.ts";
import { reportOf, reportText } from "../../src/report.ts";
import { gapFlagsOf, ownerCoverageOf, recordedLaunch, wasteFlagsOf, wasteOf, wasteText } from "../../src/report-waste.ts";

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

const waitAt = (hour: number) => new Date(from + hour * 3600000).toISOString();
const waitRecords = () => ({ ownerGates: [], changes: [], events: [], holdIntervals: [] }) as Parameters<typeof ownerCoverageOf>[0];
const waitGap = (records: Parameters<typeof ownerCoverageOf>[0]) => {
  const open = { ...order, state: "open", createdAt: waitAt(0) } as Order;
  const rows = [attempt("a", 1, { taskId: "a", startedAt: waitAt(0), endedAt: waitAt(1) }),
    attempt("b", 1, { taskId: "b", startedAt: waitAt(9), endedAt: waitAt(10) })];
  return gapFlagsOf([open], rows, [{ orderId: order.orderId, startedAt: waitAt(4), endedAt: waitAt(6) }],
    from, Date.parse(waitAt(10)), ownerCoverageOf(records, Date.parse(waitAt(10))));
};

test("owner gates exclude their overlap with merge gates from handoff idle", () => {
  const records = waitRecords();
  records.ownerGates.push({ orderId: order.orderId, openedAt: waitAt(2), answeredAt: waitAt(5) });
  assert.equal(waitGap(records)[0]!.durationSeconds, 14400);
});

test("owner replies exclude blocks but delegated input does not", () => {
  const records = waitRecords();
  records.changes.push({ orderId: order.orderId, name: "order.blocked", at: waitAt(2) },
    { orderId: order.orderId, name: "order.reopened", at: waitAt(5) });
  records.events.push({ orderId: order.orderId, kind: "input", delegated: null, cause: null, at: waitAt(5) });
  assert.equal(waitGap(records)[0]!.durationSeconds, 14400);
  records.events[0]!.delegated = "grant";
  assert.equal(waitGap(records)[0]!.durationSeconds, 21600);
});

test("effective holds exclude their recorded interval from handoff idle", () => {
  const records = waitRecords();
  records.holdIntervals.push({ orderId: order.orderId, startedAt: waitAt(2), endedAt: waitAt(5),
    endKnown: 1, heldBy: "owner", untilOrder: null });
  assert.equal(waitGap(records)[0]!.durationSeconds, 14400);
  records.holdIntervals[0]!.endedAt = null;
  assert.deepEqual(waitGap(records), []);
});

test("selected history bounds legacy uncertainty and ignores stale copies", () => {
  const open = { ...order, state: "open", createdAt: waitAt(0) } as Order;
  const rows = [attempt("old", 1, { taskId: "old", startedAt: waitAt(0), endedAt: waitAt(1) }),
    attempt("a", 1, { taskId: "a", startedAt: waitAt(2), endedAt: waitAt(3) }),
    attempt("b", 1, { taskId: "b", startedAt: waitAt(9), endedAt: waitAt(10) })];
  const hold = { orderId: order.orderId, startedAt: waitAt(0), endedAt: null, endKnown: 0, heldBy: "owner", untilOrder: "target" };
  const group = { key: "one", attempts: rows, gates: [], ownerGates: [], changes: [], events: [], started: new Set(["a", "b"]) };
  const selected = { orders: [open], attempts: rows, attemptArtifacts: [], holdCoverage: [{ orderId: order.orderId, since: waitAt(2) }],
    holdIntervals: [hold], groups: [group] };
  const stale = { ...selected, holdIntervals: [{ ...hold, endKnown: 1 }], groups: [] };
  const result = wasteOf([selected, stale], from, Date.parse(waitAt(10)), card);
  assert.deepEqual(result.flags.filter((flag) => flag.kind === "inter_task_gap").map((flag) => flag.taskId), ["b"]);
  assert.ok(result.notices.some((notice) => notice.reason === "historical owner blocks may be missing"));
});

test("unknown evidence excludes only affected handoffs from the threshold and advice", () => {
  const open = { ...order, state: "open", createdAt: waitAt(0) } as Order;
  const rows = [attempt("a", 1, { taskId: "a", startedAt: waitAt(0), endedAt: waitAt(1) }),
    attempt("b", 1, { taskId: "b", startedAt: waitAt(5), endedAt: waitAt(6) }),
    attempt("c", 1, { taskId: "c", startedAt: waitAt(9), endedAt: waitAt(10) })];
  const notices: { orderId: string; reason: string }[] = [];
  const unknown = [{ orderId: order.orderId, interval: [Date.parse(waitAt(2)), Date.parse(waitAt(3))] as [number, number], reason: "missing history" }];
  const flags = gapFlagsOf([open], rows, [], from, Date.parse(waitAt(10)), [], unknown, notices);
  assert.deepEqual(flags.map((flag) => flag.taskId), ["c"]);
  assert.equal(flags[0]!.orderShare, 0.3);
  assert.deepEqual(notices, [{ orderId: order.orderId, reason: "missing history" }]);
  const records = waitRecords();
  records.changes.push({ orderId: order.orderId, name: "order.blocked", at: waitAt(2) },
    { orderId: order.orderId, name: "order.reopened", at: waitAt(4) });
  const ambiguous: typeof unknown = [];
  ownerCoverageOf(records, Date.parse(waitAt(10)), ambiguous);
  assert.match(ambiguous[0]!.reason, /ambiguous/);
});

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
  assert.match(wasteText(flags).join("\n"), /150 minutes inter-task idle/);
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
  assert.match(wasteText(findings).join("\n"), /USD API list-price equivalent: \$14\.00 \(partial\)/);
  assert.match(wasteText(findings).join("\n"), /Waste flags/);
  assert.match(wasteText(findings).join("\n"), /factory\/order, task task, role implementer/);
  assert.deepEqual(JSON.parse(JSON.stringify(findings)), findings);
});

test("unknown, unfinished and outside-window attempts break streaks and tasks stay separate", () => {
  const rows = [attempt("1", 1), attempt("2", 2, { headCommit: "b" }), attempt("3", 3),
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

test("infers missing heads only from the immediately next attempt of the order", () => {
  const failed = (id: string, day: number, changes: Partial<Attempt> = {}) =>
    attempt(id, day, { headCommit: null, ...changes });
  const rows = [failed("1", 1), failed("2", 2), failed("3", 3, { taskId: "other" })];
  assert.equal(wasteFlagsOf([order], rows, from, to, card)[0]!.streakLength, 2);
  assert.deepEqual(wasteFlagsOf([order], rows.slice(0, 2), from, to, card), []);
  for (const changes of [{ baseCommit: null }, { baseCommit: "b" }]) {
    assert.deepEqual(wasteFlagsOf([order], [rows[0]!, rows[1]!, { ...rows[2]!, ...changes }], from, to, card), []);
  }
  assert.deepEqual(wasteFlagsOf([order], [failed("1", 1, { baseCommit: null }), rows[1]!, rows[2]!], from, to, card), []);
  assert.deepEqual(wasteFlagsOf([order], [failed("1", 1, { headCommit: "b" }), rows[1]!, rows[2]!], from, to, card), []);
  assert.deepEqual(wasteFlagsOf([order], [rows[0]!, rows[1]!, { ...rows[2]!, orderId: "another" }], from, to, card), []);
  const overlapping = [failed("1", 1, { endedAt: waitAt(4) }), failed("2", 1, { startedAt: waitAt(2), endedAt: waitAt(5) }),
    failed("3", 1, { startedAt: waitAt(3), endedAt: waitAt(6) })];
  assert.deepEqual(wasteFlagsOf([order], overlapping, from, to, card), []);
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
    assert.match(text, /inputTokens: 20/);
    assert.match(text, /USD API list-price equivalent: \$28\.00/);
    assert.ok(!("missingResumeReasons" in report));
    assert.doesNotMatch(text, /Cold follow-on/);
    assert.ok(text.includes(finding.remedy));
    assert.ok(!text.includes("t/theirs"));
    assert.equal(reportOf(other, from, to, card).wasteFlags![0]!.orderId, "t/theirs");
    assert.equal(reportOf(repo, Date.parse("2026-01-03T01:00:00Z"), to, card).wasteFlags, undefined);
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
    db.prepare("UPDATE hold_coverage SET since = '2026-01-01T00:00:00Z' WHERE order_id = 't/gap'").run();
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
      db.prepare("INSERT INTO outbox (name, data, at) VALUES (?, ?, ?)")
        .run("attempt.started", JSON.stringify({ id: `gap${n}`, orderId: "t/gap" }), "2026-01-01T01:00:00Z");
    }
    db.prepare(`INSERT INTO tasks (task_id, order_id, n, role, brief, state, checks, created_at, updated_at)
      VALUES ('t/gap#3', 't/gap', 3, 'build', '', 'waiting', '[]', '2026-01-01', '2026-01-01')`).run();
    db.prepare(`INSERT INTO attempts (attempt_id, order_id, task_id, starter_pid, run_dir, result, minutes, started_at)
      VALUES ('gap3', 't/gap', 't/gap#3', 1, ?, 'running', 1, '2026-01-01T11:00:00Z')`).run(join(root, "gap3"));
    db.prepare("INSERT INTO outbox (name, data, at) VALUES (?, ?, ?)")
      .run("attempt.started", JSON.stringify({ id: "gap3", orderId: "t/gap" }), "2026-01-01T11:00:00Z");
    db.close();
    const report = reportOf(repo, Date.parse("2026-01-01T06:00:00Z"), Date.parse("2026-01-01T10:00:00Z"), card);
    const gap = report.wasteFlags!.find((flag) => flag.kind === "inter_task_gap");
    assert.equal(gap?.durationSeconds, 21600);
    assert.equal(gap?.orderShare, 0.6);
    assert.equal(gap?.taskId, "t/gap#2");
    assert.match(reportText(report), /360 minutes inter-task idle/);
    const incompleteDb = openDb(join(root, "state/projects/a/churn.sqlite"));
    incompleteDb.prepare("UPDATE hold_coverage SET since = '2026-01-02T00:00:00Z' WHERE order_id = 't/gap'").run();
    incompleteDb.close();
    const incomplete = reportOf(repo, Date.parse("2026-01-01T06:00:00Z"), Date.parse("2026-01-01T10:00:00Z"), card);
    assert.equal(incomplete.wasteFlags, undefined);
    assert.match(reportText(incomplete), /t\/gap: handoff gaps cannot be measured because historical hold coverage is incomplete/);
    assert.ok(!JSON.stringify(incomplete).includes("historical hold coverage"));
    const restoredDb = openDb(join(root, "state/projects/a/churn.sqlite"));
    restoredDb.prepare("UPDATE hold_coverage SET since = '2026-01-01T00:00:00Z' WHERE order_id = 't/gap'").run();
    restoredDb.close();
    rmSync(join(root, "gap2", "attempt-result.json"));
    const fallback = reportOf(repo, Date.parse("2026-01-01T00:00:00Z"), Date.parse("2026-01-01T06:00:00Z"), card);
    const fallbackGap = fallback.wasteFlags!.find((flag) => flag.kind === "inter_task_gap");
    assert.equal(fallbackGap?.durationSeconds, 7200);
    assert.equal(fallbackGap?.taskId, "t/gap#2");
    writeFileSync(join(root, "gap2", "attempt-result.json"), JSON.stringify({ startedAt: "2026-01-01T10:00:00Z" }));
    const outOfBounds = reportOf(repo, Date.parse("2026-01-01T00:00:00Z"), Date.parse("2026-01-01T06:00:00Z"), card);
    const boundedGap = outOfBounds.wasteFlags!.find((flag) => flag.kind === "inter_task_gap");
    assert.equal(boundedGap?.durationSeconds, 7200);
    assert.equal(boundedGap?.taskId, "t/gap#2");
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

test("waste text describes recorded, missing and partial evidence", () => {
  const complete = wasteFlagsOf([order], [attempt("a", 1, { inputTokens: 1000 }), attempt("b", 2, { inputTokens: 1000 })], from, to, card);
  const text = wasteText(complete).join("\n");
  assert.match(text, /inputTokens: 2,000/);
  assert.match(text, /cacheReadTokens: 0/);
  assert.match(text, /USD API list-price equivalent: \$2008\.00/);
  const partial = wasteFlagsOf([order], [attempt("a", 1, { inputTokens: null }), attempt("b", 2, { inputTokens: null, model: "unknown" })], from, to, card);
  const missing = wasteText(partial).join("\n");
  assert.match(missing, /recorded tokens \(partial\)/);
  assert.match(missing, /inputTokens: not recorded/);
  assert.match(missing, /missing token runs: 2/);
  assert.match(missing, /USD API list-price equivalent: not recorded; unpriced runs: 2/);
  assert.equal(partial[0]!.usage.listPriceUsd, null);
  assert.ok(!JSON.stringify(partial).includes("missingResumeReasons"));
  const zero = wasteFlagsOf([order], [attempt("a", 1, { inputTokens: 0, outputTokens: 0 }),
    attempt("b", 2, { inputTokens: 0, outputTokens: 0 })], from, to, card);
  assert.match(wasteText(zero).join("\n"), /USD API list-price equivalent: \$0\.0000/);
  const partlyPriced = wasteFlagsOf([order], [attempt("a", 1), attempt("b", 2, { model: "unknown" })], from, to, card);
  assert.match(wasteText(partlyPriced).join("\n"), /\$14\.00 \(partial\); unpriced runs: 1/);
});
