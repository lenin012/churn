// What the runtime does outside a Codex worker's sandbox (ADR 0120), with a fake `codex` for a model.
import {
  CHURN_CONFIG_DIR, CHURN_STATE_DIR, git, HOME, json, makeRepo, PROJECT_STATE_DIR, repo, root, TEST_LIMIT_MS, until,
  worker,
} from "../env.ts";
import { codexHome, codexLaunch, codexWrapper, fake, installFakeCodex } from "../fake-codex.ts";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { judge } from "@churn/agents";
import { fakeModel } from "../fake.ts";
import { foremanFactory } from "../foreman-factory.ts";
import { locked } from "../../src/db/locks.ts";

const files = foremanFactory();
files[".factory/workers/sol/worker.md"] = worker("spec", "harness:\n  type: codex\n  model: gpt-6.2-sol\n");
files[".factory/workers/terra/worker.md"] = worker(
  "implement",
  "harness:\n  type: codex\n  model: gpt-6.1-terra\nx-churn:\n  permissions:\n    access: write\n",
);
files[".factory/workers/plain/worker.md"] = worker("custom", "harness:\n  type: claude-code\n  model: sonnet\n");
// Outside the worktree: how often the check ran, and what it was given.
const runs = join(root, "check-runs");
const given = join(root, "check-env");
files[".factory/factory.yaml"] = files[".factory/factory.yaml"]!.replace(
  /^    fixed: .*$/m,
  // The only check that an implementer runs.
  `$&\n    typecheck: { run: "echo ran >> '${runs}'; env > '${given}'", inheritEnv: [DECLARED, ACCOUNT_KEY], required: false }`,
);
files["doomed.txt"] = "tracked\n";
files["src/kept.txt"] = "kept\n";
makeRepo(files);
writeFileSync(join(HOME!, ".claude.json"), JSON.stringify({ projects: { [repo]: { hasTrustDialogAccepted: true } } }));
await fakeModel(CHURN_STATE_DIR!, HOME!);
installFakeCodex();
writeFileSync(
  join(CHURN_CONFIG_DIR!, "config.yaml"),
  `accounts:
  personal: { env: { CODEX_HOME: ${codexHome} }, secretEnv: { ACCOUNT_KEY: key } }
  work: {}
secrets:
  key: { env: KEY_SOURCE }
`,
);
process.env.KEY_SOURCE = "kept-from-setup";
// As if the wrapper's terminal had it too.
process.env.ACCOUNT_KEY = "kept-from-setup";
process.env.DECLARED = "declared-value";
const options = { timeout: TEST_LIMIT_MS };

function rowOf(slug: string): any {
  const db = new DatabaseSync(join(PROJECT_STATE_DIR, "churn.sqlite"), { timeout: 5_000 });
  try {
    return { ...db.prepare("SELECT * FROM attempts WHERE order_id = ?").get(`t/${slug}`) };
  } finally {
    db.close();
  }
}

/** Launches a `sol` attempt whose runner has these setup commands, and starts its wrapper. */
async function setUp(t: TestContext, slug: string, setupCommands: string[], minutes = 10) {
  const { runDir } = await codexLaunch("sol", slug, {
    change: (factory) => {
      const role = factory.definition.roles.sol!;
      role.setupCommands = setupCommands;
      role.limits = { minutes };
    },
  });
  rmSync(fake("files.json"), { force: true });
  const record = json(runDir, "attempt.json");
  return { runDir, record, inWorktree: (name: string) => join(record.worktree, name), wrapper: codexWrapper(t, runDir) };
}

/** Lets the agent finish. */
async function finish(wrapper: ReturnType<typeof codexWrapper>) {
  await until(() => wrapper.stdout().includes("thread.started"), "the announcement");
  writeFileSync(fake("go"), "");
  await wrapper.closed;
}

