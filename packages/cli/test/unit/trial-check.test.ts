import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { check, trialCheck, trialChecksPath, type TrialChecks } from "../../src/check.ts";
import type { Check, guardedRunCheck } from "../../src/checks.ts";
import {
  isolatedCheckoutIntent, isolatedLaunchState, openDb, releaseIsolatedRun, reserveIsolatedRun, startIsolatedRun,
} from "../../src/db.ts";
import { workerChecks } from "../../src/start.ts";
import { pathsForNew } from "../../src/state.ts";

const spec = (name: string, more: Partial<Check> = {}): Check =>
  ({ name, run: name, timeoutMinutes: 1, required: true, ...more } as Check);
const unit = spec("unit", { level: "station", runFiles: { files: "checks/*.t", run: "unit-files" } });
const typecheck = spec("typecheck", { level: "station" });
const extra = spec("extra", { level: "station", workerDefault: false });
const full = spec("integration", { level: "full" });

/** A running trial: a run folder with a checkout, its context and its record, and a stand-in for running checks. */
function trial(t: TestContext, more: Partial<TrialChecks> = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "churn-trial-")));
  const old = { ...process.env };
  Object.assign(process.env, {
    CHURN_STATE_DIR: join(root, "state"), CHURN_CONFIG_DIR: join(root, "config"), HC_SESSION: "test",
  });
  t.after(() => {
    process.env = old;
    rmSync(root, { recursive: true, force: true });
  });
  const repo = join(root, "repo");
  const runDir = join(root, "run");
  const worktree = join(runDir, "checkout");
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trim();
  execFileSync("git", ["init", "-q", repo]);
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "Test");
  git("config", "commit.gpgsign", "false");
  mkdirSync(join(repo, "checks"));
  writeFileSync(join(repo, "checks/old.t"), "pass\n");
  git("add", "-A");
  git("commit", "-qm", "first");
  const base = git("rev-parse", "HEAD");
  mkdirSync(runDir);
  git("worktree", "add", "-q", "--detach", worktree, base);
  writeFileSync(join(worktree, "checks/new.t"), "pass\n");

  const context: TrialChecks = {
    id: "trial", repo, worktree, base, account: "a", homeCommit: null, harness: "claude-code",
    checks: [typecheck, unit, extra], layered: true, factory: "t", names: "any", ...more,
  };
  writeFileSync(trialChecksPath(runDir), JSON.stringify(context));
  const database = pathsForNew(repo, "t").db;
  const db = openDb(database);
  reserveIsolatedRun(db, { id: "trial", factory: "t", repo });
  isolatedCheckoutIntent(db, "trial", worktree);
  isolatedLaunchState(db, "trial", "never", "pending");
  assert.equal(startIsolatedRun(db, "trial", { key: "k", level: "open", reason: "open" }), undefined);
  db.close();

  const calls: { name: string; files?: string[] }[] = [];
  const result = { passed: true };
  const execute: typeof guardedRunCheck = async (check, _worktree, _runDir, logPath, _env, options) => {
    calls.push({ name: check.name, ...(options?.files && { files: options.files }) });
    mkdirSync(dirname(logPath), { recursive: true });
    writeFileSync(logPath, "output\n");
    return { command: check.run, exitCode: result.passed ? 0 : 1, passed: result.passed, timedOut: false, outputSha256: "x" };
  };
  const lines: string[] = [];
  t.mock.method(console, "log", (line: string) => { lines.push(line); });
  const ask = (name?: string, files: string[] = []) => trialCheck(runDir, "{}", name, files, execute);
  return { runDir, repo, database, calls, result, lines, ask, context };
}

const noRecords = (database: string) => {
  const db = openDb(database);
  try {
    for (const table of ["proofs", "check_passes", "test_line", "orders"]) {
      assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()!.n, 0, table);
    }
  } finally { db.close(); }
};

test("a trial runs a named file, and reports whether it passed", async (t) => {
  const s = trial(t);
  assert.equal(await s.ask("unit", ["checks/new.t"]), true);
  assert.match(s.lines.at(-1)!, /^unit passed on 1 files, log /);
  s.result.passed = false;
  assert.equal(await s.ask("unit", ["checks/new.t"]), false);
  assert.ok(s.lines.some((line) => line.startsWith("unit failed on 1 files, log ")));
  assert.deepEqual(s.calls, [{ name: "unit", files: ["checks/new.t"] }, { name: "unit", files: ["checks/new.t"] }]);
  noRecords(s.database);
});

