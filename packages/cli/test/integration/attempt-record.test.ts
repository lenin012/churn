// Each attempt keeps the model, effort and account that were configured at its launch (ADR 0118). The stub agent stands
// in for a model, the stand-in foreman talks to a fake one, and no Claude Code process is started.
import {
  agentRunning, CHURN_CONFIG_DIR, CHURN_STATE_DIR, churn, finished, HOME, json, makeRepo, PROJECT_STATE_DIR, repo,
  root, started, TEST_LIMIT_MS, until, worker,
} from "../env.ts";
import {
  announcement, codexHome, codexLaunch, codexWrapper, fake, installFakeCodex, openCodexAllowance, probes,
} from "../fake-codex.ts";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync, statSync, symlinkSync, writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { confirmCodexHook, hookSettings } from "@churn/agents";
import type { HcDriver, HcRunRequest, LateSessionAdapter } from "@churn/contracts";
import { statePaths } from "@churn/journal";
import { claimAttempt, markStopped, migrations, openDb } from "../../src/db.ts";
import { chooseSession } from "../../src/session.ts";
import { type Factory, launchAttempt, loadFactory } from "../../src/start.ts";
import { fakeModel } from "../fake.ts";
import { foremanFactory } from "../foreman-factory.ts";
import { waking } from "../wait-state.ts";

const claude = "harness:\n  type: claude-code\n  model: sonnet\n";
const files = foremanFactory();
files[".factory/workers/implementer/worker.md"] =
  worker("custom", "harness:\n  type: stub\n  model: configured\n  reasoningLevel: high\n");
files[".factory/workers/effortful/worker.md"] = worker("custom", `${claude}  reasoningLevel: high\n`);
files[".factory/workers/plain/worker.md"] = worker("custom", claude);
files[".factory/workers/sol/worker.md"] = worker("spec", "harness:\n  type: codex\n  model: gpt-6.2-sol\n");
files[".factory/workers/terra/worker.md"] = worker(
  "implement",
  "harness:\n  type: codex\n  model: gpt-6.1-terra\nx-churn:\n  permissions:\n    access: write\n",
);
makeRepo(files);
writeFileSync(join(HOME!, ".claude.json"), JSON.stringify({ projects: { [repo]: { hasTrustDialogAccepted: true } } }));
const model = await fakeModel(CHURN_STATE_DIR!, HOME!);
const options = { timeout: TEST_LIMIT_MS };

function attemptsOf(slug: string): any[] {
  const db = new DatabaseSync(join(PROJECT_STATE_DIR, "churn.sqlite"), { timeout: 5_000 });
  try {
    return db.prepare("SELECT * FROM attempts WHERE order_id = ? ORDER BY rowid").all(`t/${slug}`).map((row) => ({ ...row }));
  } finally {
    db.close();
  }
}
const launched = (row: any) => [row.harness, row.launch_model, row.launch_effort, row.launch_account];
const stubbed = ["stub", "configured", "high", "personal"];

test("a database from before the columns keeps its rows and gets NULLs", () => {
  const path = join(root, "before.sqlite");
  const version = migrations.findIndex((migration) => migration.includes("ADD COLUMN launch_model"));
  const old = new DatabaseSync(path);
  old.exec("CREATE TABLE schema_version (version INTEGER NOT NULL)");
  for (const migration of migrations.slice(0, version)) old.exec(migration);
  old.prepare("INSERT INTO schema_version VALUES (?)").run(version);
  old.exec(`INSERT INTO orders (order_id, factory, repo, slug, title, goal, state, branch, definition_hash, created_at, updated_at)
      VALUES ('t/o', 't', '/repo', 'o', 'o', 'g', 'open', 'churn/o', 'h', 'at', 'at');
    INSERT INTO tasks (task_id, order_id, n, role, brief, state, checks, created_at, updated_at)
      VALUES ('t/o#1', 't/o', 1, 'implementer', 'b', 'passed', '[]', 'at', 'at');
    INSERT INTO attempts (attempt_id, order_id, task_id, starter_pid, run_dir, result, minutes, started_at, ended_at,
        harness, model, input_tokens)
      VALUES ('o/implementer/1', 't/o', 't/o#1', 1, '/nowhere', 'reported', 1, 'at', 'end', 'stub', 'used', 7);`);
  old.close();

  const db = openDb(path);
  assert.deepEqual(
    {
      ...db.prepare(
        "SELECT harness, model, input_tokens, launch_model, launch_effort, launch_account, transcript_path FROM attempts",
      ).get(),
    },
    {
      harness: "stub", model: "used", input_tokens: 7, launch_model: null, launch_effort: null, launch_account: null,
      transcript_path: null,
    },
  );
  db.close();
});