test("setup runs in the worktree before Codex starts, with no login, secret or network for it", options, async (t) => {
  const run = await setUp(t, "ready", ["pwd > where.txt", "env > env.txt"]);
  await finish(run.wrapper);

  assert.equal(rowOf("ready").result, "reported", run.wrapper.stderr());
  const seen: string[] = JSON.parse(readFileSync(fake("files.json"), "utf8"));
  assert.ok(seen.includes("where.txt") && seen.includes("env.txt"), seen.join(" "));
  assert.equal(readFileSync(run.inWorktree("where.txt"), "utf8").trim(), run.record.worktree);
  const env = readFileSync(run.inWorktree("env.txt"), "utf8");
  assert.match(env, /^CHURN_CHECK=1$/m);
  assert.doesNotMatch(env, /ACCOUNT_KEY|KEY_SOURCE|kept-from-setup|CODEX_HOME|CHURN_ATTEMPT|CHURN_WORKER/);
  assert.ok(existsSync(join(run.runDir, "setup/1.log")) && existsSync(join(run.runDir, "setup/2.log")));
  const settings = run.record.argv.filter((arg: string) => !arg.startsWith("developer_instructions="));
  assert.ok(!settings.some((arg: string) => /network/i.test(arg)));
});

test("only a Codex role with setup commands has them in its record", options, async () => {
  const change = (factory: { definition: { roles: Record<string, { setupCommands: string[] }> } }) => {
    factory.definition.roles.plain!.setupCommands = ["true"];
  };
  const claude = await codexLaunch("plain", "claude-setup", { change });
  assert.equal("setup" in json(claude.runDir, "attempt.json"), false);
  const none = await codexLaunch("sol", "no-setup");
  assert.equal("setup" in json(none.runDir, "attempt.json"), false);
});

test("a Codex worker checks and deletes through the runtime's tools, and the check's pass is the proof", options, async (t) => {
  const outside = join(root, "outside.txt");
  writeFileSync(outside, "kept\n");
  const refusals: [string, object, RegExp][] = [
    ["churn_rm", { path: "src" }, /it is a folder/],
    ["churn_rm", { path: ".git/config" }, /it belongs to git/],
    ["churn_rm", { path: outside }, /outside the worktree/],
    ["churn_check", { check: "typecheck" }, /may not name the check typecheck/],
    ["churn_check", { check: "unit", files: ["a.test.ts"] }, /may not name the check unit/],
    ["churn_check", { files: ["a.test.ts"] }, /`files` needs `check`/],
    ["churn_check", { check: "--help" }, /must be the name of a check/],
    ["churn_check", { cwd: "/" }, /takes no cwd/],
    ["churn_check", { env: {} }, /takes no env/],
    ["churn_rm", { path: "src/kept.txt", attempt: "other" }, /takes no attempt/],
    ["churn_land", {}, /no such tool/],
  ];
  const calls = [["churn_rm", { path: "doomed.txt" }], ...refusals, ["churn_check", {}]];
  writeFileSync(fake("calls.json"), JSON.stringify(calls));
  writeFileSync(fake("ending"), JSON.stringify({ last_agent_message: "COMMIT: fix: remove doomed file\nOUTCOME: done" }));
  t.after(() => rmSync(fake("calls.json"), { force: true }));
  t.after(() => rmSync(fake("ending"), { force: true }));
  const { id, runDir } = await codexLaunch("terra", "tools", { checks: ["typecheck"] });
  const record = json(runDir, "attempt.json");
  const start = git(record.worktree, "rev-parse", "HEAD");
  const wrapper = codexWrapper(t, runDir);
  await finish(wrapper);
  assert.equal(wrapper.child.exitCode, 0, wrapper.stderr());
  assert.equal(rowOf("tools").result, "reported", wrapper.stderr());

  const head = git(record.worktree, "rev-parse", "HEAD");
  assert.notEqual(head, start);
  assert.equal(git(record.worktree, "ls-tree", "-r", "--name-only", "HEAD", "doomed.txt", "src/kept.txt"), "src/kept.txt");
  const proofDb = new DatabaseSync(join(PROJECT_STATE_DIR, "churn.sqlite"), { timeout: 5_000 });
  try {
    assert.ok(proofDb.prepare("SELECT 1 FROM proofs WHERE attempt_id = ? AND name = ? AND commit_sha = ? AND passed = 1")
      .get(id, "typecheck", head));
  } finally {
    proofDb.close();
  }

  const results = JSON.parse(readFileSync(fake("results.json"), "utf8"));
  assert.equal(results.discover.code, -32601);
  assert.deepEqual(results.tools, ["churn_check", "churn_rm"]);
  const [removed, ...rest] = results.calls;
  const checked = rest.pop();
  assert.equal(removed.isError, false, removed.content[0].text);
  for (const [i, [name, input, reason]] of refusals.entries()) {
    assert.equal(rest[i].isError, true, `${name} ${JSON.stringify(input)}`);
    assert.match(rest[i].content[0].text, reason);
  }
  assert.equal(checked.isError, false, checked.content[0].text);
  assert.match(checked.content[0].text, /typecheck passed/);
  assert.equal(readFileSync(runs, "utf8"), "ran\n", "the wrapper must reuse the tool's pass");
  assert.equal(existsSync(join(record.worktree, "doomed.txt")), false);
  assert.equal(git(record.worktree, "ls-files", "doomed.txt", "src"), "src/kept.txt");
  assert.equal(readFileSync(outside, "utf8"), "kept\n");

  const env = readFileSync(given, "utf8");
  assert.match(env, /^DECLARED=declared-value$/m);
  assert.doesNotMatch(env, /ACCOUNT_KEY|kept-from-setup|NODE_CHANNEL_FD|NODE_CHANNEL_SERIALIZATION_MODE/);
  assert.ok(!results.environment.includes("CHURN_ATTEMPT") && !results.environment.includes("CHURN_CHECK_ENV"));
  assert.equal(results.handedOver, true);
  assert.equal(existsSync(join(runDir, "codex-check-env.json")), false);

  // The tools are the only way: the shell form and the factory's state stay closed.
  const rules = json(runDir, "codex-rules.json");
  const db = join(PROJECT_STATE_DIR, "churn.sqlite");
  const patch = `*** Begin Patch\n*** Update File: ${db}\n+x\n*** End Patch`;
  for (const [tool_name, command] of [["Bash", "churn check"], ["Bash", `echo x > ${db}`], ["apply_patch", patch]]) {
    assert.ok(judge(rules, { tool_name, tool_input: { command }, cwd: record.worktree }), command);
  }
  assert.ok(record.argv.some((arg: string) => arg.includes(`${JSON.stringify(db)}="deny"`)));
});

