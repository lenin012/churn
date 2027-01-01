// What the runtime does outside a Codex worker's sandbox (ADR 0120), with a fake `codex` for a model.
import {
  CHURN_CONFIG_DIR, CHURN_STATE_DIR, git, HOME, json, makeRepo, PROJECT_STATE_DIR, repo, root, TEST_LIMIT_MS, until,
  worker,
} from "../env.ts";
import {
  announcement, codexHome, codexLaunch, codexWrapper, fake, installFakeCodex, openCodexAllowance,
} from "../fake-codex.ts";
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
import type { HcDriver } from "@churn/contracts";
import { fakeModel } from "../fake.ts";
import { foremanFactory } from "../foreman-factory.ts";
import { locked } from "../../src/db/locks.ts";
import { runIsolatedRole } from "../../src/isolated-role-run.ts";
import { loadFactory } from "../../src/start.ts";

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
openCodexAllowance();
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
  await announcement(wrapper);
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

/**
 * The server alone, over a stand-in `churn`, with a role that may name only `unit`. With `isolated`, the rules are those
 * of a trial with checks, which has no attempt record.
 */
function server(t: TestContext, name: string, ipc = false, isolated = false) {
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
process.send({ type: 'check-current', name: 'unit' });
process.send({ type: 'check-executing' });
process.send({ type: 'check-output', name: 'unit', data: Buffer.from('live ' + file + '\\n').toString('base64') });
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
  if (!isolated) writeFileSync(join(runDir, "attempt.json"), JSON.stringify({ worktree }));
  writeFileSync(join(runDir, "codex-rules.json"), JSON.stringify({
    actions: { check: ["unit"], rm: false },
    ...(isolated && { access: "write", worktree, isolatedRun: { id: "trial", worktree, checks: true } }),
  }));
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
  // The stand-in reports no checked tree.
  const unknown = "\n\nChecked tree: unknown or mixed. Freshness unknown.";
  const ran = (args: string) => [false, `ran ${args} 1 ${runDir} {}${unknown}`];
  assert.deepEqual(await call("churn_check", {}), ran("check"));
  assert.deepEqual(await call("churn_check", { check: "unit" }), ran("check unit"));
  assert.deepEqual(await call("churn_check", { check: "unit", files: ["a.ts", "b.ts"] }), ran("check unit a.ts b.ts"));
  assert.deepEqual(await call("churn_check", { check: "unit", files: ["broken.ts"] }), [true, `failed${unknown}`]);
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

test("a trial's check runs the command without an attempt record", options, async (t) => {
  const { runDir, ask } = server(t, "trial-forms", false, true);
  const { isError, content } = await ask("tools/call",
    { name: "churn_check", arguments: { check: "unit", files: ["a.ts"] } });
  assert.equal(isError, false, content[0].text);
  assert.ok(content[0].text.startsWith(`ran check unit a.ts 1 ${runDir} {}`), content[0].text);
});

test("an isolated Codex worker checks its own checkout through the tools and records nothing", options, async (t) => {
  openCodexAllowance();
  const factory = await loadFactory(repo);
  const spec = (run: string) => ({ run, timeoutMinutes: 1, required: true });
  const recorded = () => {
    const db = new DatabaseSync(join(PROJECT_STATE_DIR, "churn.sqlite"), { timeout: 5_000 });
    try {
      return ["proofs", "check_passes", "test_line"].map((table) =>
        db.prepare(`SELECT count(*) AS n FROM ${table}`).get()!.n);
    } finally {
      db.close();
    }
  };
  let before: unknown[] | undefined;
  let played = false;
  await runIsolatedRole({
    factory, repo, commit: git(repo, "rev-parse", "HEAD"), role: factory.definition.roles.terra!, brief: "b",
    checks: { typecheck: spec("true"), fixed: spec("true") },
    boundaries: {
      hc: () => ({ close: async () => {} }) as unknown as HcDriver,
      run: async (record, runDir, _hc, _note, _grouped, _setupFinished, _claim, admit) => {
        assert.equal(await admit!(), true);
        before = recorded();
        writeFileSync(join(runDir, "codex-check-env.json"), JSON.stringify(process.env));
        const setting = (key: string) => {
          const prefix = `mcp_servers.churn.${key}=`;
          return JSON.parse(record.argv.find((arg) => arg.startsWith(prefix))!.slice(prefix.length));
        };
        // As Codex starts it, with only `HOME` and `PATH`.
        const child = spawn(setting("command"), setting("args"),
          { env: { HOME: process.env.HOME, PATH: process.env.PATH }, stdio: ["pipe", "pipe", "inherit"] });
        t.after(() => void child.kill("SIGKILL"));
        const answers = new Map<number, any>();
        createInterface({ input: child.stdout }).on("line", (line) => {
          const message = JSON.parse(line);
          answers.set(message.id, message);
        });
        let next = 0;
        const call = async (name: string, input: object) => {
          const id = next++;
          child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call",
            params: { name, arguments: input } })}\n`);
          return (await until(() => answers.get(id), name)).result;
        };
        const checked = await call("churn_check", {});
        assert.equal(checked.isError, false, checked.content[0].text);
        assert.match(checked.content[0].text, /typecheck passed[\s\S]*Verdict is current\./);
        const refused = await call("churn_check", { check: "fixed" });
        assert.equal(refused.isError, true);
        assert.match(refused.content[0].text, /may not name the check fixed/);
        const removed = await call("churn_rm", { path: "doomed.txt" });
        assert.equal(removed.isError, false, removed.content[0].text);
        assert.equal(existsSync(join(record.worktree, "doomed.txt")), false);
        const closed = once(child, "close");
        child.stdin.end();
        await closed;
        played = true;
        return { exitCode: 0, signal: null, timedOut: false, worked: true, preTurn: false, closed: false };
      },
      observe: async () => ({}) as never,
    },
    consume: async () => {},
  });
  assert.equal(played, true);
  assert.deepEqual(recorded(), before);
});

/** Asserts that an answer is the progress of an executing check, and returns its elapsed seconds. */
function progress(message: any, check: string, args: object): number {
  assert.equal(message.result.isError, false);
  const { text } = message.result.content[0];
  const found = text.match(new RegExp(`^Check ${check}: executing, (\\d+) seconds elapsed\\.`));
  assert.ok(found, text);
  assert.ok(text.endsWith("This progress is neither a verdict nor a proof. " +
    `Repeat churn_check with the same arguments ${JSON.stringify(args)} to collect the verdict.`), text);
  assert.doesNotMatch(text, /Checked tree/);
  return Number(found[1]);
}

test("running checks return their original result on a matching call", options, async (t) => {
  const passing = server(t, "notices", true);
  const failing = server(t, "notices-failure", true);
  // Both begin before either wait, so that one response window covers both.
  const first = passing.begin("held");
  const failed = failing.begin("failure");
  const notice = await until(() => passing.answers.get(first), "running notice");
  progress(notice, "unit", { check: "unit", files: ["held"] });
  assert.match(notice.result.content[0].text, /\nRecent output:\nlive held\n/);
  const follow = passing.begin("held");
  writeFileSync(passing.inWorktree("held.release"), "");
  const verdict = await until(() => passing.answers.get(follow), "verdict");
  assert.equal(verdict.result.isError, false);
  assert.match(verdict.result.content[0].text, /passed output/);
  assert.equal(readFileSync(passing.inWorktree("runs"), "utf8"), "held\n");

  const failureNotice = await until(() => failing.answers.get(failed), "failure notice");
  progress(failureNotice, "unit", { check: "unit", files: ["failure"] });
  assert.match(failureNotice.result.content[0].text, /\nRecent output:\nlive failure\n/);
  writeFileSync(failing.inWorktree("failure.release"), "");
  const retrieval = failing.begin("failure");
  const failure = await until(() => failing.answers.get(retrieval), "failure verdict");
  assert.equal(failure.result.isError, true);
  assert.match(failure.result.content[0].text, /failed output/);
  assert.equal(readFileSync(failing.inWorktree("runs"), "utf8"), "failure\n");

  const short = passing.begin("short");
  const shortResult = await until(() => passing.answers.get(short), "short verdict");
  assert.equal(shortResult.result.content[0].text, "still running\n\nChecked tree: unknown or mixed. Freshness unknown.");
});

test("a running notice keeps the real check lock and test-line turn until its verdict", options, async (t) => {
  const { runDir } = await codexLaunch("terra", "real-notice", { checks: ["typecheck"] });
  const record = json(runDir, "attempt.json");
  const release = join(root, "real-notice-release");
  const started = join(root, "real-notice-started");
  const count = join(root, "real-notice-runs");
  writeFileSync(join(runDir, "attempt.json"), JSON.stringify({ ...record, testLine: true, layered: false,
    commandCheckInMinutes: 0.005, checks: [{ name: "slow", timeoutMinutes: 10,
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
  progress(notice, "slow", {});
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
    const tree = git(record.worktree, "rev-parse", "HEAD^{tree}");
    assert.ok(verdict.result.content[0].text.includes(`Checked tree: ${tree}. Verdict is current.`), verdict.result.content[0].text);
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
  const command = (name: string, release: string) => ({ name, timeoutMinutes: 10,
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
  progress(await until(() => answers.get(1), "first notice"), "first", {});
  call(2);
  writeFileSync(first, "");
  const elapsed = progress(await until(() => answers.get(2), "second notice"), "second", {});
  assert.ok(elapsed >= 110, `the clock restarted: ${elapsed}`);
  writeFileSync(second, "");
  await until(() => !locked(join(runDir, "check.lock")), "multiple checks complete");
  call(3);
  const verdict = await until(() => answers.get(3), "collected verdict");
  assert.equal(verdict.result.isError, false);
  assert.match(verdict.result.content[0].text, /first passed[\s\S]*second passed/);
  const tree = git(record.worktree, "rev-parse", "HEAD^{tree}");
  assert.ok(verdict.result.content[0].text.includes(`Checked tree: ${tree}. Verdict is current.`), verdict.result.content[0].text);
  assert.equal(readFileSync(count, "utf8"), "first\nsecond\n");
  child.stdin.end();
});

for (const mode of ["cancel", "disconnect"] as const) {
  test(`a real check stopped by ${mode} releases its child and test-line turn`, options, async (t) => {
    const slug = `real-${mode}`;
    const { runDir } = await codexLaunch("terra", slug, { checks: ["typecheck"] });
    const record = json(runDir, "attempt.json");
    const file = (name: string) => join(root, `${slug}-${name}`);
    const [count, checkPid, shellPid, descendantPid, release] =
      ["runs", "check", "started", "descendant", "release"].map(file) as [string, string, string, string, string];
    // `$PPID` is the `churn check` that the server started, and `sleep 600` a descendant that only a stop ends.
    const run = `echo ran >> '${count}'; sleep 600 & echo $! > '${descendantPid}'; echo $PPID > '${checkPid}'; ` +
      `echo $$ > '${shellPid}'; while test ! -e '${release}'; do sleep 0.05; done; kill $!`;
    writeFileSync(join(runDir, "attempt.json"), JSON.stringify({ ...record, testLine: true, layered: false,
      commandCheckInMinutes: 0.005, checks: [{ name: "slow", timeoutMinutes: 10, run }] }));
    writeFileSync(join(runDir, "codex-check-env.json"), JSON.stringify(process.env));
    const module = fileURLToPath(new URL("../../src/codex-worker-actions.ts", import.meta.url));
    const launch = () => {
      const child = spawn(process.execPath, [module, join(CHURN_STATE_DIR!, "bin", "churn"), runDir],
        { stdio: ["pipe", "pipe", "inherit"] });
      t.after(() => { writeFileSync(release, ""); child.kill("SIGKILL"); });
      const answers = new Map<number, any>();
      createInterface({ input: child.stdout }).on("line", (line) => { const message = JSON.parse(line); answers.set(message.id, message); });
      const send = (method: string, params: object, id?: number) =>
        child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      const call = (id: number) => send("tools/call", { name: "churn_check", arguments: {} }, id);
      const ping = async (id: number) => {
        send("ping", {}, id);
        await until(() => answers.get(id), "ping");
      };
      return { child, answers, send, call, ping };
    };
    const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
    const first = launch();
    first.call(1);
    progress(await until(() => first.answers.get(1), "notice before stop"), "slow", {});
    const pids = [checkPid, shellPid, descendantPid].map((path) => Number(readFileSync(path, "utf8")));
    first.call(2);
    await first.ping(3);
    assert.equal(first.answers.has(2), false);
    assert.deepEqual(pids.map(alive), [true, true, true]);
    if (mode === "cancel") {
      // Progress has answered call 1, so that cancelling it stops nothing.
      first.send("notifications/cancelled", { requestId: 1 });
      await first.ping(4);
      await sleep(500);
      assert.deepEqual(pids.map(alive), [true, true, true]);
      assert.equal(first.answers.has(2), false);
      first.send("notifications/cancelled", { requestId: 2 });
    } else {
      const closed = once(first.child, "close");
      first.child.stdin.end();
      await closed;
      const reply = first.answers.get(2);
      if (reply) assert.equal(reply.result.isError, true, reply.result.content[0].text);
    }
    await until(() => !pids.some(alive), "the check, its command and its descendant end");
    await until(() => !locked(join(runDir, "check.lock")), "the check's lock is free");
    const db = new DatabaseSync(join(PROJECT_STATE_DIR, "churn.sqlite"), { timeout: 5_000 });
    try {
      const rows = (table: string, more = "") =>
        db.prepare(`SELECT count(*) AS n FROM ${table} WHERE order_id = ?${more}`).get(`t/${slug}`)!.n;
      assert.equal(rows("check_passes"), 0);
      assert.equal(rows("proofs"), 0);
      if (mode === "cancel") assert.equal(first.answers.has(2), false);

      // A new turn sweeps the stopped invocation's stale ticket.
      rmSync(shellPid);
      const next = launch();
      next.call(1);
      await until(() => existsSync(shellPid), "the next check starts");
      assert.equal(locked(join(runDir, "check.lock")), true);
      assert.equal(rows("test_line"), 1);
      assert.equal(rows("test_line", " AND granted = 1"), 1);
      assert.equal(rows("check_passes"), 0);
      writeFileSync(release, "");
      const verdict = await until(() => next.answers.get(1), "next check verdict");
      assert.equal(verdict.result.isError, false, verdict.result.content[0].text);
      assert.match(verdict.result.content[0].text, /slow passed/);
      assert.equal(rows("check_passes"), 1);
      assert.equal(rows("test_line"), 0);
      assert.equal(locked(join(runDir, "check.lock")), false);
      assert.equal(readFileSync(count, "utf8"), "ran\nran\n");
      next.child.stdin.end();
    } finally {
      db.close();
      first.child.stdin.end();
    }
  });
}

test("cancellation and disconnect after a notice end the child", options, async (t) => {
  const stopped = server(t, "notice-cancelled", true);
  const gone = server(t, "notice-closed", true);
  const cancelled = stopped.begin("cancelled");
  const closed = gone.begin("closed");
  await until(() => stopped.answers.get(cancelled), "notice before cancellation");
  await until(() => gone.answers.get(closed), "notice before disconnect");

  const first = stopped.begin("cancelled");
  const other = stopped.begin("cancelled");
  // Progress has answered this call, so that cancelling it stops nothing.
  stopped.send("notifications/cancelled", { requestId: cancelled });
  await stopped.ask("ping");
  await sleep(500);
  assert.equal(stopped.answers.has(first), false);
  assert.equal(stopped.answers.has(other), false);
  assert.equal(existsSync(stopped.inWorktree("cancelled.ended")), false);
  stopped.send("notifications/cancelled", { requestId: first });
  const cancelledResult = await until(() => stopped.answers.get(other), "waiting caller cancelled");
  assert.equal(cancelledResult.result.isError, true);
  assert.equal(cancelledResult.result.content[0].text, "Check cancelled.");
  await until(() => existsSync(stopped.inWorktree("cancelled.ended")), "cancelled child");

  const ended = once(gone.child, "close");
  gone.child.stdin.end();
  await ended;
  await until(() => existsSync(gone.inWorktree("closed.ended")), "disconnected child");
});

test("matching calls before a notice share one run and both collect its verdict", options, async (t) => {
  const { answers, ask, begin, inWorktree } = server(t, "matching", true);
  const calls = [begin("same"), begin("same")];
  // The server reads in order, so that it has taken both calls once it answers.
  await ask("ping");
  await until(() => existsSync(inWorktree("runs")), "the shared check");
  assert.deepEqual(calls.map((id) => answers.has(id)), [false, false]);
  writeFileSync(inWorktree("same.release"), "");
  for (const id of calls) {
    const verdict = await until(() => answers.get(id), "the shared verdict");
    assert.equal(verdict.result.isError, false);
    assert.match(verdict.result.content[0].text, /passed output/);
  }
  assert.equal(readFileSync(inWorktree("runs"), "utf8"), "same\n");
});

test("a cancelled call and a closed server end the command", options, async (t) => {
  const { child, answers, send, begin, inWorktree } = server(t, "ended");
  const cancelled = begin("slow-cancelled");
  await until(() => existsSync(inWorktree("slow-cancelled.begun")), "the first command");
  send("notifications/cancelled", { requestId: cancelled });
  await until(() => existsSync(inWorktree("slow-cancelled.ended")), "the cancelled command to end");

  // Its own server: this one refuses a call as active until the cancelled child has closed.
  const other = server(t, "ended-closed");
  other.begin("slow-closed");
  await until(() => existsSync(other.inWorktree("slow-closed.begun")), "the second command");
  const closed = once(other.child, "close");
  other.child.stdin.end();
  await closed;
  await until(() => existsSync(other.inWorktree("slow-closed.ended")), "the second command to end");
  const drained = once(child, "close");
  child.stdin.end();
  await drained;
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
