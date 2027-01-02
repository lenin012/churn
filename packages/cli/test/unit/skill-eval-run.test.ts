// The evaluation phases over the real isolated runner, with a stand-in only for the agent's process.
import assert from "node:assert/strict";
import { execFileSync, type spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PassThrough } from "node:stream";
import { test, type TestContext } from "node:test";
import { createCodexAdapter, judge } from "@churn/agents";
import type { AgentAdapter, LateSessionAdapter, Role, UserConfig } from "@churn/contracts";
import { checkAccount } from "@churn/definition";
import { statePaths } from "@churn/journal";
import { executeRoleProcess, type observeRoleSettlement, type runAgent } from "../../src/attempt.ts";
import type { runCheck } from "../../src/checks.ts";
import { runIsolatedRole, withIsolatedCheckout } from "../../src/isolated-role-run.ts";
import { dispatchSkillEval, type previewSkillEval, writeSkillEvalScenarios } from "../../src/skill-eval.ts";
import { parseScenarios, type Scenario } from "../../src/skill-eval-input.ts";
import { createTrialLedger, executeSkillTrials, planSkillTrials, readTrialLedger } from "../../src/skill-eval-trials.ts";
import type { AttemptRecord, Factory } from "../../src/start.ts";

const ended = { exitCode: 0, signal: null, timedOut: false, worked: true, preTurn: false, closed: false };
const hc = { close: async () => {}, events: async function* () { yield { type: "snapshot", terminals: [] }; },
  get: async () => undefined } as unknown as ReturnType<typeof import("@churn/hc").createHcDriver>;

function repository(repo: string) {
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trim();
  execFileSync("git", ["init", "-q", repo]);
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "Test");
  git("config", "commit.gpgsign", "false");
  writeFileSync(join(repo, "file"), "base\n");
  git("add", "file");
  git("commit", "-qm", "base");
  return { git, commit: git("rev-parse", "HEAD") };
}