/** The server alone, over a stand-in `churn`, with a role that may name only `unit`. */
function server(t: TestContext, name: string, ipc = false) {
  const runDir = join(root, name);
  const worktree = join(runDir, "wt");
  mkdirSync(worktree, { recursive: true });
  const churn = join(runDir, "churn");
  writeFileSync(
    churn,
    ipc ? `#!${process.execPath}
const fs = require('node:fs');
const file = process.argv[4];
fs.appendFileSync('runs', file + '\\n');
if (file === 'short') { console.log('still running'); process.exit(0); }
process.send({ type: 'check-in', name: 'unit', elapsedMs: 1000 });
const timer = setInterval(() => {
  if (fs.existsSync(file + '.release')) {
    clearInterval(timer);
    console.log(file === 'failure' ? 'failed output' : 'passed output');
    process.exit(file === 'failure' ? 1 : 0);
  }
}, 20);
process.on('SIGTERM', () => { fs.writeFileSync(file + '.ended', ''); process.exit(1); });
` : `#!/bin/sh
case "$3" in
  broken.ts) echo failed >&2; exit 1 ;;
  slow-*) echo ran >> "$3.runs"; trap 'touch "$3.ended"; exit 0' TERM; touch "$3.begun"; while :; do sleep 0.1; done ;;
esac
echo "ran $* $CHURN_WORKER $CHURN_ATTEMPT $CHURN_CHECK_ENV"
`,
    { mode: 0o755 },
  );
  writeFileSync(join(runDir, "attempt.json"), JSON.stringify({ worktree }));
  writeFileSync(join(runDir, "codex-rules.json"), JSON.stringify({ actions: { check: ["unit"], rm: false } }));
  writeFileSync(join(runDir, "codex-check-env.json"), "{}");
  const module = fileURLToPath(new URL("../../src/codex-worker-actions.ts", import.meta.url));
  const child = spawn(process.execPath, [module, churn, runDir], { stdio: ["pipe", "pipe", "inherit"] });
  t.after(() => void child.kill("SIGKILL"));
  const answers = new Map<number, any>();
  createInterface({ input: child.stdout }).on("line", (line) => {
    const message = JSON.parse(line);
    answers.set(message.id, message);
  });
  let next = 0;
  const send = (method: string, params: object, id?: number) =>
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
  const ask = async (method: string, params: object = {}) => {
    const id = next++;
    send(method, params, id);
    return (await until(() => answers.get(id), method)).result;
  };
  const begin = (file: string) => {
    const id = next++;
    send("tools/call", { name: "churn_check", arguments: { check: "unit", files: [file] } }, id);
    return id;
  };
  const inWorktree = (file: string) => join(worktree, file);
  return { runDir, child, answers, send, ask, begin, inWorktree };
}