test("a direct start records what was configured, beside the model that usage reported", options, async () => {
  const { terminal, runDir } = started("implementer", "direct", "usage 1 2 3 4\nsay Done.\\nOUTCOME: done");
  await finished(terminal);

  const [attempt] = attemptsOf("direct");
  assert.deepEqual(launched(attempt), stubbed);
  assert.equal(attempt.model, "claude-haiku-stub");
  const record = json(runDir, "attempt.json");
  assert.deepEqual([record.model, record.effort], ["configured", "high"]);
});

test("a dispatched start records the same", options, async () => {
  model.scripts.handed = (prompt) =>
    prompt.includes("a new work order")
      ? [
        ["add_task", { role: "implementer", brief: "Do it.\n\nstub:\nsay Failed.\\nOUTCOME: failed" }],
        ["start_attempt", { task: 1 }],
      ]
      : [];
  const goal = join(root, "handed.goal");
  writeFileSync(goal, "The goal of handed.\n");
  const ordered = churn(["order", "--title", "handed", "--goal-file", goal, "--direct"]);
  assert.equal(ordered.status, 0, ordered.stderr);
  await until(() => attemptsOf("handed")[0]?.ended_at && !waking("t/handed"), "the attempt of handed to end");

  assert.deepEqual(launched(attemptsOf("handed")[0]), stubbed);
});

test("a Claude Code launch stores its settings before the terminal is asked for", async () => {
  const paths = statePaths(process.env, "t");
  mkdirSync(dirname(paths.db), { recursive: true });
  const db = openDb(paths.db);
  try {
    const factory = await loadFactory(repo);
    for (const [role, effort] of [["effortful", "high"], ["plain", undefined]] as const) {
      const claim = claimAttempt(db, {
        factory: "t", repo, slug: role, title: role, goal: "g", definitionHash: factory.hash, role,
        checks: [], minutes: 1, lastRunDir: 0, runDir: paths.attempt,
      });
      assert.ok("attemptId" in claim);
      const { attemptId: id, runDir, startedAt } = claim;
      let request: HcRunRequest | undefined;
      let atHandOff: unknown[] | undefined;
      let row: any;
      const hc = {
        run: async (asked: HcRunRequest) => {
          request = asked;
          row = attemptsOf(role)[0];
          atHandOff = launched(row);
          return { address: "t1" };
        },
        list: async () => [],
      } as unknown as HcDriver;
      await launchAttempt({ db, hc, paths, factory }, {
        id, order: role, role, repo, title: role, brief: "b", checks: [], runDir, startedAt,
      });

      assert.deepEqual(atHandOff, ["claude-code", "sonnet", effort ?? null, "personal"]);
      const record = json(runDir, "attempt.json");
      assert.equal(record.model, "sonnet");
      assert.equal(record.effort, effort);
      assert.equal("effort" in record, effort !== undefined);
      const start = ["claude", "--model", "sonnet", ...(effort ? ["--effort", effort] : []), "--permission-mode"];
      assert.deepEqual(record.argv.slice(0, start.length), start);
      assert.equal(record.argv.includes("--effort"), effort !== undefined);
      assert.deepEqual(request!.command, { argv: [paths.churn, "attempt", runDir] });
      assert.deepEqual(request!.env, {});
      const sessionId = record.argv[record.argv.indexOf("--session-id") + 1];
      assert.deepEqual([row.session_id, row.transcript_path], [sessionId, null]);
      assert.ok(record.transcriptPath.endsWith(`${sessionId}.jsonl`));
      for (const key of ["transcriptOffset", "lateSession", "sessionId"]) assert.equal(key in record, false, key);
    }
  } finally {
    db.close();
  }
});

