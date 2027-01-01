// The typed findings of a review: which are accepted, how they are stored and how they are shown.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { scriptedFindings } from "@churn/agents";
import {
  blockFacts, blockRejected, claimAttempt, type Db, earlierFindings, finishAttempt, latestReview, openDb, orderHistory,
  recordResult, reportRecords, reviewReport, rosterRows, setMerged,
} from "../../src/db.ts";
import { reviewState } from "../../src/db/attempts.ts";
import { settlementReport } from "../../src/attempt.ts";
import { roster, rosterView } from "../../src/roster.ts";
import { requiredKinds } from "../../src/report.ts";
import {
  checkFindings, type Finding, findingLines, findingsSection, readFindings, reviewText,
} from "../../src/review-findings.ts";

const root = mkdtempSync(join(tmpdir(), "churn-review-findings-"));
after(() => rmSync(root, { recursive: true, force: true }));

const finding = (id: string, more: Partial<Finding> = {}): Finding => ({
  id, file: "a.ts", startLine: 1, endLine: 2, kind: "missing-test", required: true, text: `text of ${id}`,
  state: "open", ...more,
});

/** A database with one order, and a way to complete a review of it. */
function reviewed(name: string) {
  const db = openDb(join(root, `${name}.sqlite`));
  claimAttempt(db, {
    factory: "t", repo: "/repo", slug: "one", title: "one", goal: "g", definitionHash: "h", role: "implementer",
    checks: [], minutes: 1, lastRunDir: 0, runDir: (id) => join(root, id),
  });
  db.prepare("UPDATE tasks SET role = 'reviewer' WHERE task_id = 't/one#1'").run();
  let k = 0;
  const review = (summary: string, findings?: Finding[], outcome: string | null = "changes_requested") => {
    const id = `one/reviewer/${++k}`;
    db.prepare(
      `INSERT INTO attempts (attempt_id, order_id, task_id, starter_pid, run_dir, result, minutes, started_at)
       VALUES (?, 't/one', 't/one#1', 1, '/nowhere', 'running', 1, 'at')`,
    ).run(id);
    recordResult(db, id, {
      result: outcome ? "reported" : "no_report", outcome: outcome ?? undefined, summary, findings, changedLines: 0, endedAt: "end",
    });
    finishAttempt(db, id, Boolean(outcome), undefined, outcome ? `change-${k}` : undefined);
    return id;
  };
  return { db, review };
}

const report = (db: Db) => {
  const { summary, findings } = reviewReport(db, "t/one")!;
  return { summary, findings };
};

test("valid records are stored and read back, apart from the summary", () => {
  const { db, review } = reviewed("round");
  const findings = [finding("F1"), finding("n-2", { required: false })];
  assert.deepEqual(checkFindings(findings, [], "changes_requested"), { findings });
  review("Two things.", findings);
  assert.deepEqual(report(db), { summary: "Two things.", findings });
  db.close();
});