test("a role that may name only some checks runs the bare form and those", options, async (t) => {
  const { runDir, ask } = server(t, "forms");
  assert.deepEqual((await ask("tools/list")).tools.map((tool: { name: string }) => tool.name), ["churn_check"]);
  assert.deepEqual(await ask("ping"), {});
  const call = async (name: string, input: object) => {
    const { isError, content } = await ask("tools/call", { name, arguments: input });
    return [isError, content[0].text.trim()];
  };
  const ran = (args: string) => [false, `ran ${args} 1 ${runDir} {}`];
  assert.deepEqual(await call("churn_check", {}), ran("check"));
  assert.deepEqual(await call("churn_check", { check: "unit" }), ran("check unit"));
  assert.deepEqual(await call("churn_check", { check: "unit", files: ["a.ts", "b.ts"] }), ran("check unit a.ts b.ts"));
  assert.deepEqual(await call("churn_check", { check: "unit", files: ["broken.ts"] }), [true, "failed"]);
  const refused: [string, object][] = [
    ["churn_check", { check: "typecheck" }],
    ["churn_check", { check: "integration", files: ["a.ts"] }],
    ["churn_check", { check: "unit", files: ["--x"] }],
    ["churn_check", { check: "unit", files: [""] }],
    ["churn_check", { check: "unit", files: "a.ts" }],
    ["churn_rm", { path: "a.ts" }],
  ];
  for (const [name, input] of refused) {
    const [isError, text] = await call(name, input);
    assert.ok(isError && !text.startsWith("ran"), `${name} ${JSON.stringify(input)}: ${text}`);
  }
});

test("running checks return their original result on a matching call", options, async (t) => {
  const { answers, begin, inWorktree } = server(t, "notices", true);
  const first = begin("held");
  const notice = await until(() => answers.get(first), "running notice");
  assert.match(notice.result.content[0].text, /still running.*same arguments/);
  const follow = begin("held");
  writeFileSync(inWorktree("held.release"), "");
  const verdict = await until(() => answers.get(follow), "verdict");
  assert.equal(verdict.result.isError, false);
  assert.match(verdict.result.content[0].text, /passed output/);
  assert.equal(readFileSync(inWorktree("runs"), "utf8"), "held\n");

  const failed = begin("failure");
  await until(() => answers.get(failed), "failure notice");
  writeFileSync(inWorktree("failure.release"), "");
  await until(() => readFileSync(inWorktree("runs"), "utf8").includes("failure"), "failure execution");
  const retrieval = begin("failure");
  const failure = await until(() => answers.get(retrieval), "failure verdict");
  assert.equal(failure.result.isError, true);
  assert.match(failure.result.content[0].text, /failed output/);

  const short = begin("short");
  const shortResult = await until(() => answers.get(short), "short verdict");
  assert.equal(shortResult.result.content[0].text.trim(), "still running");
});