/** Launches an implementer with a late-bound adapter, and reads its row as it stands at the hand-off. */
async function lateLaunch(slug: string, argv: string[]) {
  const paths = statePaths(process.env, "t");
  mkdirSync(dirname(paths.db), { recursive: true });
  const db = openDb(paths.db);
  try {
    const factory = await loadFactory(repo);
    const claim = claimAttempt(db, {
      factory: "t", repo, slug, title: slug, goal: "g", definitionHash: factory.hash, role: "implementer",
      checks: [], minutes: 60, lastRunDir: 0, runDir: paths.attempt,
    });
    assert.ok("attemptId" in claim);
    const { attemptId: id, runDir, startedAt } = claim;
    let prepared: object | undefined;
    const fake: LateSessionAdapter = {
      harness: "stub",
      prepare: async (request) => {
        prepared = request;
        return { argv, env: {} };
      },
      announcedSession: () => undefined,
      direction: async () => undefined,
      isTrusted: async () => undefined,
    };
    let row: any;
    const hc = {
      run: async () => {
        row = attemptsOf(slug)[0];
        return { address: "t1" };
      },
      list: async () => [],
    } as unknown as HcDriver;
    await launchAttempt({ db, hc, paths, factory, adapterOf: () => fake }, {
      id, order: slug, role: "implementer", repo, title: slug, brief: "b", checks: [], runDir, startedAt,
    });
    return { id, runDir, row, prepared: prepared! };
  } finally {
    db.close();
  }
}

test("a late-bound start hands off with no session", async () => {
  const { runDir, row, prepared } = await lateLaunch("late", ["true"]);

  assert.equal("sessionId" in prepared, false);
  assert.deepEqual([row.session_id, row.transcript_path, row.resumed], [null, null, 0]);
  assert.deepEqual(launched(row), stubbed);
  const record = json(runDir, "attempt.json");
  assert.equal(record.lateSession, true);
  for (const key of ["sessionId", "transcriptPath", "transcriptOffset"]) assert.equal(key in record, false, key);
});

// The wrapper and a stand-in for a late-bound agent, which does the steps of its plan file.
function announcedSession(line: string) {
  try {
    return JSON.parse(line).announce;
  } catch {
    return undefined;
  }
}

const wrapperScript = join(root, "late-wrapper.mjs");
writeFileSync(
  wrapperScript,
  `import { attempt } from ${JSON.stringify(new URL("../../src/attempt.ts", import.meta.url).href)};
${announcedSession}
await attempt(process.argv[2], {
  adapterOf: () => ({ harness: "stub", announcedSession, direction: async () => undefined, isTrusted: async () => undefined }),
});
`,
);

const agentScript = `
const fs = require("fs"), path = require("path");
for (const { out, gate, write } of JSON.parse(fs.readFileSync(process.argv[1], "utf8"))) {
  if (out) fs.writeSync(1, Buffer.from(out, "base64"));
  if (write) {
    fs.mkdirSync(path.dirname(write[0]), { recursive: true });
    fs.writeFileSync(write[0], write[1]);
  }
  while (gate && !fs.existsSync(gate)) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
}
`;

type Step = { out?: string; gate?: string; write?: [string, string] };
const out = (bytes: string | Buffer): Step => ({ out: Buffer.from(bytes).toString("base64") });
const announced = (sessionId: string, transcriptPath: string) =>
  Buffer.from(`${JSON.stringify({ announce: { sessionId, transcriptPath }, note: "é" })}\n`);

const own = { input_tokens: 170_001, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, output_tokens: 7 };
const decoy = { input_tokens: 5, cache_read_input_tokens: 6, cache_creation_input_tokens: 7, output_tokens: 8 };
const transcriptOf = (usage: typeof own) =>
  `${JSON.stringify({
    type: "assistant",
    timestamp: new Date().toISOString(),
    message: { id: "m", model: "claude-haiku-stub", content: [{ type: "text", text: "Done.\nOUTCOME: done" }], usage },
  })}\n`;
const tokensOf = (row: any) => [row.input_tokens, row.cache_read_tokens, row.cache_creation_tokens, row.output_tokens];
const ownTokens = [170_001, 0, 0, 7];
const pairOf = (row: any) => [row.session_id, row.transcript_path];

