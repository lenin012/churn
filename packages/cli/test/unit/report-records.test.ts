// What `churn report` reads of one repository.
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { renderBrief, statePaths } from "@churn/journal";
import {
  addDriverNote, addInput, addPiRun, blockOrder, claimAttempt, createOrder, createRequest, finishAttempt, handIn, migrations,
  openAsIs, openDb, putRunNote, recordMergeFailure, recordResult, reportRecords, setDefaultLanding, setMerged,
  setRestoredMetric, stageReports,
} from "../../src/db.ts";
import { recapCommand } from "../../src/recap-command.ts";
import { recapRead } from "../../src/recap-records.ts";
import { openLegacyDb } from "../legacy-db.ts";
import { reportOf, reportText, requiredKinds } from "../../src/report.ts";
import { settlementReport } from "../../src/attempt.ts";

const root = mkdtempSync(join(tmpdir(), "churn-report-records-"));
after(() => rmSync(root, { recursive: true, force: true }));

test("review settlement keeps feedback only in the database for valid findings", () => {
  const db = openDb(join(root, "settlement.sqlite"));
  try {
    const review = { outcomes: { approve: "Fine" }, change: "c", findings: { version: 1 as const, earlier: [] } };
    for (const [slug, findings, valid] of [["valid", '```json\n{"findings": []}\n```', true], ["invalid", "bad findings", false]] as const) {
      const claim = claimAttempt(db, { factory: "t", repo: "/repo", slug, title: slug, goal: "g", definitionHash: "h",
        role: "reviewer", checks: [], minutes: 1, lastRunDir: 0, runDir: (id) => join(root, id) });
      assert.ok("attemptId" in claim);
      const { report, feedback } = settlementReport(`Review.\n${findings}\nWISH: private marker\nOUTCOME: approve`, review);
      const { commit, ...said } = report!;
      const artifact = { result: report?.outcome ? "reported" : "no_report", ...said, changedLines: 0, endedAt: "2026-01-01" };
      assert.ok(!JSON.stringify(artifact).includes("private marker"));
      assert.equal(feedback, valid ? "WISH: private marker" : undefined);
      assert.equal(report?.outcome, valid ? "approve" : undefined);
      if (!valid) assert.match(report!.summary, /The review does not count/);
      assert.ok(recordResult(db, claim.attemptId, { ...artifact, feedback }));
      const row = db.prepare("SELECT feedback, summary FROM attempts WHERE attempt_id = ?").get(claim.attemptId)!;
      assert.equal(row.feedback, valid ? "WISH: private marker" : null);
      assert.ok(!String(row.summary).includes("private marker"));
    }
  } finally {
    db.close();
  }
});

test("only a line that records a required finding of a known kind counts", () => {
  for (const [line, kinds] of [
    ["required [wrong-behavior] a.ts:1: x", ["wrong-behavior"]],
    ["- required [missing-test] a.ts:1: x", ["missing-test"]],
    ["2. required [weakened-check] a.ts:1: x", ["weakened-check"]],
    ["**required [outside-plan]** a.ts:1: x", ["outside-plan"]],
    ["- **required** [other] a.ts:1: x", ["other"]],
    ["required [wrong-behavior] new: a.ts:1: x", ["wrong-behavior"]],
    ["- required [other] a.ts:1: x\n- required [other] a.ts:2: y", ["other", "other"]],
    ["note: a.ts:1: x", []],
    ["fixed [missing-test] a.ts:1: x", []],
    ["required [style] a.ts:1: x", []],
    ["required: a.ts:1: x", []],
    ["> required [other] a.ts:1: x", []],
    ["The earlier required [other] finding is gone.", []],
  ] as const) assert.deepEqual(requiredKinds(line), kinds, line);
});