test("a running notice keeps the real check lock and test-line turn until its verdict", options, async (t) => {
  const { runDir } = await codexLaunch("terra", "real-notice", { checks: ["typecheck"] });
  const record = json(runDir, "attempt.json");
  const release = join(root, "real-notice-release");
  const started = join(root, "real-notice-started");
  const count = join(root, "real-notice-runs");
  writeFileSync(join(runDir, "attempt.json"), JSON.stringify({ ...record, testLine: true, layered: false,
    commandCheckInMinutes: 0.005, checks: [{ name: "slow", timeoutMinutes: 1,
      run: `echo ran >> '${count}'; touch '${started}'; while test ! -e '${release}'; do sleep 0.05; done` }] }));
  writeFileSync(join(runDir, "codex-check-env.json"), JSON.stringify(process.env));
  const module = fileURLToPath(new URL("../../src/codex-worker-actions.ts", import.meta.url));
  const child = spawn(process.execPath, [module, join(CHURN_STATE_DIR!, "bin", "churn"), runDir],
    { stdio: ["pipe", "pipe", "inherit"] });
  t.after(() => { writeFileSync(release, ""); child.kill("SIGKILL"); });
  const answers = new Map<number, any>();
  createInterface({ input: child.stdout }).on("line", (line) => {
    const message = JSON.parse(line);
    answers.set(message.id, message);
  });
  const call = (id: number) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call",
    params: { name: "churn_check", arguments: {} } })}\n`);
  call(1);
  await until(() => existsSync(started), "real check starts");
  const notice = await until(() => answers.get(1), "real check notice");
  assert.match(notice.result.content[0].text, /still running.*same arguments/);
  assert.equal(locked(join(runDir, "check.lock")), true);
  const db = new DatabaseSync(join(PROJECT_STATE_DIR, "churn.sqlite"), { timeout: 5_000 });
  try {
    assert.equal(db.prepare("SELECT count(*) AS n FROM test_line WHERE order_id = ? AND granted = 1")
      .get("t/real-notice")!.n, 1);
    assert.equal(db.prepare("SELECT count(*) AS n FROM proofs WHERE order_id = ? AND passed = 1")
      .get("t/real-notice")!.n, 0);
    assert.equal(db.prepare("SELECT count(*) AS n FROM check_passes WHERE order_id = ?")
      .get("t/real-notice")!.n, 0);
    call(2);
    writeFileSync(release, "");
    const verdict = await until(() => answers.get(2), "real check verdict");
    assert.equal(verdict.result.isError, false, verdict.result.content[0].text);
    assert.match(verdict.result.content[0].text, /slow passed/);
    assert.equal(readFileSync(count, "utf8"), "ran\n");
    assert.equal(locked(join(runDir, "check.lock")), false);
    assert.equal(db.prepare("SELECT count(*) AS n FROM test_line WHERE order_id = ?").get("t/real-notice")!.n, 0);
    assert.equal(db.prepare("SELECT count(*) AS n FROM check_passes WHERE order_id = ?")
      .get("t/real-notice")!.n, 1);
  } finally {
    db.close();
    child.stdin.end();
  }
});

test("a real Codex check with no interval waits for its ordinary verdict", options, async (t) => {
  const { runDir } = await codexLaunch("terra", "real-unset", { checks: ["typecheck"] });
  const record = json(runDir, "attempt.json");
  delete record.commandCheckInMinutes;
  const release = join(root, "real-unset-release");
  const started = join(root, "real-unset-started");
  writeFileSync(join(runDir, "attempt.json"), JSON.stringify({ ...record, checks: [{ name: "slow", timeoutMinutes: 1,
    run: `touch '${started}'; while test ! -e '${release}'; do sleep 0.05; done` }] }));
  writeFileSync(join(runDir, "codex-check-env.json"), JSON.stringify(process.env));
  const module = fileURLToPath(new URL("../../src/codex-worker-actions.ts", import.meta.url));
  const child = spawn(process.execPath, [module, join(CHURN_STATE_DIR!, "bin", "churn"), runDir], { stdio: ["pipe", "pipe", "inherit"] });
  t.after(() => { writeFileSync(release, ""); child.kill("SIGKILL"); });
  const answers = new Map<number, any>();
  createInterface({ input: child.stdout }).on("line", (line) => { const message = JSON.parse(line); answers.set(message.id, message); });
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "churn_check", arguments: {} } })}\n`);
  await until(() => existsSync(started), "unset Codex check starts");
  await sleep(1200);
  assert.equal(answers.has(1), false);
  writeFileSync(release, "");
  const verdict = await until(() => answers.get(1), "unset Codex verdict");
  assert.equal(verdict.result.isError, false);
  assert.match(verdict.result.content[0].text, /slow passed/);
  child.stdin.end();
});