test("trials and raw reviews settle in admitted checkouts under a linked root", async () => {
  const root = mkdtempSync(join(tmpdir(), "churn-eval-run-"));
  try {
    mkdirSync(join(root, "real/projects"), { recursive: true });
    for (const dir of ["home", "codex"]) mkdirSync(join(root, dir));
    symlinkSync(join(root, "real"), join(root, "link"));
    const projects = realpathSync(join(root, "real/projects"));
    const repo = join(root, "link/projects/repo");
    const { git, commit } = repository(repo);
    const paths = statePaths({ CHURN_STATE_DIR: join(root, "state"), CHURN_CONFIG_DIR: join(root, "config"), HC_SESSION: "test" }, "t");
    const skill = { name: "candidate", files: { "SKILL.md": "content" } };
    const role: Role = { name: "implementer", kind: "implement", instructions: "goal",
      harness: { type: "codex", model: "model", effort: "high" }, guidance: [], secrets: [],
      permissions: { access: "write", unlisted: "deny", allow: [], deny: [] }, limits: { minutes: 5 },
      mcpServers: {}, skills: [skill], setupCommands: [], hooks: [] };
    const reviewer: Role = { ...structuredClone(role), name: "reviewer", kind: "review", skills: [] };
    const config = { side: "personal", accounts: { a: { env: { CODEX_HOME: join(root, "codex") }, secretEnv: {} } },
      secrets: {}, trees: [{ path: projects, accounts: ["a"] }] } as unknown as UserConfig;
    const assertAccount = (dir: string) => {
      const problem = checkAccount(config, "a", dir);
      if (problem) throw new Error(problem.message);
    };
    const factory = { config, hash: "hash", assertAccount, definition: { id: "t", account: "a", foreman: "foreman", checks: {},
      limits: { workers: 1, attempts: 1 }, roles: { implementer: role, reviewer },
      stages: { review: { role: "reviewer", to: [{ outcomes: ["approve", "changes_requested"] }] } } } } as unknown as Factory;
    const finding = { id: "F1", file: "added", startLine: 1, endLine: 1, kind: "wrong-behavior", required: true, text: "Wrong", state: "open" };
    const reports = [[], [finding]].map((findings) => `Read it.\n\n\`\`\`json\n${JSON.stringify({ findings })}\n\`\`\`\n\n` +
      `OUTCOME: ${findings.length ? "changes_requested" : "approve"}`);

    const launched: string[] = [];
    const process: typeof runAgent = async (record, runDir, _hc, _note, _grouped, _setup, _claim, admit, late) => {
      launched.push(record.role);
      assert.equal(dirname(dirname(record.worktree)), projects);
      assert.equal(git("status", "--porcelain", "--untracked-files=all"), "");
      assert.equal(await admit(), true);
      const rows: object[] = [];
      let message = "OUTCOME: done";
      if (record.role === "reviewer") {
        // The worker's result, from before the check rewrote it.
        assert.equal(readFileSync(join(record.worktree, "added"), "utf8"), "worker result\n");
        assert.equal(readFileSync(join(record.worktree, "file"), "utf8"), "changed\n");
        const brief = readFileSync(join(runDir, "brief.md"), "utf8");
        assert.match(brief, /## Findings format 1/);
        assert.match(brief, /`OUTCOME: approve`/);
        message = reports.shift()!;
      } else {
        assert.match(readFileSync(join(runDir, "brief.md"), "utf8"), /`OUTCOME: done`/);
        writeFileSync(join(record.worktree, "added"), "worker result\n");
        writeFileSync(join(record.worktree, "file"), "changed\n");
        const listed = record.argv.join("\n").match(/- `([^`]*SKILL\.md)`/)?.[1];
        if (listed) rows.push(
          { type: "response_item", payload: { type: "function_call", name: "exec_command", call_id: "c", arguments: JSON.stringify({ cmd: `cat ${listed}` }) } },
          { type: "response_item", payload: { type: "function_call_output", call_id: "c", output: "Process exited with code 0\n" } });
      }
      rows.push({ type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: message }] } });
      const transcriptPath = join(runDir, "session.jsonl");
      writeFileSync(transcriptPath, rows.map((row) => `${JSON.stringify(row)}\n`).join(""));
      await late!.keepSession({ sessionId: "session", transcriptPath });
      return ended;
    };
    const run: typeof runIsolatedRole = (input) => runIsolatedRole({ ...input, boundaries: {
      paths: () => paths, hc: () => hc, run: process, admit: async (record) => assertAccount(record.worktree),
      adapter: () => createCodexAdapter({ HOME: join(root, "home"), CHURN_CONFIG_DIR: join(root, "config") }),
    } });
    const scenarios = parseScenarios({ one: { title: "One", brief: "Do it", kind: "fits", checks: [] } }, {}, () => commit, (id) => id);
    const plan = planSkillTrials(scenarios, { candidate: skill, role, placement: "shared", recipients: [role.name] }, 1);
    const path = createTrialLedger(join(root, "ledgers"), repo, root, plan);
    await executeSkillTrials({ path, factory, repo, candidate: skill.name, card: { path: "fixture", models: {} }, run,
      checks: async (_scenario, checkout) => { writeFileSync(join(checkout, "added"), "formatted\n"); return []; } });

    assert.deepEqual(launched, ["implementer", "reviewer", "implementer", "reviewer"]);
    const measured = readTrialLedger(path).entries.map(({ trial, review }) => {
      assert.ok(trial.status === "complete" && review?.status === "complete");
      return [trial.measurements.run.outcome, trial.measurements.skillUse, review.measurements.findings];
    });
    assert.deepEqual(measured, [
      ["done", "used", { total: 0, required: 0 }],
      ["done", "not_used", { total: 1, required: 1 }],
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

/** Points the state, the config and the hc session of this process at test values, for one test. */
function testEnvironment(t: TestContext, root: string) {
  const values = { CHURN_STATE_DIR: join(root, "state"), CHURN_CONFIG_DIR: join(root, "config"), HC_SESSION: "test" };
  for (const [name, value] of Object.entries(values)) {
    const before = process.env[name];
    process.env[name] = value;
    t.after(() => {
      if (before === undefined) delete process.env[name];
      else process.env[name] = before;
    });
  }
}

/** A stand-in for the agent's process that starts, says nothing and exits. */
function silentChild() {
  const child = Object.assign(new EventEmitter(), { pid: 123, stdout: new PassThrough() });
  setImmediate(() => {
    child.emit("spawn");
    child.stdout.end();
    setImmediate(() => child.emit("exit", 0, null));
  });
  return child;
}

/**
 * One Codex evaluation over the real isolated runner and role process. `child` stands in for the harness's process, and
 * `before` runs just before the role process does.
 */
async function codexEvaluation(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "churn-eval-cwd-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  testEnvironment(t, root);
  for (const dir of ["home", "codex", "bin"]) mkdirSync(join(root, dir));
  writeFileSync(join(root, "bin/codex"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  const repo = join(root, "repo");
  const { git, commit: pin } = repository(repo);
  writeFileSync(join(repo, "file"), "newer\n");
  git("commit", "-qam", "newer");
  const paths = statePaths(process.env, "t");
  const skill = { name: "candidate", files: { "SKILL.md": "content" } };
  const role: Role = { name: "implementer", kind: "implement", instructions: "goal",
    harness: { type: "codex", model: "model", effort: "high" }, guidance: [], secrets: [],
    permissions: { access: "write", unlisted: "deny", allow: [], deny: [] }, limits: { minutes: 5 },
    mcpServers: {}, skills: [skill], setupCommands: [], hooks: [] };
  const reviewer: Role = { ...structuredClone(role), name: "reviewer", kind: "review", skills: [] };
  const config = { accounts: { a: { env: { CODEX_HOME: join(root, "codex") }, secretEnv: {} } },
    secrets: {}, trees: [] } as unknown as UserConfig;
  const factory = { config, hash: "hash", assertAccount: () => {}, definition: { id: "t", account: "a", foreman: "foreman", checks: {},
    limits: { workers: 1, attempts: 1 }, roles: { implementer: role, reviewer },
    stages: { review: { role: "reviewer", to: [{ outcomes: ["approve", "changes_requested"] }] } } } } as unknown as Factory;

  const evaluate = async ({ child, before = () => {}, observe, launched }: {
    child: (record: AttemptRecord, runDir: string, options: { cwd: string }) => ReturnType<typeof silentChild>;
    before?: (record: AttemptRecord) => void;
    observe?: typeof observeRoleSettlement;
    launched?: () => void;
  }) => {
    const agent: typeof runAgent = (record, runDir, driver, note, grouped, setupFinished, claim, admit, late, cancellation, isolated) => {
      before(record);
      const spawnAgent = ((_program: string, _args: string[], options: { cwd: string }) =>
        child(record, runDir, options)) as unknown as typeof spawn;
      return executeRoleProcess({ record, runId: record.id, runDir, hc: driver, note, grouped, setupFinished, claim, admit, late,
        config, env: { PATH: join(root, "bin") }, checkEnv: "{}", cancellation, isolated, spawnAgent,
        confirmHook: async () => {}, signalForGroup: () => () => {} });
    };
    const run: typeof runIsolatedRole = (input) => runIsolatedRole({ ...input,
      // The evaluation's own callback still runs, after the test's count.
      launched: () => { launched?.(); input.launched?.(); },
      boundaries: {
        paths: () => paths, hc: () => hc, run: agent, admit: async () => {}, observe,
        adapter: () => createCodexAdapter({ HOME: join(root, "home"), CHURN_CONFIG_DIR: join(root, "config") }),
      } });
    const scenarios = parseScenarios({ one: { title: "One", brief: "Do it", kind: "fits", checks: [] } }, {}, () => pin, (id) => id);
    const plan = planSkillTrials(scenarios, { candidate: skill, role, placement: "shared", recipients: [role.name] }, 1);
    const path = createTrialLedger(join(root, "ledgers"), repo, root, plan);
    const lines: string[] = [];
    await executeSkillTrials({ path, factory, repo, candidate: skill.name, card: { path: "fixture", models: {} }, run,
      checks: async () => [], report: (line) => lines.push(line) });
    return { entries: readTrialLedger(path).entries, lines };
  };
  return { repo, pin, evaluate };
}

test("a trial and its reviewer each start in their own checkout at the pinned commit", async (t) => {
  const { repo, pin, evaluate } = await codexEvaluation(t);
  const launches: { role: string; cwd: string; worktree: string; head: string; rules: Parameters<typeof judge>[0] }[] = [];
  let started = 0;
  await evaluate({
    launched: () => { started++; },
    child: (record, runDir, options) => {
      launches.push({ role: record.role, cwd: options.cwd, worktree: record.worktree,
        head: execFileSync("git", ["-C", options.cwd, "rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
        rules: JSON.parse(readFileSync(join(runDir, "codex-rules.json"), "utf8")) });
      return silentChild();
    },
    observe: async () => ({ result: "reported", direction: undefined, feedback: undefined, commit: undefined, notStarted: undefined,
      summary: { result: "reported", outcome: "done", summary: "", denied: [], changedLines: 0, exitCode: 0,
        signal: null, startedAt: "", endedAt: "" } }),
  });

  assert.deepEqual(launches.map((launch) => launch.role), ["implementer", "reviewer", "implementer", "reviewer"]);
  assert.equal(started, 4);
  assert.equal(new Set(launches.map((launch) => launch.cwd)).size, 4);
  for (const launch of launches) {
    assert.equal(launch.cwd, launch.worktree);
    assert.equal(launch.head, pin);
    const refusal = (file: string) => judge(launch.rules, { tool_name: "apply_patch", cwd: launch.cwd,
      tool_input: { command: `*** Begin Patch\n*** Update File: ${file}\n*** End Patch` } });
    if (launch.role === "implementer") assert.equal(refusal("file"), undefined);
    else assert.ok(refusal("file"));
    assert.ok(refusal(join(repo, "file")));
  }
});

test("a trial whose checkout is gone is refused with the placement failure", async (t) => {
  const { evaluate } = await codexEvaluation(t);
  let spawns = 0;
  const { entries, lines } = await evaluate({
    before: (record) => rmSync(record.worktree, { recursive: true }),
    child: () => { spawns++; return silentChild(); },
  });
  assert.equal(spawns, 0);
  assert.deepEqual(entries.map((row) => [row.trial.status, row.review?.status]),
    [["refused", "incomplete"], ["refused", "incomplete"]]);
  assert.equal(lines.length, 2);
  assert.match(lines[0]!, /refused: .*checkout placement failed/);
});

test("a Codex process that exits without announcing a session is incomplete, not refused", async (t) => {
  const { evaluate } = await codexEvaluation(t);
  let spawns = 0;
  const { entries, lines } = await evaluate({ child: () => { spawns++; return silentChild(); } });
  assert.equal(spawns, 2);
  for (const { trial, review } of entries) {
    assert.ok(trial.status === "incomplete");
    assert.equal(trial.measurements?.run.result, "not_started");
    assert.equal(review?.status, "incomplete");
  }
  assert.deepEqual(lines, []);
});

test("a checkout that cannot be used starts nothing", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "churn-eval-placement-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  testEnvironment(t, root);
  const checkout = join(root, "checkout");
  const called: string[] = [];
  const launch = (admit = async () => true) => executeRoleProcess({
    record: { argv: [process.execPath], harness: "codex", worktree: checkout, account: "a", secrets: [],
      limits: { minutes: 1 } } as unknown as AttemptRecord,
    runId: "r", runDir: root, hc, note: () => {}, grouped: () => {}, claim: async () => true, admit,
    config: { accounts: { a: { secretEnv: {} } } } as unknown as UserConfig, env: {}, checkEnv: "{}",
    isolated: { cwd: checkout, launched: () => called.push("launched") },
    confirmHook: async () => { called.push("confirmHook"); },
    spawnAgent: (() => { called.push("spawnAgent"); return silentChild(); }) as unknown as typeof spawn,
    signalForGroup: () => () => {},
  });
  await assert.rejects(launch(), /checkout placement failed: cannot use .*checkout: /);
  writeFileSync(checkout, "");
  await assert.rejects(launch(), /checkout placement failed: .*not a directory/);
  assert.deepEqual(called, []);

  rmSync(checkout);
  mkdirSync(checkout);
  await assert.rejects(launch(async () => { rmSync(checkout, { recursive: true }); return true; }), /checkout placement failed/);
  assert.deepEqual(called, ["confirmHook"]);

  const repo = join(root, "repo");
  const { commit } = repository(repo);
  await assert.rejects(withIsolatedCheckout(repo, commit, async () => {}, (worktree) => writeFileSync(worktree, "")),
    /checkout placement failed: cannot use .*checkout: [\s\S]*fatal: /);
});

test("an ordinary launch is given no working directory", async () => {
  let options: object | undefined;
  await executeRoleProcess({
    record: { argv: ["stub"], harness: "stub", limits: { minutes: 1 } } as unknown as AttemptRecord,
    runId: "r", runDir: tmpdir(), hc, note: () => {}, grouped: () => {}, claim: async () => true, admit: async () => true,
    config: {} as UserConfig, env: {}, checkEnv: "{}", signalForGroup: () => () => {}, cancellation: new AbortController().signal,
    spawnAgent: ((_program: string, _args: string[], given: object) => {
      options = given;
      return silentChild();
    }) as unknown as typeof spawn,
  });
  assert.ok(options && !("cwd" in options));
});

/** What is written to the two streams, of the lines that hold one of `marks`. The test runner uses stdout too. */
function captured(t: TestContext, marks: string[]) {
  const seen = { stdout: [] as string[], stderr: [] as string[] };
  for (const name of ["stdout", "stderr"] as const) {
    const stream = process[name];
    const write = stream.write.bind(stream) as (...args: unknown[]) => boolean;
    t.mock.method(stream, "write", (chunk: string | Uint8Array, ...rest: unknown[]) => {
      const text = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString();
      if (!marks.some((mark) => text.includes(mark))) return write(chunk, ...rest);
      seen[name].push(text);
      (rest.find((arg) => typeof arg === "function") as (() => void) | undefined)?.();
      return true;
    });
  }
  return seen;
}

test("JSON stdout holds only the result while the worker writes output", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "churn-eval-output-"));
  try {
    const repo = join(root, "repo");
    const { commit } = repository(repo);
    const paths = statePaths({ CHURN_STATE_DIR: join(root, "state"), CHURN_CONFIG_DIR: join(root, "config"), HC_SESSION: "test" }, "t");
    const planner = { name: "planner", kind: "spec", harness: { type: "stub", model: "m" }, setupCommands: [], hooks: [], secrets: [],
      permissions: { access: "read", unlisted: "deny", allow: [], deny: [] }, limits: { minutes: 1 } } as unknown as Role;
    const config = { accounts: { a: { env: {}, secretEnv: {} } }, secrets: {}, trees: [] } as unknown as UserConfig;
    const factory = { config, hash: "hash", assertAccount: () => {},
      definition: { id: "t", account: "a", foreman: "foreman", roles: { planner }, checks: {}, lanes: {} } } as unknown as Factory;
    const preview = { input: { repo, factory, candidate: { name: "sample", files: { "SKILL.md": "text" } }, placement: "outside",
      recipients: [], role: planner }, delivery: [], scenarios: undefined, trials: 0, reviews: 0 } as unknown as Awaited<ReturnType<typeof previewSkillEval>>;
    const data = { fit: { title: "Fit", brief: "Task", kind: "fits", checks: [] },
      control: { title: "Control", brief: "Other", kind: "control", checks: [] } };
    const scenarios = Object.entries(data).map(([id, row]) => ({ ...row, id, commit, checks: {} })) as Scenario[];
    const base = { harness: "stub", isTrusted: async () => true, direction: async () => undefined,
      prepare: async () => ({ argv: ["stub"], env: {} }) };
    const plain: AgentAdapter = base;
    const late: LateSessionAdapter = { ...base, announcedSession: () => undefined };
    const seen = captured(t, ["worker output", "/scenarios.json"]);
    for (const adapter of [plain, late]) {
      const spawnAgent = ((_program: string, _args: string[], options: { stdio: "inherit" | unknown[] }) => {
        const child = Object.assign(new EventEmitter(), { pid: 123, stdout: new PassThrough() });
        const out = options.stdio === "inherit" ? "inherit" : options.stdio[1];
        setImmediate(() => {
          child.emit("spawn");
          const stream = out === "pipe" ? child.stdout : out === "inherit" ? process.stdout : out as NodeJS.WriteStream;
          stream.write("worker output\n");
          child.stdout.end();
          setImmediate(() => child.emit("exit", 0, null));
        });
        return child;
      }) as unknown as typeof spawn;
      const agent: typeof runAgent = (record, runDir, driver, note, grouped, setupFinished, claim, admit, binding, cancellation, isolated) =>
        executeRoleProcess({ record, runId: record.id, runDir, hc: driver, note, grouped, setupFinished, claim, admit, late: binding,
          config, env: {}, checkEnv: "{}", cancellation, isolated, spawnAgent, signalForGroup: () => () => {} });
      const run: typeof runIsolatedRole = (input) => runIsolatedRole({ ...input, boundaries: {
        paths: () => paths, hc: () => hc, adapter: () => adapter, admit: async () => {}, run: agent,
        observe: async () => ({ result: "reported", direction: undefined, feedback: undefined, commit: undefined, notStarted: undefined,
          summary: { result: "reported", outcome: "done", summary: JSON.stringify(data), denied: [], changedLines: 0, exitCode: 0,
            signal: null, startedAt: "", endedAt: "" } }),
      } });
      await dispatchSkillEval(["skill", "--repo", repo, "--write-scenarios", "--scenarios", "2", "--json"], {
        write: (args, options) => writeSkillEvalScenarios(args, { ...options, state: root, owner: () => {}, run,
          preview: async () => preview, commit: async () => commit, save: async () => "/scenarios.json", load: async () => scenarios }),
      });
      assert.equal(seen.stdout.length, 1);
      assert.equal(JSON.parse(seen.stdout.pop()!).path, "/scenarios.json");
      assert.ok(seen.stderr.splice(0).some((text) => text.includes("worker output")));
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("the setup output of an isolated Codex worker stays off stdout", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "churn-eval-setup-"));
  try {
    const seen = captured(t, ["setup output"]);
    const record = { argv: [process.execPath], harness: "codex", worktree: dir, setup: ["setup"], account: "a",
      secrets: [], limits: { minutes: 1 } } as unknown as AttemptRecord;
    const result = await executeRoleProcess({ record, runId: "r", runDir: dir, hc, note: () => {}, grouped: () => {},
      claim: async () => true, admit: async () => false, config: { accounts: { a: { secretEnv: {} } } } as unknown as UserConfig,
      env: {}, checkEnv: "{}", isolated: { cwd: dir, launched: () => {} }, confirmHook: async () => {},
      runSetup: (async (_command, _dir, _log, _env, options) => {
        const chunk = Buffer.from("setup output\n");
        if (options!.onChunk) options!.onChunk(chunk);
        else process.stdout.write(chunk);
        return { passed: true };
      }) as typeof runCheck });
    assert.equal(result.admissionRefused, true);
    assert.deepEqual(seen, { stdout: [], stderr: ["setup output\n"] });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