/** A late-bound attempt with its plan file still to be written, and decoys where a guess would look. */
async function lateAttempt(t: TestContext, slug: string, argv?: string[]) {
  const plan = join(root, `${slug}.plan`);
  const { id, runDir } = await lateLaunch(slug, argv ?? [process.execPath, "-e", agentScript, plan]);
  const { worktree } = json(runDir, "attempt.json");
  const decoyPath = join(runDir, "transcript.jsonl");
  const projects = join(HOME!, ".claude/projects", worktree.replace(/[^a-zA-Z0-9]/g, "-"));
  mkdirSync(projects, { recursive: true });
  for (const path of [decoyPath, join(projects, `${slug}.jsonl`)]) writeFileSync(path, transcriptOf(decoy));
  const row = () => attemptsOf(slug)[0];

  /** Runs the wrapper as the terminal would, without an hc status. */
  const wrap = (steps: Step[] = []) => {
    writeFileSync(plan, JSON.stringify(steps));
    const env = { ...process.env };
    delete env.HC_TERMINAL_ID;
    const child = spawn(process.execPath, [wrapperScript, runDir], { cwd: worktree, env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = Buffer.alloc(0);
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout = Buffer.concat([stdout, chunk])));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    // A killed wrapper leaves its pipes to the agent, so only "exit" comes then.
    const exited = once(child, "exit");
    const closed = once(child, "close");
    t.after(() => {
      child.kill("SIGKILL");
      const group = row().group_pid;
      try {
        if (group) process.kill(-group, "SIGKILL");
      } catch {
        // Already gone.
      }
    });
    return { child, exited, closed, stdout: () => stdout, stderr: () => stderr };
  };
  return { id, runDir, worktree, decoyPath, row, record: () => json(runDir, "attempt.json"), wrap };
}

test("the wrapper binds a delayed, split announcement", options, async (t) => {
  const run = await lateAttempt(t, "delayed");
  const transcript = join(root, "sessions", "delayed.jsonl");
  const line = announced("own-session", transcript);
  // Between the two bytes of the "é".
  const cut = line.indexOf("é") + 1;
  const halfWritten = join(root, "delayed.half");
  const first = join(root, "delayed.first");
  const second = join(root, "delayed.second");
  const later = announced("other-session", run.decoyPath);
  const wrapper = run.wrap([
    { write: [transcript, transcriptOf(own)] },
    out("first line\n"),
    out(line.subarray(0, cut)),
    { write: [halfWritten, ""], gate: first },
    out(line.subarray(cut)),
    { gate: second },
    out(later),
    out("tail"),
  ]);

  await until(() => existsSync(halfWritten) && wrapper.stdout().length > 0, "the first line and half the announcement");
  // For an echo of the half to arrive, if there were one.
  await sleep(200);
  assert.equal(wrapper.stdout().toString(), "first line\n");
  assert.deepEqual(pairOf(run.row()), [null, null]);
  assert.equal("sessionId" in run.record(), false);

  writeFileSync(first, "");
  const echoed = Buffer.concat([Buffer.from("first line\n"), line]);
  await until(() => wrapper.stdout().length >= echoed.length, "the announcement to be echoed");
  assert.deepEqual(wrapper.stdout(), echoed);
  assert.deepEqual([run.record().sessionId, run.record().transcriptPath], ["own-session", transcript]);
  assert.deepEqual(pairOf(run.row()), ["own-session", transcript]);
  assert.equal(agentRunning(run.runDir)(), true);
  assert.equal(run.row().result, "running");
  assert.deepEqual(launched(run.row()), stubbed);

  writeFileSync(second, "");
  const [code] = await wrapper.closed;
  assert.equal(code, 0, wrapper.stderr());
  assert.deepEqual(wrapper.stdout(), Buffer.concat([echoed, later, Buffer.from("tail")]));
  assert.deepEqual(pairOf(run.row()), ["own-session", transcript]);
  assert.deepEqual([run.record().sessionId, run.record().transcriptPath], ["own-session", transcript]);
  assert.equal(run.row().result, "reported");
  assert.deepEqual(tokensOf(run.row()), ownTokens);

  // The next step judges the session by the announced transcript.
  const paths = statePaths(process.env, "t");
  const db = openDb(paths.db);
  try {
    const factory = await loadFactory(repo);
    const claim = claimAttempt(db, {
      factory: "t", repo, slug: "delayed", title: "delayed", goal: "g", definitionHash: factory.hash, role: "implementer",
      checks: [], minutes: 60, lastRunDir: 0, runDir: paths.attempt,
    });
    assert.ok("attemptId" in claim);
    const session = await chooseSession(db, {
      id: claim.attemptId, orderId: "t/delayed", definition: factory.definition, hash: factory.hash, worktree: run.worktree,
      role: { ...factory.definition.roles.implementer!, kind: "implement" },
    });
    assert.match(session.why!, /holds 170001 of 200000 tokens/);
  } finally {
    db.close();
  }
});