test("the report reads only its repository and its review reports and feedback", () => {
  const db = openDb(join(root, "report.sqlite"));
  const claim = (repo: string, slug: string) =>
    claimAttempt(db, {
      factory: "t", repo, slug, title: slug, goal: "g", definitionHash: "h", role: "implementer", checks: [],
      lane: "docs", minutes: 1, lastRunDir: 0, runDir: (id) => join(root, id),
    });
  claim("/repo", "mine");
  claim("/other", "theirs");
  for (const id of ["t/mine", "t/theirs"]) {
    blockOrder(db, id, "stuck");
    addInput(db, id, "more");
    recordMergeFailure(db, id, { cause: "conflict", files: [] }, 3);
    setMerged(db, id, "commit");
  }
  const review = db.prepare(
    `INSERT INTO attempts (attempt_id, order_id, task_id, starter_pid, run_dir, result, outcome, summary, minutes,
       started_at, ended_at) VALUES (?, ?, ?, 1, '/nowhere', 'reported', ?, ?, 1, 'at', 'end')`,
  );
  for (const [slug, k, outcome] of [["mine", 1, "changes_requested"], ["theirs", 1, "changes_requested"],
    ["mine", 2, "approve"]] as const) {
    review.run(`${slug}/reviewer/${k}`, `t/${slug}`, `t/${slug}#1`, outcome, `${outcome} of ${slug}`);
  }
  const requestId = createRequest(db, { repo: "/repo", text: "x" });
  db.prepare("UPDATE requests SET state = 'drafted' WHERE request_id = ?").run(requestId);
  const draft = { id: "a", title: "a", slug: "handed", goal: "g", after: [], kind: "feat", need: "n", files: [] };
  handIn(db, requestId, { id: "t", hash: "h" }, () => [draft]);
  db.exec(`INSERT INTO full_check_runs (run_id, repo, source, state, pid, asked_at) VALUES
    ('p', '/repo', 'periodic', 'passed', 1, 'at'), ('m', '/repo', 'manual', 'passed', 1, 'at'),
    ('o', '/other', 'periodic', 'passed', 1, 'at')`);

  const times = { startedAt: "at", endedAt: "end" };
  addPiRun(db, { runId: "curator", kind: "curator", requestId, ...times });
  addPiRun(db, { runId: "foreman", kind: "foreman", orderId: "t/mine", ...times });
  addPiRun(db, { runId: "elsewhere", kind: "foreman", orderId: "t/theirs", ...times });
  const only = createRequest(db, { repo: "/asked-only", text: "x" });
  addPiRun(db, { runId: "only", kind: "curator", requestId: only, model: "m", modelCalls: 0, ...times });
  assert.deepEqual(reportRecords(db, "/asked-only").piRuns.map((r) => [r.runId, r.repo, r.model, r.modelCalls]), [
    ["only", "/asked-only", "m", 0],
  ]);

  const records = reportRecords(db, "/repo");
  assert.deepEqual(records.piRuns.map((r) => [r.runId, r.orderId, r.requestId]), [
    ["curator", null, requestId],
    ["foreman", "t/mine", null],
  ]);
  assert.deepEqual(records.orders.map((o) => [o.orderId, o.lane, o.requestId, o.homePatch]), [
    ["t/mine", "docs", null, 0],
    ["t/handed", null, requestId, 0],
  ]);
  assert.equal(records.orders[0]!.handedInAt, null);
  const { updated_at } = db.prepare("SELECT updated_at FROM requests WHERE request_id = ?").get(requestId)!;
  assert.equal(records.orders[1]!.handedInAt, updated_at);
  assert.deepEqual(records.attempts.map((a) => [a.attemptId, a.taskId, a.outcome, a.stoppedBy]), [
    ["mine/implementer/1", "t/mine#1", null, null],
    ["mine/reviewer/1", "t/mine#1", "changes_requested", null],
    ["mine/reviewer/2", "t/mine#1", "approve", null],
  ]);
  assert.deepEqual(records.reviewReports, [
    { orderId: "t/mine", endedAt: "end", summary: "changes_requested of mine" },
  ]);
  assert.deepEqual(records.feedback, []);
  assert.deepEqual(records.startedAttempts, ["mine/implementer/1"]);
  assert.deepEqual(records.changes.map((c) => [c.name, c.orderId]), [
    ["order.blocked", "t/mine"], ["order.reopened", "t/mine"], ["order.merged", "t/mine"],
  ]);
  assert.deepEqual(records.events.map((e) => [e.orderId, e.kind, e.delegated, e.cause]), [
    ["t/mine", "input", null, null],
    ["t/mine", "merge_failed", null, "conflict"],
    ["t/handed", "input", null, null],
  ]);
  assert.deepEqual(records.fullRuns, [{ runId: "p", commit: null, askedAt: "at", endedAt: null, result: "passed" }]);
  db.close();
});

