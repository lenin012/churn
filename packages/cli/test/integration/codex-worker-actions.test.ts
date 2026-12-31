// What the runtime does outside a Codex worker's sandbox (ADR 0120), with a fake `codex` for a model.
import {
  CHURN_CONFIG_DIR, CHURN_STATE_DIR, git, HOME, json, makeRepo, PROJECT_STATE_DIR, repo, root, TEST_LIMIT_MS, until,
  worker,
} from "../env.ts";
import { codexHome, codexLaunch, codexWrapper, fake, installFakeCodex } from "../fake-codex.ts";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { judge } from "@churn/agents";
import { fakeModel } from "../fake.ts";
import { foremanFactory } from "../foreman-factory.ts";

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
  t.after(() => rmSync(fake("calls.json"), { force: true }));
  const { runDir } = await codexLaunch("terra", "tools", { checks: ["typecheck"] });
  const record = json(runDir, "attempt.json");
  const wrapper = codexWrapper(t, runDir);
  await finish(wrapper);
  assert.equal(rowOf("tools").result, "reported", wrapper.stderr());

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
  assert.equal(readFileSync(runs, "utf8"), "ran\n", "the wrapper's proof ran the check again");
  assert.equal(existsSync(join(record.worktree, "doomed.txt")), false);
  assert.equal(git(record.worktree, "ls-files", "doomed.txt", "src"), "src/kept.txt");
  assert.equal(readFileSync(outside, "utf8"), "kept\n");

  const env = readFileSync(given, "utf8");
  assert.match(env, /^DECLARED=declared-value$/m);
  assert.doesNotMatch(env, /ACCOUNT_KEY|kept-from-setup/);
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
function server(t: TestContext, name: string) {
  const runDir = join(root, name);
  const worktree = join(runDir, "wt");
  mkdirSync(worktree, { recursive: true });
  const churn = join(runDir, "churn");
  writeFileSync(
    churn,
    `#!/bin/sh
case "$3" in
  broken.ts) echo failed >&2; exit 1 ;;
  slow-*) trap 'touch "$3.ended"; exit 0' TERM; touch "$3.begun"; while :; do sleep 0.1; done ;;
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