for (const between of [false, true]) {
  const when = between ? "between its two writes" : "after both writes";
  test(`reconcile keeps the session of a wrapper killed ${when}`, options, async (t) => {
    const slug = between ? "torn" : "killed";
    const run = await lateAttempt(t, slug);
    const transcript = join(root, "sessions", `${slug}.jsonl`);
    const go = join(root, `${slug}.go`);
    const wrapper = run.wrap([
      { write: [transcript, transcriptOf(own)], gate: go },
      out(announced("own-session", transcript)),
      { gate: join(root, "never") },
    ]);
    await until(agentRunning(run.runDir), "the agent");

    if (between) {
      // Holds back the write of the row. `openDb` gives up after 5 seconds, so the wrapper is killed at once.
      const lock = new DatabaseSync(statePaths(process.env, "t").db, { timeout: 5_000 });
      try {
        lock.exec("BEGIN IMMEDIATE");
        writeFileSync(go, "");
        await until(() => run.record().sessionId, "the record to hold the session");
        assert.equal(wrapper.stdout().length, 0);
        wrapper.child.kill("SIGKILL");
        await wrapper.exited;
        lock.exec("ROLLBACK");
      } finally {
        lock.close();
      }
      assert.deepEqual(pairOf(run.row()), [null, null]);
    } else {
      writeFileSync(go, "");
      await until(() => wrapper.stdout().length > 0, "the announcement to be echoed");
      wrapper.child.kill("SIGKILL");
      await wrapper.exited;
      assert.deepEqual(pairOf(run.row()), ["own-session", transcript]);
    }

    const reconciled = churn(["reconcile"]);
    assert.equal(reconciled.status, 0, reconciled.stderr);
    assert.deepEqual(pairOf(run.row()), ["own-session", transcript]);
    assert.equal(run.row().result, "lost");
    assert.deepEqual(tokensOf(run.row()), ownTokens);
  });
}

test("a second wrapper of a bound launch starts no agent", options, async (t) => {
  const run = await lateAttempt(t, "twice");
  const go = join(root, "twice.go");
  const first = run.wrap([out(announced("own-session", join(root, "sessions", "twice.jsonl"))), { gate: go }]);
  await until(() => first.stdout().length > 0, "the announcement to be echoed");
  const before = [run.row(), run.record()];

  // The first agent has read its plan already, so this one is for an agent that the second wrapper would start.
  const spawned = join(root, "twice.spawned");
  const second = run.wrap([{ write: [spawned, ""] }]);
  const [code] = await second.closed;
  assert.equal(code, 1, second.stderr());
  assert.match(second.stderr(), /has been launched already/);
  assert.equal(existsSync(spawned), false);
  assert.deepEqual([run.row(), run.record()], before);

  writeFileSync(go, "");
  await first.closed;
});

test("an announcement that cannot be recorded ends the agent", options, async (t) => {
  const run = await lateAttempt(t, "unkept");
  const go = join(root, "unkept.go");
  const announcement = announced("own-session", join(root, "sessions", "unkept.jsonl"));
  // The agent ends only if the wrapper ends it.
  const wrapper = run.wrap([{ gate: go }, out(announcement), { gate: join(root, "never") }]);
  await until(agentRunning(run.runDir), "the agent");
  // No file can be renamed onto a directory.
  const path = join(run.runDir, "attempt.json");
  renameSync(path, `${path}.kept`);
  mkdirSync(path);
  writeFileSync(go, "");
  await wrapper.closed;
  rmdirSync(path);
  renameSync(`${path}.kept`, path);

  const row = run.row();
  assert.equal(row.result, "not_started", wrapper.stderr());
  assert.match(row.summary, /^the announced session could not be recorded: E[A-Z]+$/);
  assert.equal(json(run.runDir, "attempt-result.json").signal, "SIGTERM");
  assert.deepEqual(pairOf(row), [null, null]);
  assert.equal("sessionId" in run.record(), false);
  assert.equal("transcriptPath" in run.record(), false);
});