test("a bare call leaves out non-default checks and keeps the files named earlier", async (t) => {
  const s = trial(t);
  assert.equal(await s.ask("unit", ["checks/old.t"]), true);
  s.calls.length = 0;
  assert.equal(await s.ask(), true);
  assert.deepEqual(s.calls, [{ name: "typecheck" }, { name: "unit", files: ["checks/new.t", "checks/old.t"] }]);
  noRecords(s.database);
});

test("a trial refuses what its role or scenario does not allow", async (t) => {
  const s = trial(t, { names: ["unit"] });
  await assert.rejects(s.ask("typecheck"), /this role may not name the check "typecheck"/);
  await assert.rejects(s.ask("lint"), /unknown check "lint"; the checks of this trial are: typecheck, unit, extra/);
  await assert.rejects(s.ask("unit", ["checks/missing.t"]), /unit cannot run "checks\/missing\.t"/);
  assert.deepEqual(s.calls, []);
});

test("`churn check` without an attempt record uses the trial's checks", async (t) => {
  const s = trial(t);
  Object.assign(process.env, { CHURN_ATTEMPT: s.runDir, CHURN_CHECK_ENV: "{}" });
  await assert.rejects(check("lint"), /unknown check "lint"; the checks of this trial are/);
});

test("a check that needs a turn is refused before anything runs or is selected", async (t) => {
  const slow = spec("slow", { level: "full", runFiles: unit.runFiles });
  const s = trial(t, { checks: [typecheck, slow] });
  await assert.rejects(s.ask("slow", ["checks/new.t"]),
    /check "slow" needs a turn in the test line, and a trial has none; nothing was run\..*: typecheck$/);
  await assert.rejects(s.ask(), /check "slow" needs a turn/);
  assert.deepEqual(s.calls, []);
  assert.equal(existsSync(join(s.runDir, "selected-files.json")), false);
  noRecords(s.database);
});

test("without layered checks a verifier's trial runs only the typecheck", async (t) => {
  const s = trial(t, { checks: [typecheck, full], layered: undefined, testLine: true });
  await assert.rejects(s.ask(), /check "integration" needs a turn/);
  assert.equal(await s.ask("typecheck"), true);
  assert.deepEqual(s.calls, [{ name: "typecheck" }]);
});

test("missing, invalid and ended trial contexts are refused without a raw file error", async (t) => {
  const s = trial(t);
  const refused = (message: RegExp) => assert.rejects(s.ask(), (error: Error) => {
    assert.match(error.message, message);
    assert.doesNotMatch(error.message, /ENOENT/);
    return true;
  });
  const path = trialChecksPath(s.runDir);
  rmSync(path);
  await refused(/this worker has no checks/);
  writeFileSync(path, "{");
  await refused(/the checks of this trial are invalid/);
  writeFileSync(path, JSON.stringify({ ...s.context, worktree: s.repo }));
  await refused(/the checks of this trial are invalid/);
  writeFileSync(path, JSON.stringify(s.context));
  const db = openDb(s.database);
  releaseIsolatedRun(db, "trial");
  db.close();
  await refused(/this trial is no longer running/);
  assert.deepEqual(s.calls, []);
});

test("the checks of a worker follow its role", () => {
  const declared = [typecheck, unit, full];
  const of = (kind: "implement" | "review" | "verify", layered?: boolean) => {
    const { checks, named } = workerChecks({ kind }, declared, layered, ["unit"]);
    return { checks: checks.map((check) => check.name), named };
  };
  assert.deepEqual(of("review", true), { checks: [], named: [] });
  assert.deepEqual(of("implement", true), { checks: ["typecheck", "unit"], named: ["unit"] });
  assert.deepEqual(of("implement"), { checks: ["typecheck"], named: [] });
  assert.deepEqual(of("verify", true), { checks: ["typecheck", "unit", "integration"], named: [] });
});