test("real multi-check calls report each executing command once and collect one verdict", options, async (t) => {
  const { runDir } = await codexLaunch("terra", "real-multiple", { checks: ["typecheck"] });
  const record = json(runDir, "attempt.json");
  const first = join(root, "multiple-first");
  const second = join(root, "multiple-second");
  const count = join(root, "multiple-runs");
  const command = (name: string, release: string) => ({ name, timeoutMinutes: 1,
    run: `echo ${name} >> '${count}'; while test ! -e '${release}'; do sleep 0.05; done` });
  writeFileSync(join(runDir, "attempt.json"), JSON.stringify({ ...record, testLine: true, layered: false,
    commandCheckInMinutes: 0.005, checks: [command("first", first), command("second", second)] }));
  writeFileSync(join(runDir, "codex-check-env.json"), JSON.stringify(process.env));
  const module = fileURLToPath(new URL("../../src/codex-worker-actions.ts", import.meta.url));
  const child = spawn(process.execPath, [module, join(CHURN_STATE_DIR!, "bin", "churn"), runDir],
    { stdio: ["pipe", "pipe", "inherit"] });
  t.after(() => { writeFileSync(first, ""); writeFileSync(second, ""); child.kill("SIGKILL"); });
  const answers = new Map<number, any>();
  createInterface({ input: child.stdout }).on("line", (line) => { const message = JSON.parse(line); answers.set(message.id, message); });
  const call = (id: number) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call",
    params: { name: "churn_check", arguments: {} } })}\n`);
  call(1);
  assert.match((await until(() => answers.get(1), "first notice")).result.content[0].text, /first is still running/);
  call(2);
  writeFileSync(first, "");
  assert.match((await until(() => answers.get(2), "second notice")).result.content[0].text, /second is still running/);
  writeFileSync(second, "");
  await until(() => !locked(join(runDir, "check.lock")), "multiple checks complete");
  call(3);
  const verdict = await until(() => answers.get(3), "collected verdict");
  assert.equal(verdict.result.isError, false);
  assert.match(verdict.result.content[0].text, /first passed[\s\S]*second passed/);
  assert.equal(readFileSync(count, "utf8"), "first\nsecond\n");
  child.stdin.end();
});

for (const mode of ["cancel", "disconnect"] as const) {
  test(`a real check stopped by ${mode} releases its child and test-line turn`, options, async (t) => {
    const slug = `real-${mode}`;
    const { runDir } = await codexLaunch("terra", slug, { checks: ["typecheck"] });
    const record = json(runDir, "attempt.json");
    const started = join(root, `${slug}-started`);
    const release = join(root, `${slug}-release`);
    writeFileSync(join(runDir, "attempt.json"), JSON.stringify({ ...record, testLine: true, layered: false,
      commandCheckInMinutes: 0.005, checks: [{ name: "slow", timeoutMinutes: 1,
        run: `echo $$ > '${started}'; while test ! -e '${release}'; do sleep 0.05; done` }] }));
    writeFileSync(join(runDir, "codex-check-env.json"), JSON.stringify(process.env));
    const module = fileURLToPath(new URL("../../src/codex-worker-actions.ts", import.meta.url));
    const launch = () => spawn(process.execPath, [module, join(CHURN_STATE_DIR!, "bin", "churn"), runDir],
      { stdio: ["pipe", "pipe", "inherit"] });
    const child = launch();
    t.after(() => { writeFileSync(release, ""); child.kill("SIGKILL"); });
    const answers = new Map<number, any>();
    createInterface({ input: child.stdout }).on("line", (line) => { const message = JSON.parse(line); answers.set(message.id, message); });
    const call = (server: typeof child, id: number) => server.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id,
      method: "tools/call", params: { name: "churn_check", arguments: {} } })}\n`);
    call(child, 1);
    await until(() => answers.get(1), "notice before stop");
    const pid = Number(readFileSync(started, "utf8"));
    if (mode === "cancel") child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/cancelled",
      params: { requestId: 1 } })}\n`);
    else child.stdin.end();
    await until(() => { try { process.kill(pid, 0); return false; } catch { return true; } }, "check child ends");
    // A new turn sweeps the stopped invocation's stale ticket.
    writeFileSync(release, "");
    const next = launch();
    t.after(() => next.kill("SIGKILL"));
    const nextAnswers = new Map<number, any>();
    createInterface({ input: next.stdout }).on("line", (line) => { const message = JSON.parse(line); nextAnswers.set(message.id, message); });
    call(next, 2);
    const verdict = await until(() => nextAnswers.get(2), "next check verdict");
    assert.equal(verdict.result.isError, false, verdict.result.content[0].text);
    const db = new DatabaseSync(join(PROJECT_STATE_DIR, "churn.sqlite"), { timeout: 5_000 });
    try { assert.equal(db.prepare("SELECT count(*) AS n FROM test_line WHERE order_id = ?").get(`t/${slug}`)!.n, 0); }
    finally { db.close(); next.stdin.end(); child.stdin.end(); }
  });
}

test("cancellation and disconnect after a notice end the child", options, async (t) => {
  const { child, answers, send, begin, inWorktree } = server(t, "notice-ended", true);
  const cancelled = begin("cancelled");
  await until(() => answers.get(cancelled), "notice before cancellation");
  const waiting = begin("cancelled");
  send("notifications/cancelled", { requestId: cancelled });
  const cancelledResult = await until(() => answers.get(waiting), "waiting caller cancelled");
  assert.equal(cancelledResult.result.isError, true);
  assert.match(cancelledResult.result.content[0].text, /cancelled/i);
  await until(() => existsSync(inWorktree("cancelled.ended")), "cancelled child");
  const closed = begin("closed");
  await until(() => answers.get(closed), "notice before disconnect");
  const ended = once(child, "close");
  child.stdin.end();
  await ended;
  await until(() => existsSync(inWorktree("closed.ended")), "disconnected child");
});

test("matching calls before a notice each run independently", options, async (t) => {
  const { answers, begin, inWorktree, send } = server(t, "independent");
  const first = begin("slow-same");
  const second = begin("slow-same");
  await until(() => existsSync(inWorktree("slow-same.runs")) &&
    readFileSync(inWorktree("slow-same.runs"), "utf8") === "ran\nran\n", "both checks start");
  assert.equal(answers.has(first), false);
  assert.equal(answers.has(second), false);
  send("notifications/cancelled", { requestId: first });
  send("notifications/cancelled", { requestId: second });
});

test("a cancelled call and a closed server end the command", options, async (t) => {
  const { child, answers, send, begin, inWorktree } = server(t, "ended");
  const cancelled = begin("slow-cancelled");
  await until(() => existsSync(inWorktree("slow-cancelled.begun")), "the first command");
  send("notifications/cancelled", { requestId: cancelled });
  await until(() => existsSync(inWorktree("slow-cancelled.ended")), "the cancelled command to end");

  begin("slow-closed");
  await until(() => existsSync(inWorktree("slow-closed.begun")), "the second command");
  const closed = once(child, "close");
  child.stdin.end();
  await closed;
  await until(() => existsSync(inWorktree("slow-closed.ended")), "the second command to end");
  assert.equal(answers.has(cancelled), false);
});

test("a failed setup command starts neither the next one nor Codex", options, async (t) => {
  const run = await setUp(t, "failed", ["exit 3", "touch second"]);
  // Not this wrapper's, so it stays.
  writeFileSync(join(run.runDir, "codex-check-env.json"), "{}");
  await run.wrapper.closed;
  assert.equal(existsSync(join(run.runDir, "codex-check-env.json")), true);

  const row = rowOf("failed");
  assert.equal(row.result, "not_started", run.wrapper.stderr());
  const log = join(run.runDir, "setup/1.log");
  assert.equal(row.summary, `the agent could not be started: setup command 1 of 2 failed; its log is ${log}`);
  assert.equal(existsSync(run.inWorktree("second")), false);
  assert.equal(existsSync(fake("files.json")), false);
});

test("a setup that outlasts the attempt's minutes is ended", options, async (t) => {
  const run = await setUp(t, "slow", ["echo $$ > group; sleep 120", "touch second"], 0.05);
  await run.wrapper.closed;

  const row = rowOf("slow");
  assert.equal(row.result, "not_started", run.wrapper.stderr());
  assert.match(row.summary, /within 0\.05 minutes/);
  const group = Number(readFileSync(run.inWorktree("group"), "utf8"));
  // Recorded, so that an owner's stop finds it.
  assert.equal(row.group_pid, group);
  assert.throws(() => process.kill(-group, 0), { code: "ESRCH" });
  assert.equal(existsSync(run.inWorktree("second")), false);
  assert.equal(existsSync(fake("files.json")), false);
});

for (const [signal, slug, reason] of [
  ["SIGTERM", "closed", /the terminal was closed/],
  ["SIGINT", "interrupted", /setup command 1 of 1 failed/],
] as const) {
  test(`${signal} during setup ends the command and not the wrapper`, options, async (t) => {
    const run = await setUp(t, slug, ["touch begun; sleep 120"]);
    await until(() => existsSync(run.inWorktree("begun")), "the setup command");
    run.wrapper.child.kill(signal);
    await run.wrapper.closed;

    const row = rowOf(slug);
    assert.equal(row.result, "not_started", run.wrapper.stderr());
    assert.match(row.summary, reason);
    assert.equal(existsSync(fake("files.json")), false);
  });
}