test("a surviving wrapper repairs a row whose write failed", options, async (t) => {
  const run = await lateAttempt(t, "repaired");
  const transcript = join(root, "sessions", "repaired.jsonl");
  const go = join(root, "repaired.go");
  const exit = join(root, "repaired.exit");
  const wrapper = run.wrap([
    { write: [transcript, transcriptOf(own)], gate: go },
    out(announced("own-session", transcript)),
    { gate: exit },
  ]);
  await until(agentRunning(run.runDir), "the agent");

  const lock = new DatabaseSync(statePaths(process.env, "t").db, { timeout: 5_000 });
  try {
    lock.exec("BEGIN IMMEDIATE");
    writeFileSync(go, "");
    // The echo follows the write of the row, so by then `openDb` has given up on the lock.
    await until(() => wrapper.stdout().length > 0, "the announcement to be echoed");
    lock.exec("ROLLBACK");
  } finally {
    lock.close();
  }
  assert.deepEqual(pairOf(run.row()), [null, null]);

  writeFileSync(exit, "");
  await wrapper.closed;
  assert.equal(run.row().result, "reported", wrapper.stderr());
  assert.deepEqual(pairOf(run.row()), [run.record().sessionId, run.record().transcriptPath]);
  assert.deepEqual(pairOf(run.row()), ["own-session", transcript]);
});

for (const [name, announcement] of [
  ["relative", announced("own-session", "sessions/relative.jsonl")],
  ["unterminated", announced("own-session", join(root, "sessions", "unterminated.jsonl")).subarray(0, -1)],
] as const) {
  test(`a ${name} announcement leaves the attempt not started`, options, async (t) => {
    const run = await lateAttempt(t, name);
    const wrapper = run.wrap([out(announcement)]);
    await wrapper.closed;

    assert.deepEqual(wrapper.stdout(), announcement, wrapper.stderr());
    const row = run.row();
    assert.equal(row.result, "not_started");
    assert.match(row.summary, /exited before it announced its session \(exit code 0\)/);
    assert.deepEqual(pairOf(row), [null, null]);
    assert.equal("sessionId" in run.record(), false);
    assert.equal("transcriptPath" in run.record(), false);
    assert.deepEqual([...tokensOf(row), row.outcome], [null, null, null, null, null]);
    const result = json(run.runDir, "attempt-result.json");
    assert.equal("outcome" in result, false);
    assert.equal("summary" in result, false);
  });
}

test("an owner's stop wins over a missing announcement", options, async (t) => {
  const run = await lateAttempt(t, "halted");
  const go = join(root, "halted.go");
  const wrapper = run.wrap([{ gate: go }]);
  await until(agentRunning(run.runDir), "the agent");
  const db = openDb(statePaths(process.env, "t").db);
  try {
    assert.equal(markStopped(db, run.id, "hold"), true);
  } finally {
    db.close();
  }
  writeFileSync(go, "");
  await wrapper.closed;

  assert.equal(run.row().result, "stopped", wrapper.stderr());
});

test("a late-bound agent that cannot be started says so", options, async (t) => {
  const run = await lateAttempt(t, "absent", ["no-such-program"]);
  const wrapper = run.wrap();
  await wrapper.closed;

  assert.equal(run.row().result, "not_started", wrapper.stderr());
  assert.equal(run.row().summary, "the agent could not be started: ENOENT");
});

// The Codex adapter and reader, run by the real wrapper with a fake `codex` for a model.
installFakeCodex();
openCodexAllowance();

const rowOf = (slug: string, id: string) => attemptsOf(slug).find((row) => row.attempt_id === id);