test("notes do not add rejections and the third valid rejection still blocks", () => {
  const { db, review } = reviewed("rejections");
  const orderId = "t/one";
  review("First.", [finding("F1")]);
  const format = { outcomes: { approve: "Approve", changes_requested: "Changes" }, change: "c",
    findings: { version: 1 as const, earlier: earlierFindings(db, orderId) } };
  const message = (findings: Finding[], outcome: string) =>
    `Review.\n\`\`\`json\n${JSON.stringify({ findings })}\n\`\`\`\nOUTCOME: ${outcome}`;
  const approved = settlementReport(message([finding("F1", { state: "fixed" }),
    finding("N1", { required: false, text: "Follow up" })], "approve"), format).report!;
  assert.equal(approved.outcome, "approve");
  review(approved.summary, approved.findings, approved.outcome);
  assert.equal(latestReview(db, orderId)!.outcome, "approve");
  assert.equal(reviewState(db, orderId).rejections, 1);

  const invalid = settlementReport(message([finding("N2", { required: false })], "changes_requested"),
    { ...format, findings: { version: 1, earlier: earlierFindings(db, orderId) } }).report!;
  assert.equal(invalid.outcome, undefined);
  assert.match(invalid.summary, /changes_requested needs at least one open required finding/);
  const invalidId = review(invalid.summary, invalid.findings, null);
  assert.equal(reviewState(db, orderId).rejections, 1);
  assert.equal(blockRejected(db, orderId, `ended:${invalidId}`), undefined);

  const validRejection = (findings: Finding[]) => {
    const checked = settlementReport(message(findings, "changes_requested"),
      { ...format, findings: { version: 1, earlier: earlierFindings(db, orderId) } }).report!;
    assert.equal(checked.outcome, "changes_requested");
    return review(checked.summary, checked.findings, checked.outcome);
  };
  const second = validRejection([finding("F2")]);
  assert.equal(blockRejected(db, orderId, `ended:${second}`), undefined);
  const third = validRejection([finding("F2", { state: "fixed" }), finding("F3")]);
  assert.equal(reviewState(db, orderId).rejections, 3);
  assert.match(blockRejected(db, orderId, `ended:${third}`)!, /asked for changes 3 times/);
  db.close();
});

test("a targeted merged roster retains notes in their review attempt summaries", () => {
  const { db, review } = reviewed("merged-notes");
  review("First.", [finding("F1"), finding("N1", { required: false, text: "Earlier observation" })]);
  review("Second.", [finding("N2", { required: false, text: "Later observation" })], "approve");
  setMerged(db, "t/one", "commit");
  const order = JSON.parse(JSON.stringify(rosterView(roster(rosterRows(db)), { order: "t/one" })));
  assert.equal(order.state, "merged");
  assert.equal(order.tasks[0].role, "reviewer");
  const attempts = order.tasks.flatMap((task: { attempts: { attempt: string; summary: string }[] }) => task.attempts);
  const first = attempts.find((a: { attempt: string }) => a.attempt === "one/reviewer/1");
  const second = attempts.find((a: { attempt: string }) => a.attempt === "one/reviewer/2");
  assert.match(first.summary, /note a\.ts:1-2 N1: Earlier observation/);
  assert.doesNotMatch(first.summary, /Later observation/);
  assert.match(second.summary, /note a\.ts:1-2 N2: Later observation/);
  assert.doesNotMatch(second.summary, /Earlier observation/);
  for (const attempt of [first, second]) {
    assert.ok(!("findings" in attempt));
    assert.ok(!("notes" in attempt));
  }
  db.close();
});

test("a summary without records reads back unchanged", () => {
  const { db, review } = reviewed("legacy");
  review("required [other] a.ts:1: x");
  assert.deepEqual(report(db), { summary: "required [other] a.ts:1: x", findings: null });
  assert.equal(reviewText("as it was\n", null), "as it was\n");
  assert.deepEqual(earlierFindings(db, "t/one"), []);
  assert.deepEqual(reportRecords(db, "/repo").reviewReports.map((r) => r.summary), ["required [other] a.ts:1: x"]);
  db.close();
});

test("the earlier findings are the last record of each id of every review with records", () => {
  const { db, review } = reviewed("earlier");
  review("first", [finding("F1"), finding("F2")]);
  review("second", [finding("F1", { state: "fixed" }), finding("F2")]);
  review("third", [finding("F2", { startLine: 4, endLine: 5 })]);
  assert.deepEqual(earlierFindings(db, "t/one"), [
    finding("F1", { state: "fixed" }), finding("F2", { startLine: 4, endLine: 5 }),
  ]);
  review("no records");
  assert.deepEqual(earlierFindings(db, "t/one"), []);
  db.close();
});