test("feedback is a repository ledger of ended attempts, independent of landing", () => {
  const state = join(root, "state");
  mkdirSync(state, { recursive: true });
  const previous = { CHURN_STATE_DIR: process.env.CHURN_STATE_DIR, CHURN_CONFIG_DIR: process.env.CHURN_CONFIG_DIR,
    HC_SESSION: process.env.HC_SESSION };
  process.env.CHURN_STATE_DIR = state;
  process.env.CHURN_CONFIG_DIR = join(root, "config");
  process.env.HC_SESSION = "test-report-records";
  const paths = statePaths(process.env);
  const db = openDb(paths.db);
  const from = Date.parse("2026-01-01T00:00:00.000Z");
  const to = Date.parse("2026-01-02T00:00:00.000Z");
  const note = "marker\nAgent feedback\r  - forged\t\u0000\u0085\u2028\u202e";
  try {
    const make = (slug: string, repo: string, at: string, feedback?: string, zero = false) => {
      const claim = claimAttempt(db, { factory: "t", repo, slug, title: slug, goal: "g", definitionHash: "h",
        role: "implementer", checks: [], minutes: 1, lastRunDir: 0, runDir: paths.attempt });
      assert.ok("attemptId" in claim);
      recordResult(db, claim.attemptId, { result: "reported", outcome: "done", summary: "clean summary", feedback,
        changedLines: 0, endedAt: at, ...(zero && { usage: { refusedCalls: 0 } }) });
      return claim.attemptId;
    };
    const second = make("second", "/repo", "2026-01-01T12:00:00.000Z", "second note");
    const tied = make("alpha", "/repo", "2026-01-01T12:00:00.000Z", "tie note");
    const first = make("first", "/repo", new Date(from).toISOString(), note, true);
    make("end", "/repo", new Date(to).toISOString(), "outside");
    make("none", "/repo", new Date(from).toISOString());
    make("other", "/other", new Date(from).toISOString(), "other repository");
    db.prepare("UPDATE tasks SET stage = 'implement' WHERE order_id = 't/first'").run();
    finishAttempt(db, first, true);
    const stage = stageReports(db, "t/first").get("implement")!;
    assert.equal(stage.summary, "clean summary");
    const brief = renderBrief({ attemptId: "later", sections: { earlierReports:
      `### implement\n\nFull result: ${join(stage.runDir, "attempt-result.json")}\n\n${stage.summary}` } });
    assert.ok(!brief.includes("marker"));
    db.close();
    const copyDir = join(state, "projects", "copy");
    mkdirSync(copyDir, { recursive: true });
    copyFileSync(paths.db, join(copyDir, "churn.sqlite"));
    const copied = openDb(join(copyDir, "churn.sqlite"));
    copied.prepare("UPDATE attempts SET feedback = 'copied value' WHERE attempt_id = ?").run(first);
    copied.close();
    const report = reportOf("/repo", from, to, undefined, true);
    assert.deepEqual(report.feedback, [
      { attemptId: first, orderId: "t/first", taskId: "t/first#1", role: "implementer", harness: null,
        result: "reported", endedAt: new Date(from).toISOString(), refusedCalls: 0, note },
      { attemptId: tied, orderId: "t/alpha", taskId: "t/alpha#1", role: "implementer", harness: null,
        result: "reported", endedAt: "2026-01-01T12:00:00.000Z", refusedCalls: null, note: "tie note" },
      { attemptId: second, orderId: "t/second", taskId: "t/second#1", role: "implementer", harness: null,
        result: "reported", endedAt: "2026-01-01T12:00:00.000Z", refusedCalls: null, note: "second note" },
    ]);
    assert.ok(!("feedback" in report.previous!));
    const text = reportText(report);
    assert.match(text, /refused calls: 0, note: "marker\\nAgent feedback\\r  - forged\\t\\u0000\\u0085\\u2028\\u202e"/);
    assert.match(text, /refused calls: not recorded, note: "second note"/);
    assert.equal(text.split("\n").filter((line) => line === "Agent feedback").length, 1);
    const empty = reportOf("/repo", to + 1, to + 1000);
    assert.ok(!("feedback" in JSON.parse(JSON.stringify(empty))));
    assert.ok(!reportText(empty).includes("Agent feedback"));
  } finally {
    if (db.isOpen) db.close();
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

/** Runs with its own state directory. */
async function withState(name: string, run: (paths: ReturnType<typeof statePaths>) => unknown) {
  const previous = { CHURN_STATE_DIR: process.env.CHURN_STATE_DIR, CHURN_CONFIG_DIR: process.env.CHURN_CONFIG_DIR,
    HC_SESSION: process.env.HC_SESSION };
  process.env.CHURN_STATE_DIR = join(root, name);
  process.env.CHURN_CONFIG_DIR = join(root, "config");
  process.env.HC_SESSION = "test-report-records";
  try {
    await run(statePaths(process.env));
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test("stored and worker notes make one ledger", () => withState("ledger", (paths) => {
  const from = Date.parse("2026-01-01T00:00:00.000Z");
  const to = Date.parse("2026-01-02T00:00:00.000Z");
  const start = new Date(from).toISOString();
  const noon = "2026-01-01T12:00:00.000Z";
  const db = openDb(paths.db);
  const claim = claimAttempt(db, { factory: "t", repo: "/repo", slug: "one", title: "one", goal: "g", definitionHash: "h",
    role: "implementer", checks: [], minutes: 1, lastRunDir: 0, runDir: paths.attempt });
  assert.ok("attemptId" in claim);
  recordResult(db, claim.attemptId, { result: "reported", outcome: "done", summary: "s", feedback: "WISH: worker",
    changedLines: 0, endedAt: noon });
  const at = (text: string, recordedAt: string) =>
    db.prepare("UPDATE feedback_notes SET recorded_at = ? WHERE note = ?").run(recordedAt, text);
  addDriverNote(db, { repo: "/repo", runId: "s", text: "WISH: twice" });
  addDriverNote(db, { repo: "/repo", runId: "s", text: "WISH: twice" });
  at("WISH: twice", "2026-01-01T06:00:00.000Z");
  for (const role of ["curator", "foreman", "lead"] as const) {
    putRunNote(db, { role, repo: "/repo", runId: role, text: `WISH: ${role}` });
  }
  at("WISH: curator", start);
  at("WISH: foreman", "2026-01-01T18:00:00.000Z");
  at("WISH: lead", new Date(to).toISOString());
  addDriverNote(db, { repo: "/other", runId: "s", text: "WISH: other" });
  at("WISH: other", noon);
  db.close();
  const copyDir = join(root, "ledger", "projects", "copy");
  mkdirSync(copyDir, { recursive: true });
  copyFileSync(paths.db, join(copyDir, "churn.sqlite"));

  const report = reportOf("/repo", from, to);
  assert.deepEqual(report.feedback!.map((entry) => [entry.role, entry.note]), [
    ["curator", "WISH: curator"], ["driver", "WISH: twice"], ["driver", "WISH: twice"],
    ["implementer", "WISH: worker"], ["foreman", "WISH: foreman"],
  ]);
  const text = reportText(report);
  assert.match(text, /role: curator, run: curator, recorded: 2026-01-01T00:00:00\.000Z, note: "WISH: curator"/);
  assert.equal(text.split("\n").filter((line) => line === "Agent feedback").length, 1);
}));

test("the recap lists worker and driver notes of its project and window", () => withState("recap", async (paths) => {
  const from = "2026-01-01T00:00:00.000Z";
  const noon = "2026-01-01T12:00:00.000Z";
  const to = "2026-01-02T00:00:00.000Z";
  const db = openDb(paths.db);
  const worker = (slug: string, repo: string, endedAt: string) => {
    const claim = claimAttempt(db, { factory: "t", repo, slug, title: slug, goal: "g", definitionHash: "h",
      role: "implementer", checks: [], minutes: 1, lastRunDir: 0, runDir: paths.attempt });
    assert.ok("attemptId" in claim);
    recordResult(db, claim.attemptId, { result: "reported", outcome: "done", summary: "s", feedback: `WISH: worker ${slug}`,
      changedLines: 0, endedAt });
    return claim.attemptId;
  };
  const driver = (text: string, repo: string, recordedAt: string) => {
    addDriverNote(db, { repo, runId: "s", text });
    db.prepare("UPDATE feedback_notes SET recorded_at = ? WHERE note = ?").run(recordedAt, text);
  };
  const attemptId = worker("inside", "/repo", from);
  worker("boundary", "/repo", to);
  worker("foreign", "/other", noon);
  driver("WISH: driver inside", "/repo", noon);
  driver("WISH: driver boundary", "/repo", to);
  driver("WISH: driver foreign", "/other", noon);
  const noteId = db.prepare("SELECT note_id FROM feedback_notes WHERE note = 'WISH: driver inside'").get()!.note_id;
  db.close();

  const recap = async (json: boolean) => {
    let output = "";
    await recapCommand({ json }, {
      checkout: () => "/repo", clock: () => new Date(to), card: async () => ({ path: "card", models: {} }),
      print: (text) => { output = text; },
    });
    return output;
  };
  const { feedback } = JSON.parse(await recap(true));
  assert.deepEqual(feedback, { count: 2, gaps: [], items: [
    { attemptId, orderId: "t/inside", taskId: "t/inside#1", role: "implementer", harness: null, result: "reported",
      endedAt: from, refusedCalls: null, note: "WISH: worker inside" },
    { noteId, role: "driver", runId: "s", orderId: null, requestId: null, recordedAt: noon, note: "WISH: driver inside" },
  ] });
  const text = await recap(false);
  assert.deepEqual(text.split("\nAgent feedback\n")[1]!.split("\n\n")[0]!.split("\n"), [
    `  - ${attemptId}, order: t/inside, task: t/inside#1, role: implementer, harness: not recorded, result: reported, ` +
      `ended: ${from}, refused calls: not recorded, note: "WISH: worker inside"`,
    `  - ${noteId}, role: driver, session: s, recorded: ${noon}, note: "WISH: driver inside"`,
  ]);
}));

test("a project with only notes is reported and recapped", () => withState("only-notes", async (paths) => {
  const db = openDb(paths.db);
  addDriverNote(db, { repo: "/only", runId: "s", text: "WISH: only a note" });
  // Without a project, as the dashboard reads, a note adds none.
  assert.deepEqual(recapRead(db).repos, []);
  db.close();
  const to = Date.now() + 1000;
  assert.deepEqual(reportOf("/only", 0, to).feedback!.map((entry) => entry.note), ["WISH: only a note"]);
  let output = "";
  await recapCommand({ json: true }, {
    checkout: () => "/only", clock: () => new Date(to), card: async () => ({ path: "card", models: {} }),
    print: (text) => { output = text; },
  });
  const { feedback } = JSON.parse(output);
  assert.deepEqual([feedback.count, feedback.items[0].note, feedback.gaps], [1, "WISH: only a note", []]);
}));

test("a store from before the table still reports worker feedback", () => withState("before-notes", (paths) => {
  const version = migrations.length - 1;
  const old = openLegacyDb(paths.db, version);
  old.exec(
    `INSERT INTO orders (order_id, factory, repo, slug, title, goal, state, branch, definition_hash, created_at, updated_at)
       VALUES ('o', 't', '/repo', 's', 's', 'g', 'merged', 'b', 'h', 'at', 'at');
     INSERT INTO tasks (task_id, order_id, n, role, brief, state, checks, created_at, updated_at)
       VALUES ('o#1', 'o', 1, 'implementer', 'b', 'passed', '[]', 'at', 'at');
     INSERT INTO attempts (attempt_id, order_id, task_id, starter_pid, run_dir, result, minutes, started_at, ended_at, feedback)
       VALUES ('a', 'o', 'o#1', 1, '/run', 'reported', 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z',
         'WISH: kept');`,
  );
  old.close();

  const report = reportOf("/repo", 0, Date.now());
  assert.deepEqual(report.feedback!.map((entry) => entry.note), ["WISH: kept"]);
  const db = openAsIs(paths.db);
  assert.equal(db.prepare("SELECT version FROM schema_version").get()!.version, version);
  db.close();
}));

test("an order has landed lines only when it merged at the commit of its landing record", () => {
  const db = openDb(join(root, "landed.sqlite"));
  const { orderId } = createOrder(db, {
    factory: "t", repo: "/repo", slug: "one", title: "one", goal: "g", direct: true, definitionHash: "h",
  });
  setDefaultLanding(db, orderId, { attemptId: "a", target: "main", commit: "c", homeCommit: null, changedLines: 12,
    firstPass: true });
  const landed = () => reportRecords(db, "/repo").orders[0]!.landedLines;
  assert.equal(landed(), null);
  setMerged(db, orderId, "other");
  assert.equal(landed(), null);
  db.prepare("UPDATE orders SET merged_commit = 'c' WHERE order_id = ?").run(orderId);
  assert.equal(landed(), 12);
  db.close();
});

test("a restored metric fills only what the landing at the merged commit did not observe", () => {
  const db = openDb(join(root, "restored.sqlite"));
  const make = (slug: string, homePatch = false) => createOrder(db, {
    factory: "t", repo: "/repo", slug, title: slug, goal: "g", direct: true, definitionHash: "h",
    homePatch, homeCommit: homePatch ? "home" : null,
  }).orderId;
  const restore = (orderId: string, metric: "changed_lines" | "first_pass", value: number, commit = "c") =>
    setRestoredMetric(db, orderId, { commit, metric, value, source: "group_records", base: null, target: null });
  const read = (orderId: string) => {
    const order = reportRecords(db, "/repo").orders.find((found) => found.orderId === orderId)!;
    return [order.landedLines, order.restoredLines, order.firstPass, order.restoredFirstPass];
  };

  const observed = make("observed");
  setDefaultLanding(db, observed, {
    attemptId: "a", target: "main", commit: "c", homeCommit: null, changedLines: 0, firstPass: null,
  });
  assert.equal(restore(observed, "first_pass", 0), false);
  setMerged(db, observed, "c");
  assert.equal(restore(observed, "first_pass", 0, "other"), false);
  assert.equal(restore(observed, "changed_lines", 5), false);
  assert.equal(restore(observed, "first_pass", 0), true);
  assert.equal(restore(observed, "first_pass", 1), false);
  assert.deepEqual(read(observed), [0, null, null, 0]);

  const patch = make("patch", true);
  setMerged(db, patch, "c");
  assert.equal(restore(patch, "changed_lines", 5), false);

  const bare = make("bare");
  setMerged(db, bare, "c");
  assert.equal(restore(bare, "changed_lines", 0), true);
  assert.deepEqual(read(bare), [null, 0, null, null]);
  // A value of another commit of the order is not read.
  db.prepare("UPDATE orders SET merged_commit = 'd' WHERE order_id = ?").run(bare);
  assert.deepEqual(read(bare), [null, null, null, null]);
  db.close();
});
