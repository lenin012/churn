import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import type { Role, UserConfig } from "@churn/contracts";
import { observeChecks, observeReviewFindings, observeRun, observeSkillUse, prepareReviewInput } from "../../src/skill-eval-observations.ts";
import type { observeRoleSettlement } from "../../src/attempt.ts";
import { parseScenarios } from "../../src/skill-eval-input.ts";
import type { guardedRunCheck } from "../../src/checks.ts";
import { createTrialLedger, executeSkillTrials, planSkillTrials, readTrialLedger, settleTrialEntry } from "../../src/skill-eval-trials.ts";
import type { runIsolatedRole } from "../../src/isolated-role-run.ts";
import type { Factory } from "../../src/start.ts";

test("execution visits each persisted arm once and saves scoped results and refusals", async () => {
  const dir = await mkdtemp(join(tmpdir(), "trial-execution-"));
  try {
    const skill = { name: "candidate", files: { "SKILL.md": "content" } };
    const role: Role = { name: "implementer", kind: "implement", instructions: "goal",
      harness: { type: "codex", model: "model", effort: "high" }, guidance: [], secrets: [],
      permissions: { access: "write", unlisted: "deny", allow: [], deny: [] }, limits: { minutes: 5 },
      mcpServers: {}, skills: [skill], setupCommands: [], hooks: [] };
    const scenarios = parseScenarios({ one: { title: "One", brief: "brief", kind: "fits", checks: [] } },
      {}, () => "base", (id) => id);
    const plan = planSkillTrials(scenarios, { candidate: skill, role, placement: "shared", recipients: [role.name] }, 2);
    const installed = { name: "candidate", files: { "SKILL.md": "installed baseline" } };
    const collision = planSkillTrials(scenarios, { candidate: skill, role, placement: "outside", recipients: [role.name], baselineSkill: installed }, 1);
    assert.deepEqual(collision.trials[0]!.role.skills, [skill]);
    assert.deepEqual(collision.trials[1]!.role.skills, [installed]);
    const path = createTrialLedger(dir, dir, dir, plan);
    const requests: { commit: string; brief: string; role: Role; id: string }[] = [];
    const settled: Awaited<ReturnType<typeof observeRoleSettlement>> = { result: "reported", feedback: undefined,
      commit: undefined, notStarted: undefined, direction: undefined,
      summary: { result: "reported", outcome: "done", denied: [], changedLines: 2, exitCode: 0, signal: null,
        startedAt: "2027-01-01T00:00:00Z", endedAt: "2027-01-01T00:00:01Z" } };
    const run: typeof runIsolatedRole = async (input) => {
      const id = String(requests.length);
      requests.push({ commit: input.commit, brief: input.brief, role: input.role, id });
      if (id === "2") throw new Error("refused");
      return input.consume(settled, { id, worktree: `/checkout/${id}`, runDir: `/run/${id}`, transcriptPath: `/transcript/${id}` });
    };
    await executeSkillTrials({ path, repo: dir, candidate: skill.name, card: { path: "fixture", models: {} },
      factory: { config: {}, definition: { account: "a", checks: {} } } as unknown as Factory, run,
      checks: async (_scenario, checkout) => { if (checkout.endsWith("/3")) throw new Error("unavailable");
        return [{ name: "unit", verdict: "passed" }]; }, skillUse: async () => "used",
    });
    assert.equal(requests.length, 4);
    assert.deepEqual(requests.map((request) => request.id), ["0", "1", "2", "3"]);
    assert.deepEqual({ ...requests[0], id: "1", role: requests[1]!.role }, requests[1]);
    assert.deepEqual(requests[0]!.role.skills, [skill]);
    assert.deepEqual(requests[1]!.role.skills, []);
    const ledger = readTrialLedger(path);
    assert.deepEqual(ledger.entries.map((row) => [row.trial.status, row.review?.status]),
      [["complete", "incomplete"], ["complete", "incomplete"], ["refused", "incomplete"], ["incomplete", "incomplete"]]);
    const first = ledger.entries[0]!.trial;
    assert.equal(first.status, "complete");
    if (first.status === "complete") {
      assert.equal(first.measurements.skillUse, "used");
      assert.equal(first.measurements.run.changedLines, 2);
      assert.deepEqual(first.measurements.checks, [{ name: "unit", verdict: "passed" }]);
    }
    const partial = ledger.entries[3]!.trial;
    assert.equal(partial.status, "incomplete");
    if (partial.status === "incomplete") assert.equal(partial.measurements?.run.changedLines, 2);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("an aborted evaluation opens no further arm and settles every entry", async () => {
  const dir = await mkdtemp(join(tmpdir(), "trial-abort-"));
  try {
    const skill = { name: "candidate", files: { "SKILL.md": "content" } };
    const role: Role = { name: "implementer", kind: "implement", instructions: "goal",
      harness: { type: "codex", model: "model", effort: "high" }, guidance: [], secrets: [],
      permissions: { access: "write", unlisted: "deny", allow: [], deny: [] }, limits: { minutes: 5 },
      mcpServers: {}, skills: [skill], setupCommands: [], hooks: [] };
    const scenarios = parseScenarios({ one: { title: "One", brief: "brief", kind: "fits", checks: [] } },
      {}, () => "base", (id) => id);
    const path = createTrialLedger(dir, dir, dir,
      planSkillTrials(scenarios, { candidate: skill, role, placement: "shared", recipients: [role.name] }, 2));
    const controller = new AbortController();
    let launches = 0;
    await executeSkillTrials({ path, repo: dir, candidate: skill.name, card: { path: "fixture", models: {} },
      factory: { config: {}, definition: { account: "a", checks: {} } } as unknown as Factory, signal: controller.signal,
      run: async (input) => {
        launches++;
        assert.equal(input.signal, controller.signal);
        controller.abort();
        throw new Error("isolated run cancelled");
      } });
    assert.equal(launches, 1);
    assert.deepEqual(readTrialLedger(path).entries.map((row) => [row.trial.status, row.review?.status]),
      Array(4).fill(["interrupted", "interrupted"]));
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("trial ledgers retain frozen plans and independently settled measurements", async () => {
  const dir = await mkdtemp(join(tmpdir(), "trial-ledger-"));
  try {
    const skill = { name: "candidate", files: { "SKILL.md": "content" } };
    const role: Role = { name: "implementer", kind: "implement", instructions: "goal",
      harness: { type: "codex", model: "model", effort: "high" }, guidance: [], secrets: [],
      permissions: { access: "write", unlisted: "deny", allow: [], deny: [] }, limits: { minutes: 5 },
      mcpServers: {}, skills: [skill], setupCommands: [], hooks: [] };
    const scenarios = parseScenarios({ one: { title: "One", brief: "brief", kind: "fits", checks: [] } },
      {}, () => "base", (id) => id);
    const plan = planSkillTrials(scenarios, { candidate: skill, role, placement: "shared", recipients: [role.name] }, 1);
    const path = createTrialLedger(dir, dir, dir, plan);
    plan.trials[0]!.scenario.brief = "changed";
    assert.equal(readTrialLedger(path).plan.trials[0]!.scenario.brief, "brief");
    assert.deepEqual(readTrialLedger(path).entries.map((row) => [row.trial.status, row.review?.status]),
      [["pending", "pending"], ["pending", "pending"]]);
    const run = observeRun(undefined, "codex", { path: "fixture", models: {} });
    const measurements = { run: { ...run, transcript: "SECRET TRANSCRIPT" }, skillUse: "unknown" as const,
      checks: [{ name: "unit", verdict: "unknown" as const, reason: "install failed", error: "SECRET ERROR" }],
      env: "SECRET ENV" };
    settleTrialEntry(path, 0, "trial", { status: "complete", measurements });
    const settledTrial = readTrialLedger(path).entries[0]!.trial;
    assert.deepEqual("measurements" in settledTrial && settledTrial.measurements?.checks,
      [{ name: "unit", verdict: "unknown", reason: "install failed" }]);
    settleTrialEntry(path, 0, "review", { status: "complete", measurements: { run, findings: { total: 0, required: 0 } } });
    settleTrialEntry(path, 1, "trial", { status: "refused" });
    assert.throws(() => settleTrialEntry(path, 1, "trial", { status: "interrupted" }), /not pending/);
    const partial = readTrialLedger(path);
    assert.equal(partial.entries[1]!.review!.status, "pending");
    assert.doesNotMatch(await readFile(path, "utf8"), /SECRET/);
    settleTrialEntry(path, 1, "review", { status: "incomplete" });
    assert.deepEqual(readTrialLedger(path).entries.map((row) => [row.trial.status, row.review?.status]),
      [["complete", "complete"], ["refused", "incomplete"]]);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("paired plans snapshot scenarios and roles with only the candidate differing", () => {
  const candidateSkill = { name: "candidate", files: { "SKILL.md": "candidate contents" } };
  const other = { name: "other", files: { "SKILL.md": "other contents" } };
  const role: Role = { name: "implementer", kind: "implement", instructions: "instructions",
    harness: { type: "codex", model: "model", effort: "high" }, guidance: [], secrets: [],
    permissions: { access: "write", unlisted: "deny", allow: [], deny: [] }, limits: { minutes: 5 },
    mcpServers: {}, skills: [candidateSkill, other], setupCommands: [], hooks: [] };
  const placement = { candidate: candidateSkill, placement: "shared" as const, recipients: [role.name], role };
  const scenarios = parseScenarios({ one: { title: "One", brief: "first", kind: "fits", checks: ["unit"] },
    two: { title: "Two", brief: "second", kind: "control", checks: [] } },
  { unit: { run: "original", timeoutMinutes: 1, required: true } }, () => "base", (id) => id);
  const plan = planSkillTrials(scenarios, placement, 3);
  assert.equal(plan.trials.length, 12);
  assert.equal(plan.reviewOpportunities, 12);
  for (let i = 0; i < plan.trials.length; i += 2) {
    const withSkill = plan.trials[i]!;
    const without = plan.trials[i + 1]!;
    assert.equal(withSkill.arm, "with");
    assert.equal(without.arm, "without");
    assert.deepEqual(withSkill.scenario, without.scenario);
    assert.equal(withSkill.repeat, without.repeat);
    assert.deepEqual(withSkill.role.skills, [candidateSkill, other]);
    assert.deepEqual(without.role.skills, [other]);
    assert.deepEqual({ ...withSkill.role, skills: without.role.skills }, without.role);
    assert.equal(withSkill.review, true);
  }
  role.harness.model = "changed";
  other.files["SKILL.md"] = "changed";
  scenarios[0]!.checks.unit!.run = "changed";
  assert.equal(plan.trials[0]!.role.harness.model, "model");
  assert.equal(plan.trials[0]!.role.skills[1]!.files["SKILL.md"], "other contents");
  assert.equal(plan.trials[0]!.scenario.checks.unit!.run, "original");
  plan.trials[0]!.role.skills[0]!.files["SKILL.md"] = "trial change";
  assert.equal(plan.trials[2]!.role.skills[0]!.files["SKILL.md"], "candidate contents");
  assert.equal(candidateSkill.files["SKILL.md"], "candidate contents");
  role.permissions.access = "read";
  assert.equal(planSkillTrials(scenarios, placement, 1).reviewOpportunities, 0);
  assert.throws(() => planSkillTrials(scenarios, placement, 0), /positive integer/);
  assert.throws(() => planSkillTrials(scenarios, { ...placement, recipients: [] }, 1), /cannot receive/);
});

test("available results receive one neutral read-only isolated review", async () => {
  const dir = await mkdtemp(join(tmpdir(), "trial-reviews-"));
  const state = await mkdtemp(join(tmpdir(), "trial-review-state-"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
  try {
    git("init", "-q");
    git("config", "user.name", "Fixture");
    git("config", "user.email", "fixture@example.test");
    git("config", "commit.gpgsign", "false");
    await writeFile(join(dir, "file"), "base\n");
    git("add", "file");
    git("commit", "-qm", "base");
    const base = git("rev-parse", "HEAD");
    await writeFile(join(dir, "file"), "result\n");
    const skill = { name: "candidate", files: { "SKILL.md": "content" } };
    const role: Role = { name: "implementer", kind: "implement", instructions: "goal",
      harness: { type: "codex", model: "model", effort: "high" }, guidance: [], secrets: [],
      permissions: { access: "write", unlisted: "deny", allow: [], deny: [] }, limits: { minutes: 5 },
      mcpServers: {}, skills: [skill], setupCommands: [], hooks: [] };
    const reviewer: Role = { ...structuredClone(role), name: "reviewer", kind: "review", skills: [] };
    const scenarios = parseScenarios({ one: { title: "One", brief: "Implement goal", kind: "fits", checks: [] } },
      {}, () => base, (id) => id);
    const plan = planSkillTrials(scenarios, { candidate: skill, role, placement: "shared", recipients: [role.name] }, 1);
    const path = createTrialLedger(state, dir, dir, plan);
    const settled: Awaited<ReturnType<typeof observeRoleSettlement>> = { result: "reported", feedback: undefined,
      commit: undefined, notStarted: undefined, direction: undefined,
      summary: { result: "reported", outcome: "done", denied: [], changedLines: 1, exitCode: 0, signal: null,
        startedAt: "", endedAt: "" } };
    const requests: { role: Role; brief: string; commit: string }[] = [];
    const checked: [string, unknown][] = [];
    const run: typeof runIsolatedRole = async (input) => {
      requests.push({ role: input.role, brief: input.brief, commit: input.commit });
      checked.push([input.role.name, input.checks]);
      const result = input.role.name === "reviewer" ? { ...settled, summary: { ...settled.summary, outcome: "approve" as const, findings: [] } } : settled;
      return input.consume(result, { id: "fresh", worktree: dir, runDir: "/private/trial" });
    };
    const factory = { config: {}, definition: { account: "a", checks: {}, roles: { reviewer }, stages: {
      review: { role: "reviewer", gate: { openOn: ["approve", "changes_requested", "too_large"] }, to: [] },
    } } } as unknown as Factory;
    await executeSkillTrials({ path, repo: dir, candidate: skill.name, card: { path: "fixture", models: {} },
      factory, run, checks: async () => [], skillUse: async () => "unknown" });
    const reviews = requests.filter((request) => request.role.name === "reviewer");
    assert.equal(reviews.length, 2);
    // Only a trial's worker is given the scenario's checks.
    for (const [name, checks] of checked) assert.deepEqual(checks, name === "reviewer" ? undefined : {});
    assert.equal(reviews[0]!.role.permissions.access, "read");
    assert.equal(reviews[0]!.commit, base);
    assert.equal(reviews[0]!.brief, reviews[1]!.brief);
    assert.match(reviews[0]!.brief, /result/);
    assert.ok(!reviews[0]!.brief.includes(dir));
    assert.ok(!reviews[0]!.brief.includes("/private/trial"));
    assert.deepEqual(readTrialLedger(path).entries.map((entry) => entry.review?.status), ["complete", "complete"]);
  } finally { await rm(dir, { recursive: true, force: true }); await rm(state, { recursive: true, force: true }); }
});

test("only a trial whose worker never started is refused, and says why", async () => {
  const dir = await mkdtemp(join(tmpdir(), "trial-outcomes-"));
  const state = await mkdtemp(join(tmpdir(), "trial-outcome-state-"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
  try {
    git("init", "-q");
    git("config", "user.name", "Fixture");
    git("config", "user.email", "fixture@example.test");
    git("config", "commit.gpgsign", "false");
    await writeFile(join(dir, "file"), "base\n");
    git("add", "file");
    git("commit", "-qm", "base");
    const base = git("rev-parse", "HEAD");
    const skill = { name: "candidate", files: { "SKILL.md": "content" } };
    const role: Role = { name: "implementer", kind: "implement", instructions: "goal",
      harness: { type: "codex", model: "model", effort: "high" }, guidance: [], secrets: [],
      permissions: { access: "write", unlisted: "deny", allow: [], deny: [] }, limits: { minutes: 5 },
      mcpServers: {}, skills: [skill], setupCommands: [], hooks: [] };
    const reviewer: Role = { ...structuredClone(role), name: "reviewer", kind: "review", skills: [] };
    const scenarios = parseScenarios({ one: { title: "One", brief: "brief", kind: "fits", checks: [] } },
      {}, () => base, (id) => id);
    const plan = planSkillTrials(scenarios, { candidate: skill, role, placement: "shared", recipients: [role.name] }, 1);
    const summary = { denied: [], changedLines: 3, exitCode: 0, signal: null, startedAt: "", endedAt: "" };
    const settled = (result: string, outcome?: "needs_input" | "failed"): Awaited<ReturnType<typeof observeRoleSettlement>> => ({
      result, feedback: undefined, commit: undefined, direction: undefined,
      notStarted: result === "not_started" ? "the agent exited early" : undefined,
      summary: { ...summary, result, ...(outcome && { outcome }) } });
    const approval = { ...settled("reported"), summary: { ...summary, result: "reported", outcome: "approve" as const, findings: [] } };
    const evaluate = async (trial: { launches: boolean; result: Awaited<ReturnType<typeof observeRoleSettlement>> | Error },
      { reviewers = true, review = approval as typeof approval | Error } = {}) => {
      const path = createTrialLedger(state, dir, dir, plan);
      const lines: string[] = [];
      let reviews = 0;
      const run: typeof runIsolatedRole = async (input) => {
        const checkout = { id: "fresh", worktree: dir, runDir: "/private/trial" };
        if (input.role.name === "reviewer") {
          reviews++;
          if (review instanceof Error) throw review;
          return input.consume(review, checkout);
        }
        if (trial.launches) input.launched!();
        if (trial.result instanceof Error) throw trial.result;
        return input.consume(trial.result, checkout);
      };
      const factory = { config: {}, definition: { account: "a", checks: {}, roles: reviewers ? { reviewer } : {}, stages: reviewers ? {
        review: { role: "reviewer", gate: { openOn: ["approve", "changes_requested", "too_large"] }, to: [] },
      } : {} } } as unknown as Factory;
      await executeSkillTrials({ path, repo: dir, candidate: skill.name, card: { path: "fixture", models: {} },
        factory, run, checks: async () => [], skillUse: async () => "unknown", report: (line) => lines.push(line) });
      const { entries } = readTrialLedger(path);
      return { entries, lines, reviews, statuses: entries.map((row) => [row.trial.status, row.review?.status]) };
    };
    const both = (trial: string, review: string) => [[trial, review], [trial, review]];
    const measured = (entry: Awaited<ReturnType<typeof evaluate>>["entries"][number]) =>
      "measurements" in entry.trial ? entry.trial.measurements?.run : undefined;

    const cleanup = new AggregateError([new Error("checkout placement failed: cannot use x: gone\nfatal: no"),
      new Error("cleanup")], "isolated checkout cleanup failed");
    const thrown = await evaluate({ launches: false, result: cleanup });
    assert.deepEqual(thrown.statuses, both("refused", "incomplete"));
    assert.equal(thrown.lines.length, 2);
    assert.match(thrown.lines[0]!, /scenario one, arm with, repeat 1 refused: .*checkout placement failed: cannot use x: gone fatal: no$/);
    assert.match(thrown.lines[1]!, /arm without, repeat 1 refused: /);

    const unstarted = await evaluate({ launches: false, result: settled("not_started") });
    assert.deepEqual(unstarted.statuses, both("refused", "incomplete"));
    assert.match(unstarted.lines[0]!, /refused: the agent exited early$/);

    const unseen = await evaluate({ launches: true, result: settled("not_started") });
    assert.deepEqual(unseen.statuses, both("incomplete", "incomplete"));
    assert.equal(measured(unseen.entries[0]!)?.result, "not_started");
    assert.equal(unseen.reviews, 0);
    assert.deepEqual(unseen.lines, []);

    const silent = await evaluate({ launches: true, result: settled("no_report") });
    assert.deepEqual(silent.statuses, both("incomplete", "complete"));
    assert.equal(measured(silent.entries[0]!)?.changedLines, 3);
    assert.equal(silent.reviews, 2);

    const crashed = await evaluate({ launches: true, result: new Error("lost") });
    assert.deepEqual(crashed.statuses, both("incomplete", "incomplete"));
    assert.deepEqual(crashed.lines, []);

    for (const outcome of ["needs_input", "failed"] as const) {
      const reported = await evaluate({ launches: true, result: settled("reported", outcome) }, { reviewers: false });
      assert.deepEqual(reported.statuses, both("complete", "incomplete"));
      assert.equal(measured(reported.entries[0]!)?.outcome, outcome);
      assert.equal(measured(reported.entries[0]!)?.changedLines, 3);
    }

    const unreviewed = await evaluate({ launches: true, result: settled("no_report") }, { review: new Error("no reviewer slot") });
    assert.deepEqual(unreviewed.statuses, both("incomplete", "incomplete"));
    assert.match(unreviewed.lines[0]!, /review incomplete: .*no reviewer slot/);
  } finally { await rm(dir, { recursive: true, force: true }); await rm(state, { recursive: true, force: true }); }
});

test("cold review finding counts require an available diff and a valid settled report", () => {
  const review: Awaited<ReturnType<typeof observeRoleSettlement>> = {
    result: "reported", feedback: undefined, commit: undefined, notStarted: undefined, direction: undefined,
    summary: { result: "reported", outcome: "approve", findings: [], denied: [], changedLines: 0,
      exitCode: 0, signal: null, startedAt: "", endedAt: "" },
  };
  assert.deepEqual(observeReviewFindings(true, review), { total: 0, required: 0 });
  assert.equal(observeReviewFindings(false, review), null);
  assert.equal(observeReviewFindings(true, undefined), null);
  assert.equal(observeReviewFindings(true, { ...review, result: "not_started" }), null);
  const finding = { id: "F1", file: "src/a.ts", startLine: 1, endLine: 1, kind: "wrong-behavior" as const,
    required: true, text: "Wrong result", state: "open" as const };
  assert.deepEqual(observeReviewFindings(true, { ...review, summary: { ...review.summary,
    outcome: "changes_requested", findings: [finding, { ...finding, id: "F2", required: false }] } }),
  { total: 2, required: 1 });
  assert.equal(observeReviewFindings(true, { ...review, summary: { ...review.summary, findings: [finding] } }), null);
  assert.equal(observeReviewFindings(true, { ...review, summary: { ...review.summary, findings: undefined } }), null);
  assert.equal(observeReviewFindings(true, { ...review, summary: { ...review.summary, outcome: "needs_input" } }), null);
  assert.equal(observeReviewFindings(true, { ...review, summary: { ...review.summary,
    outcome: "changes_requested", findings: [{ ...finding, endLine: 0 }] } }), null);
});

test("cold review input is arm-neutral and captures the complete working result", async () => {
  const dir = await mkdtemp(join(tmpdir(), "review-fixture-"));
  const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  try {
    git(dir, "init", "-q");
    git(dir, "config", "user.name", "Fixture");
    git(dir, "config", "user.email", "fixture@example.test");
    git(dir, "config", "commit.gpgsign", "false");
    await writeFile(join(dir, "tracked"), "base\n");
    git(dir, "add", "tracked");
    git(dir, "commit", "-qm", "base");
    const base = git(dir, "rev-parse", "HEAD");
    await writeFile(join(dir, "tracked"), "committed\n");
    git(dir, "commit", "-qam", "result");
    await writeFile(join(dir, "staged"), "staged content\n");
    git(dir, "add", "staged");
    await writeFile(join(dir, "tracked"), "unstaged content\n");
    await writeFile(join(dir, "new"), "untracked content\n");
    const before = git(dir, "status", "--porcelain");
    const first = prepareReviewInput("Implement the goal", dir, base);
    const second = prepareReviewInput("Implement the goal", dir, base);
    assert.deepEqual(first, second);
    assert.equal(first.available, true);
    for (const text of ["unstaged content", "staged content", "untracked content"]) assert.match(first.brief, new RegExp(text));
    assert.doesNotMatch(first.brief, /committed\n/);
    assert.ok(!first.brief.includes(dir));
    assert.equal(git(dir, "status", "--porcelain"), before);
    const unavailable = prepareReviewInput("Implement the goal", dir, "invalid");
    assert.equal(unavailable.available, false);
    assert.match(unavailable.brief, /diff is unavailable/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("settled trial and review records retain usage provenance and unpriced parts", () => {
  const card = { path: "fixture", models: { main: {
    input_cost_per_token: 1, cache_read_input_token_cost: 2,
    cache_creation_input_token_cost: 3, output_cost_per_token: 4,
  } } };
  const settled: Awaited<ReturnType<typeof observeRoleSettlement>> = {
    result: "reported", feedback: undefined, commit: undefined, notStarted: undefined,
    summary: { result: "reported", outcome: "done", denied: [], changedLines: 7, exitCode: 0, signal: null,
      startedAt: "2027-01-01T00:00:00Z", endedAt: "2027-01-01T00:00:02Z" },
    direction: { todos: [], recentTools: [], denied: [], refusedCalls: 0, lowerBound: false,
      tokens: { input: 3, cacheRead: 4, cacheCreation: 0, output: 5 },
      modelParts: [{ model: "main", tokens: { input: 3, cacheRead: 4, cacheCreation: 0, output: 5 } }] },
  };
  const record = observeRun(settled, "codex", card);
  assert.equal(record.outcome, "done");
  assert.equal(record.elapsedMs, 2000);
  assert.equal(record.changedLines, 7);
  assert.deepEqual(record.usage, { provenance: "session_totals", models: [
    { model: "main", input: 3, cacheRead: 4, cacheCreation: 0, output: 5 },
  ] });
  assert.deepEqual(record.price, { usd: { input: 3, cacheRead: 8, cacheCreation: 0, output: 20 }, fiveMinuteRate: false, oneHourRate: false });
  const review = structuredClone(settled);
  review.direction!.lowerBound = true;
  review.direction!.modelParts!.push({ model: "unknown", tokens: { input: 1, cacheRead: 0, cacheCreation: 0, output: 0 } });
  assert.equal(observeRun(review, "codex", card).usage?.provenance, "lower_bound");
  assert.deepEqual(observeRun(review, "codex", card).price, { unpriced: "model not on the card" });
  assert.deepEqual(observeRun(undefined, "codex", card), { result: null, outcome: null, elapsedMs: null,
    changedLines: null, usage: null, price: { unpriced: "no tokens" } });
  assert.equal(JSON.parse(JSON.stringify(record)).usage.models[0].model, "main");
});

test("trial checks use frozen declarations and the filtered check environment", async () => {
  const config: UserConfig = {
    factories: [], trees: [], maxWorkers: 1, allowance: { claude: { slowPercent: 80, holdPercent: 95 } },
    accounts: { a: { env: {}, secretEnv: { ACCOUNT_SECRET: "source" }, dropEnv: ["DROP_*"] } }, secrets: {},
  };
  const declarations = {
    pass: { run: "trusted pass", timeoutMinutes: 1, required: true, inheritEnv: ["ALLOWED", "ACCOUNT_SECRET", "ROLE_SECRET", "DROP_ME", "CHURN_WORKER"] },
    fail: { run: "trusted fail", timeoutMinutes: 1, required: true },
    broken: { run: "trusted broken", timeoutMinutes: 1, required: true },
  };
  const [scenario] = parseScenarios({ one: { title: "One", brief: "", kind: "fits", checks: ["pass", "fail", "broken"] } },
    declarations, () => "base", (id) => id);
  declarations.pass.run = "forged command";
  const seen: { name: string; run: string; env: NodeJS.ProcessEnv; checkout: string }[] = [];
  const execute: typeof guardedRunCheck = async (check, checkout, _runDir, _log, env) => {
    seen.push({ name: check.name, run: check.run, env, checkout });
    if (check.name === "broken") throw new Error("unavailable");
    return { command: check.run, exitCode: check.name === "pass" ? 0 : 1, passed: check.name === "pass", timedOut: check.name === "fail", outputSha256: "hash" };
  };
  const results = await observeChecks(scenario!, "/result", "/logs", config, { account: "a", secrets: ["ROLE_SECRET"] },
    undefined, { PATH: "/bin", ALLOWED: "yes", ACCOUNT_SECRET: "x", ROLE_SECRET: "x", DROP_ME: "x", CHURN_WORKER: "x", OTHER: "x" }, execute);
  assert.deepEqual(results, [
    { name: "pass", verdict: "passed", timedOut: false },
    { name: "fail", verdict: "failed", timedOut: true },
    { name: "broken", verdict: "unknown" },
  ]);
  assert.deepEqual(seen.map(({ name, run, checkout }) => ({ name, run, checkout })), [
    { name: "pass", run: "trusted pass", checkout: "/result" },
    { name: "fail", run: "trusted fail", checkout: "/result" },
    { name: "broken", run: "trusted broken", checkout: "/result" },
  ]);
  assert.deepEqual(seen[0]!.env, { PATH: "/bin", ALLOWED: "yes" });
  assert.deepEqual(seen[1]!.env, { PATH: "/bin" });
  assert.throws(() => parseScenarios({ one: { title: "One", brief: "", kind: "fits", checks: ["forged"] } },
    declarations, () => "base", (id) => id), /invalid checks/);
  assert.deepEqual(await observeChecks({ ...scenario!, checks: {} }, "/result", "/logs", config,
    { account: "a", secrets: [] }, undefined, {}, execute), []);
});

test("install runs once before the scenario's checks, and nothing else runs unless it passes", async () => {
  const config: UserConfig = {
    factories: [], trees: [], maxWorkers: 1, allowance: { claude: { slowPercent: 80, holdPercent: 95 } },
    accounts: { a: { env: {}, secretEnv: {} } }, secrets: {},
  };
  const spec = (run: string) => ({ run, timeoutMinutes: 1, required: true });
  const install = { ...spec("trusted install"), inheritEnv: ["ALLOWED"] };
  const [scenario] = parseScenarios({ one: { title: "One", brief: "", kind: "fits", checks: ["unit", "install"] } },
    { unit: spec("unit"), install: spec("trusted install") }, () => "base", (id) => id);
  const passed = { command: "c", exitCode: 0, passed: true, timedOut: false, outputSha256: "hash" };
  const observe = async (outcome: object | Error, { checks = scenario!.checks, declared = true } = {}) => {
    const seen: { name: string; log: string; env: NodeJS.ProcessEnv }[] = [];
    const execute: typeof guardedRunCheck = async (check, _checkout, _runDir, log, env) => {
      seen.push({ name: check.name, log, env });
      if (log !== "/logs/check-install.log") return passed;
      if (outcome instanceof Error) throw outcome;
      return { ...passed, ...outcome };
    };
    const results = await observeChecks({ ...scenario!, checks }, "/result", "/logs", config,
      { account: "a", secrets: [] }, declared ? install : undefined, { PATH: "/bin", ALLOWED: "yes", OTHER: "x" }, execute);
    return { results, seen };
  };

  // The scenario names `install` too, and takes the run that was already made.
  const ok = await observe({});
  assert.deepEqual(ok.seen.map((run) => [run.name, run.log]),
    [["install", "/logs/check-install.log"], ["unit", "/logs/check-0.log"]]);
  assert.deepEqual(ok.seen[0]!.env, { PATH: "/bin", ALLOWED: "yes" });
  assert.deepEqual(ok.seen[1]!.env, { PATH: "/bin" });
  assert.deepEqual(ok.results.map((row) => [row.name, row.verdict]), [["unit", "passed"], ["install", "passed"]]);

  assert.deepEqual((await observe({}, { checks: {} })).seen, []);
  assert.deepEqual((await observe({}, { declared: false })).seen.map((run) => run.name), ["unit", "install"]);

  for (const [outcome, reason] of [
    [{ passed: false, exitCode: 1 }, "install failed"],
    [{ passed: false, timedOut: true }, "install timed out"],
    [{ passed: false, mutationReason: "SECRET" }, "install changed tracked files"],
    [new Error("SECRET"), "install could not start"],
  ] as const) {
    const failed = await observe(outcome);
    assert.deepEqual(failed.seen.map((run) => run.name), ["install"], reason);
    assert.deepEqual(failed.results,
      [{ name: "unit", verdict: "unknown", reason }, { name: "install", verdict: "unknown", reason }]);
  }
});

const candidate = { name: "durable-tasks", deliveredPath: "/run/skills/durable-tasks/SKILL.md" };
const claudeCall = (skill: string) => ({ type: "assistant", message: { content: [
  { type: "tool_use", id: "call", name: "Skill", input: { skill } },
] } });
const claudeResult = (error = false) => ({ type: "user", message: { content: [
  { type: "tool_result", tool_use_id: "call", is_error: error },
] } });
const codexCall = (cmd: string) => ({ type: "response_item", payload: {
  type: "function_call", name: "exec_command", call_id: "call", arguments: JSON.stringify({ cmd }),
} });
const codexResult = (code: number) => ({ type: "response_item", payload: {
  type: "function_call_output", call_id: "call", output: `Chunk ID: abc\nProcess exited with code ${code}\nFinal output:\ncontents`,
} });

test("skill use requires structured successful activity for the candidate", async () => {
  const dir = await mkdtemp(join(tmpdir(), "skill-use-"));
  const path = join(dir, "session.jsonl");
  const observe = async (harness: string, rows: unknown[], suffix = "\n") => {
    await writeFile(path, rows.map((row) => JSON.stringify(row)).join("\n") + suffix);
    return observeSkillUse(harness, path, candidate);
  };
  try {
    assert.equal(await observe("claude-code", [claudeCall(candidate.name), claudeResult()]), "used");
    assert.equal(await observe("claude-code", [claudeCall(candidate.name), claudeResult(true)]), "not_used");
    assert.equal(await observe("claude-code", [claudeCall("another"), claudeResult()]), "not_used");
    assert.equal(await observe("claude-code", [{ type: "assistant", message: { content: [{ type: "text", text: candidate.name }] } }]), "not_used");
    assert.equal(await observe("claude-code", [claudeCall(candidate.name)]), "unknown");
    const qualified = `plugin:${candidate.name}`;
    assert.equal(await observe("claude-code", [claudeCall(qualified), claudeResult()]), "used");
    assert.equal(await observe("claude-code", [claudeCall(`other:${candidate.name}`), claudeResult()]), "not_used");
    assert.equal(await observe("claude-code", [claudeCall(qualified), claudeResult(true)]), "not_used");
    assert.equal(await observe("claude-code", [claudeCall(qualified), { ...claudeResult(), toolDenialKind: "permission-rule" }]), "not_used");
    assert.equal(await observe("claude-code", [claudeCall(qualified)]), "unknown");
    assert.equal(await observe("codex", [codexCall(`cat ${candidate.deliveredPath}`), codexResult(0)]), "used");
    assert.equal(await observe("codex", [codexCall(`cat '${candidate.deliveredPath}'`), codexResult(1)]), "not_used");
    assert.equal(await observe("codex", [codexCall("cat /run/skills/another/SKILL.md"), codexResult(0)]), "not_used");
    assert.equal(await observe("codex", [codexCall(`sed -n '1,20p' ${candidate.deliveredPath}`), codexResult(0)]), "unknown");
    assert.equal(await observe("codex", [codexCall(`echo ${candidate.deliveredPath}`), codexResult(0)]), "not_used");
    assert.equal(await observe("codex", [codexCall(`cat ${candidate.deliveredPath}`)]), "unknown");
    assert.equal(await observe("codex", [codexCall(`cat ${candidate.deliveredPath}`), codexResult(0)], ""), "unknown");
    assert.equal(await observeSkillUse("pi", path, candidate), "unknown");
    assert.equal(await observeSkillUse("codex", join(dir, "missing"), candidate), "unknown");
    await writeFile(path, "not json\n");
    assert.equal(await observeSkillUse("codex", path, candidate), "unknown");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