test("invalid findings are refused with a message that names the field", () => {
  const earlier = [finding("F1"), finding("F0", { state: "fixed" })];
  const open = finding("F1");
  const cases: [unknown, string, string][] = [
    [{}, "changes_requested", "findings: must be an array"],
    [[null], "changes_requested", "findings[0]: must be an object"],
    [[{ ...open, kind: "style" }], "changes_requested",
      "findings[0].kind: must be one of wrong-behavior, missing-test, weakened-check, outside-plan, other"],
    [[{ ...open, required: "yes" }], "changes_requested", "findings[0].required: must be true or false"],
    [[{ ...open, file: " " }], "changes_requested", "findings[0].file: must be a text that is not blank"],
    [[{ ...open, id: "-1" }], "changes_requested",
      "findings[0].id: must be up to 40 letters, digits, _ or -, and start with a letter or digit"],
    [[{ ...open, extra: 1 }], "changes_requested", "findings[0].extra: is not a field of a finding"],
    [[{ ...open, text: undefined, state: "closed" }], "changes_requested",
      "findings[0].text: must be a text that is not blank"],
    [[{ ...open, startLine: 0 }], "changes_requested", "findings[0].startLine: must be a positive integer"],
    [[open, finding("F2", { startLine: 3, endLine: 2 })], "changes_requested",
      "findings[1].endLine: must not be before startLine"],
    [[open, open], "changes_requested", "findings[1].id: is used more than once"],
    [[finding("F2")], "changes_requested", 'findings: the earlier finding F1 is missing; give it as "open" or "fixed"'],
    [[{ ...open, text: "other words" }], "changes_requested", "findings[0].text: must stay as it was for F1"],
    [[{ ...open, kind: "other" }], "changes_requested", "findings[0].kind: must stay as it was for F1"],
    [[{ ...open, required: false }], "approve", "findings[0].required: must stay true while F1 is open"],
    [[open, finding("F2", { state: "fixed" })], "changes_requested", 'findings[1].state: a new finding must be "open"'],
    [[{ ...open, state: "fixed" }], "changes_requested",
      "findings: changes_requested needs at least one open required finding"],
    [[{ ...open, state: "fixed" }], "too_large", "findings: too_large needs at least one open required finding"],
    [[open], "approve", "findings: approve allows no open required finding"],
  ];
  for (const [value, outcome, problem] of cases) {
    const checked = checkFindings(value, earlier, outcome);
    assert.ok("problems" in checked && checked.problems.includes(problem), `${problem}: ${JSON.stringify(checked)}`);
  }
  // A finding may move, and a fixed one need not be given again.
  const moved = [finding("F1", { file: "b.ts", startLine: 7, endLine: 7 })];
  assert.deepEqual(checkFindings(moved, earlier, "changes_requested"), { findings: moved });
  assert.deepEqual(checkFindings([{ ...open, state: "fixed" }], earlier, "approve"),
    { findings: [{ ...open, state: "fixed" }] });
});

test("the findings are read from the last json block that holds them, which leaves the summary", () => {
  const block = (value: unknown) => `\`\`\`json\n${JSON.stringify(value)}\n\`\`\``;
  const quoted = block({ findings: [] });
  const summary = `Words.\n\n${quoted}\n\n${block({ findings: [finding("F1")] })}\n\n${block({ other: 1 })}`;
  assert.deepEqual(readFindings(summary, [], "changes_requested"), {
    findings: [finding("F1")], summary: `Words.\n\n${quoted}\n\n\n\n${block({ other: 1 })}`,
  });
  const missing = 'findings: no fenced json block holds {"findings": [...]}';
  assert.deepEqual(readFindings("Words.", [], "approve"), { problems: [missing] });
  assert.deepEqual(readFindings("```json\n{oops\n```", [], "approve"),
    { problems: [`${missing}, and a json block does not parse`] });
});