for (const [role, access, profile] of [["sol", "read", ":read-only"], ["terra", "write", ":workspace"]] as const) {
  test(`a Codex ${access} role runs with stdin closed and binds its own session`, options, async (t) => {
    const slug = `codex-${access}`;
    const sessions: string[] = [];
    for (let n = 0; n < 2; n++) {
      const { id, runDir } = await codexLaunch(role, slug);
      const wrapper = codexWrapper(t, runDir);
      // Echoed, so the wrapper has looked for the file before there is one.
      await announcement(wrapper);
      assert.equal(json(runDir, "attempt.json").sessionId, undefined);
      writeFileSync(fake("go"), "");
      const [code] = await wrapper.closed;
      assert.equal(code, 0, wrapper.stderr());

      const record = json(runDir, "attempt.json");
      const argv = JSON.parse(readFileSync(fake("argv.json"), "utf8"));
      assert.deepEqual(argv, record.argv);
      assert.ok(argv.includes(`permissions.factory.extends="${profile}"`));
      assert.ok(!argv.includes("resume"));
      assert.equal(readFileSync(fake("stdin"), "utf8"), "");
      const own = JSON.parse(readFileSync(fake("session.json"), "utf8"));
      assert.deepEqual([record.sessionId, record.transcriptPath], [own.id, own.file]);
      const row = rowOf(slug, id);
      assert.deepEqual(pairOf(row), [own.id, own.file]);
      assert.equal(row.result, "reported", wrapper.stderr());
      assert.deepEqual(tokensOf(row), [60, 40, 0, 7]);
      assert.equal(json(runDir, "attempt-result.json").outcome, "done");
      sessions.push(own.id);
    }
    assert.notEqual(sessions[0], sessions[1]);
  });
}

/** Runs `use` while a file of the Codex home is a link that leads out of it. */
async function linkedOut(name: string, use: () => Promise<void>) {
  const link = join(codexHome, name);
  const outside = join(root, `outside-${name}`);
  writeFileSync(outside, "kept");
  symlinkSync(outside, link);
  try {
    await use();
  } finally {
    rmSync(link);
  }
}

test("a Codex start is refused where its agent may not run", options, async () => {
  const refused = async (slug: string, message: RegExp, change?: (factory: Factory) => void) => {
    rmSync(fake("argv.json"), { force: true });
    await assert.rejects(codexLaunch("sol", slug, { change }), message);
    assert.equal(attemptsOf(slug)[0].result, "not_started");
    assert.equal(existsSync(fake("argv.json")), false);
  };
  await refused("codex-work", /work installation/, (factory) => (factory.config.side = "work"));
  await refused("codex-hooked", /takes no hooks/, (factory) => {
    factory.definition.roles.sol!.hooks = [{ format: "claude-code", events: {} }] as never;
  });
  for (const [name, slug] of [["AGENTS.md", "codex-agents"], [".env", "codex-env"]] as const) {
    await linkedOut(name, () => refused(slug, new RegExp(`${name.replace(".", "\\.")} in the Codex home links outside`)));
  }
});

test("the wrapper refuses a Codex home that has changed since the start", options, async (t) => {
  const { id, runDir } = await codexLaunch("sol", "codex-changed");
  await linkedOut("AGENTS.md", async () => {
    const wrapper = codexWrapper(t, runDir);
    await wrapper.closed;

    const row = rowOf("codex-changed", id);
    assert.equal(row.result, "not_started", wrapper.stderr());
    assert.match(row.summary, /AGENTS\.md in the Codex home links outside/);
    assert.equal(existsSync(fake("argv.json")), false);
  });
});

const trustCache = () => join(statePaths(process.env, "t").top, "codex-hook-trust.json");

/** Runs the wrapper of a new `sol` attempt to its end, and lets the agent finish if one starts. */
async function runSol(t: TestContext, slug: string) {
  const { id, runDir } = await codexLaunch("sol", slug);
  const wrapper = codexWrapper(t, runDir);
  let ended = false;
  void wrapper.closed.then(() => (ended = true));
  await until(() => ended || wrapper.stdout().includes("thread.started"), "the agent, or the wrapper's end");
  writeFileSync(fake("go"), "");
  await wrapper.closed;
  return { runDir, row: rowOf(slug, id), stderr: wrapper.stderr() };
}