test("the section of a brief shows the open earlier findings, and only the ids of the fixed ones", () => {
  const section = findingsSection([finding("F1"), finding("F2", { state: "fixed" })], true);
  assert.match(section, /^Before the outcome line, /);
  assert.ok(section.includes('"text": "text of F1"'), section);
  assert.ok(!section.includes("text of F2"), section);
  assert.match(section, /which are taken: F2\./);
  assert.doesNotMatch(section, /COMMIT/);
  assert.match(section, /takes precedence over broader role guidance/);
  assert.match(section, /unresolved earlier required finding/);
  assert.match(section, /failure of a case explicitly named in the order including the owner's revisions/);
  assert.match(section, /regression from pre-order behavior/);
  assert.match(section, /Record every other new finding as a note\. Approve when no open required finding remains, even with notes/);
  assert.match(section, /inspect the whole fix diff when available/);
  assert.match(section, /apply the same rule while inspecting the whole change/);
  assert.doesNotMatch(findingsSection([], false), /runtime rule takes precedence/);
});

test("what a scripted reviewer writes is valid, for an approval and for a carried rejection", () => {
  const runDir = mkdtempSync(join(root, "scripted-"));
  const brief = join(runDir, "brief.md");
  const said = "Words.\nOUTCOME: approve";
  assert.equal(scriptedFindings(brief, said), said);

  const earlier = [finding("F1"), finding("F2", { state: "fixed" })];
  writeFileSync(join(runDir, "attempt.json"), JSON.stringify({ review: { findings: { version: 1, earlier } } }));
  for (const [outcome, from, expected] of [
    ["approve", earlier, [finding("F1", { state: "fixed" })]],
    ["changes_requested", earlier, [finding("F1")]],
    ["changes_requested", [], [finding("F1", {
      file: "stub", endLine: 1, kind: "other", text: "As the summary says.",
    })]],
  ] as const) {
    writeFileSync(join(runDir, "attempt.json"), JSON.stringify({ review: { findings: { version: 1, earlier: from } } }));
    const report = scriptedFindings(brief, `Words.\nOUTCOME: ${outcome}`);
    assert.ok(report.endsWith(`\nOUTCOME: ${outcome}`), report);
    const read = readFindings(report.slice(0, report.lastIndexOf("\n")), [...from], outcome);
    assert.deepEqual(read, { findings: expected, summary: "Words." });
  }
});

test("each finding is one line, and only an open required one counts", () => {
  const findings = [
    finding("F1"),
    finding("F2", { required: false, text: "x\nrequired [other] a.ts:1: y", file: "a\r\nrequired [other].ts" }),
    finding("F3", { state: "fixed", text: "z\u2028required [other] a.ts:1: y" }),
  ];
  const lines = findingLines(findings);
  assert.deepEqual(lines, [
    "required [missing-test] a.ts:1-2 F1: text of F1",
    "note a required [other].ts:1-2 F2: x required [other] a.ts:1: y",
    "fixed [missing-test] a.ts:1-2 F3: z required [other] a.ts:1: y",
  ]);
  assert.deepEqual(requiredKinds(lines.join("\n")), ["missing-test"]);
  assert.equal(reviewText("Summary.", findings), `Summary.\n\n${lines.join("\n")}`);
});

test("a shown summary holds the lines of the records, and no records of their own", () => {
  const { db, review } = reviewed("shown");
  review("Summary.", [finding("F1")]);
  const shown = "Summary.\n\nrequired [missing-test] a.ts:1-2 F1: text of F1";
  const history = orderHistory(db, "t/one").tasks[0]!.attempts.find((a) => a.attemptId === "one/reviewer/1")!;
  const roster = rosterRows(db)[0]!.tasks[0]!.attempts.find((a) => a.attempt_id === "one/reviewer/1")!;
  const facts = blockFacts(db, "t/one").attempts.find((a) => a.attempt === "one/reviewer/1")!;
  for (const attempt of [history, roster, facts]) {
    assert.equal(attempt.summary, shown);
    assert.ok(!("findings" in attempt));
  }
  db.close();
});

test("the report counts the records of a review, not the kinds that its prose repeats", () => {
  const { db, review } = reviewed("report");
  review("required [outside-plan] a.ts:1: x", [finding("F1")]);
  const [found] = reportRecords(db, "/repo").reviewReports;
  assert.deepEqual(Object.keys(found!), ["orderId", "endedAt", "summary"]);
  assert.deepEqual(requiredKinds(found!.summary!), ["missing-test"]);
  db.close();
});