test("the hook is confirmed with the launch's settings, once for each binary, version and script", options, async (t) => {
  rmSync(trustCache(), { force: true });
  const before = probes().length;
  const { runDir, row, stderr } = await runSol(t, "trust-first");
  assert.equal(row.result, "reported", stderr);
  const record = json(runDir, "attempt.json");
  const launched: string[] = record.argv;
  const settings = launched.flatMap((arg, i) => (arg === "--disable" || arg === "-c" ? [arg, launched[i + 1]!] : []));
  assert.equal(probes().length, before + 1);
  assert.deepEqual(probes().at(-1), {
    argv: ["app-server", "-c", 'cli_auth_credentials_store="ephemeral"', ...settings],
    codexHome,
  });

  // A bound session ends a second wrapper before it asks anything.
  rmSync(trustCache());
  const again = codexWrapper(t, runDir);
  await again.closed;
  assert.match(again.stderr(), /has been launched already/);
  assert.equal(probes().length, before + 1);
  assert.equal(existsSync(fake("argv.json")), false);

  assert.equal((await runSol(t, "trust-second")).row.result, "reported");
  assert.equal((await runSol(t, "trust-third")).row.result, "reported");
  assert.equal(probes().length, before + 2);

  writeFileSync(fake("version"), "codex-cli 0.0.1-fake\n");
  t.after(() => rmSync(fake("version"), { force: true }));
  assert.equal((await runSol(t, "trust-newer")).row.result, "reported");
  assert.equal(probes().length, before + 3);

  // The same launch, but for a hook of another script.
  const script = join(root, "other-hook.mjs");
  const rulesPath = join(realpathSync(runDir), "codex-rules.json");
  const confirm = () => {
    const [hook, state] = hookSettings(rulesPath, script);
    return confirmCodexHook({
      codex: fake("codex"),
      argv: launched.map((arg) => (arg.startsWith("hooks.PreToolUse=") ? hook! : arg.startsWith("hooks.state=") ? state! : arg)),
      env: { ...process.env, CODEX_HOME: codexHome },
      worktree: record.worktree,
      rulesPath,
      cachePath: trustCache(),
      script,
    });
  };
  for (const [n, content] of [[4, "one"], [4, "one"], [5, "two"]] as const) {
    writeFileSync(script, content);
    await confirm();
    assert.equal(probes().length, before + n);
  }

  // Only the newest 20 confirmations are kept.
  writeFileSync(trustCache(), JSON.stringify(Array.from({ length: 25 }, (_, n) => `old-${n}`)));
  writeFileSync(script, "three");
  await confirm();
  const kept: string[] = JSON.parse(readFileSync(trustCache(), "utf8"));
  assert.deepEqual([kept.length, kept[1], statSync(trustCache()).mode & 0o777], [20, "old-0", 0o600]);
});

test("a terminal closed while the hook is confirmed starts no agent", options, async (t) => {
  rmSync(trustCache(), { force: true });
  writeFileSync(fake("mode"), "held");
  t.after(() => {
    for (const name of ["mode", "release"]) rmSync(fake(name), { force: true });
  });
  const before = probes().length;
  const { id, runDir } = await codexLaunch("sol", "trust-closed");
  const wrapper = codexWrapper(t, runDir);
  await until(() => probes().length > before, "the probe");
  wrapper.child.kill("SIGTERM");
  // For the signal to arrive, with the answer still held back.
  await sleep(200);
  writeFileSync(fake("release"), "");
  await wrapper.closed;

  const row = rowOf("trust-closed", id);
  assert.equal(row.result, "not_started", wrapper.stderr());
  assert.match(row.summary, /the terminal was closed/);
  assert.equal(existsSync(fake("argv.json")), false);
});

test("a start whose hook is not confirmed runs no agent, and nothing is cached", options, async (t) => {
  t.after(() => {
    for (const name of ["mode", "version"]) rmSync(fake(name), { force: true });
  });
  const cases: [string, string, RegExp][] = [
    ["mode", "untrusted", /Codex calls it untrusted/],
    ["mode", "modified", /Codex calls it modified/],
    ["mode", "missing", /does not list it/],
    ["mode", "garbled", /not JSON/],
    ["mode", "error", /answered with an error/],
    ["mode", "exit", /exited before it answered/],
    ["mode", "silent", /did not answer within 20 seconds/],
    ["version", "", /names no version/],
  ];
  for (const [file, content, reason] of cases) {
    rmSync(trustCache(), { force: true });
    writeFileSync(fake(file), content);
    const { row, stderr } = await runSol(t, `trust-${content || "unnamed"}`);
    rmSync(fake(file));
    assert.equal(row.result, "not_started", stderr);
    assert.match(row.summary, reason);
    assert.equal(existsSync(fake("argv.json")), false, content);
    assert.equal(existsSync(trustCache()), false, content);
  }
});
