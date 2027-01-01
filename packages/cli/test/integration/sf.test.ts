import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { directorySource, loadDefinition } from "@churn/definition";
import {
  agentRunning, configure, finished, git, hc, json, makeRepo, processes, PROJECT_STATE_DIR, repo, root, CHURN_STATE_DIR, churn, start, started,
  terminals, until, worker,
} from "../env.ts";
import { writeShim } from "../../src/start.ts";
import { drained } from "../wait-state.ts";

const factory = `schemaVersion: "0.2.0"
name: test
description: A factory for tests.
codeForges: [github]
repositories:
  - owner: example
    name: test
workerDefaults:
  harness:
    type: stub
    model: none
x-churn:
  id: t
  account: personal
  merge:
    target: main
blueprint:
  worker: foreman
  start:
    to: work
  stages:
    work:
      worker: implementer
      prompt: Do the work.
      to: end
`;

const files: Record<string, string> = {
  ".factory/factory.yaml": factory,
  ".factory/workers/foreman/worker.md": worker("foreman"),
  ".factory/workers/implementer/worker.md": worker("implement"),
  ".factory/workers/quick/worker.md": worker("custom", "x-churn:\n  limits: { minutes: 0.03 }\n"),
  ".factory/workers/small/worker.md": worker("custom", "x-churn:\n  limits: { diffLines: 3 }\n"),
  ".factory/workers/claude/worker.md": worker("custom", "harness:\n  type: claude-code\n  model: sonnet\n"),
  "README.md": "one\ntwo\n",
  ".gitignore": "ignored\n",
};
makeRepo(files);

// `started` writes the churn shim before it returns, so the override lasts only for this start.
function startedWithShortGrace(...args: Parameters<typeof started>) {
  process.env.CHURN_STOPPED_GRACE_MS = "1000";
  try {
    return started(...args);
  } finally {
    delete process.env.CHURN_STOPPED_GRACE_MS;
  }
}

/**
 * Runs `run`, one start or wrapper, with the real last-status wait. Empty, not removed: the export in the shim then also
 * replaces what a terminal inherits from the server of the session.
 */
function withRealLastStatus<T>(run: () => T): T {
  const short = process.env.CHURN_LAST_STATUS_MS!;
  process.env.CHURN_LAST_STATUS_MS = "";
  try {
    return run();
  } finally {
    process.env.CHURN_LAST_STATUS_MS = short;
  }
}

test("the shim exports the last-status wait only when it is set", () => {
  const path = join(root, "shim", "churn");
  const exported = () => readFileSync(path, "utf8").match(/^export CHURN_LAST_STATUS_MS=.*$/m)?.[0];
  const short = process.env.CHURN_LAST_STATUS_MS!;
  writeShim(path);
  assert.equal(exported(), "export CHURN_LAST_STATUS_MS='50'");
  delete process.env.CHURN_LAST_STATUS_MS;
  try {
    writeShim(path);
    assert.equal(exported(), undefined);
  } finally {
    process.env.CHURN_LAST_STATUS_MS = short;
  }
});

test("start makes the worktree, the run directory, and one labelled terminal", async () => {
  const { terminal, runDir } = started("implementer", "first", "sleep 60");
  assert.equal(runDir, join(PROJECT_STATE_DIR, "orders/first/attempts/implementer-1"));
  const { labels, cwd, name } = (await hc.get(terminal))!;
  const record = json(runDir, "attempt.json");
  assert.equal(name, "first-implementer");
  assert.equal(cwd, record.worktree);
  assert.equal(git(record.worktree, "branch", "--show-current"), "churn/first");
  assert.ok(!Number.isNaN(Date.parse(labels["churn.started"]!)));
  assert.deepEqual(
    { ...labels, "churn.started": "" },
    {
      "churn.state": PROJECT_STATE_DIR,
      "churn.factory": "t",
      "churn.repo": repo,
      "churn.order": "first",
      "churn.role": "implementer",
      "churn.attempt": "first/implementer/1",
      "churn.branch": "churn/first",
      "churn.title": "Work on first",
      "churn.started": "",
      "churn.minutes": "60",
      "churn.result": "running",
    },
  );
  const loaded = await loadDefinition(directorySource(repo));
  assert.ok(loaded.ok);
  assert.equal(record.definition, loaded.hash);
  assert.deepEqual(record.limits, { minutes: 60 });
  assert.equal(record.base, git(repo, "rev-parse", "main"));
  assert.match(readFileSync(join(runDir, "brief.md"), "utf8"), /`OUTCOME: done`/);

  await until(agentRunning(runDir), "the agent");
  const db = new DatabaseSync(join(PROJECT_STATE_DIR, "churn.sqlite"), { readOnly: true, timeout: 5_000 });
  const launched = db.prepare("SELECT harness, result FROM attempts WHERE attempt_id = 'first/implementer/1'").get();
  db.close();
  assert.deepEqual({ ...launched }, { harness: "stub", result: "running" });
  const again = start("implementer", "first", "sleep 60");
  assert.equal(again.status, 0, again.stderr);
  assert.deepEqual(JSON.parse(again.stdout), { terminal, runDir });
  assert.equal((await terminals()).length, 1);
  assert.deepEqual(readdirSync(dirname(runDir)), ["implementer-1"]);

  // Killing the terminal ends the agent too, although it has its own process group.
  await hc.kill(terminal);
  await drained(runDir);
});

test("another project's live terminal of the same name gives the attempt a suffixed name", async () => {
  const blocker = await hc.run({
    name: "twin-implementer",
    cwd: root,
    labels: { "churn.state": join(root, "other") },
    command: { argv: ["sleep", "600"] },
    env: {},
  });
  const { terminal } = started("implementer", "twin", "sleep 60");
  assert.match((await hc.get(terminal))!.name!, /^twin-[0-9a-f]{6}-implementer$/);
  await hc.kill(terminal);
  await hc.kill(blocker.address);
});

for (const outcome of ["done", "failed", "needs_input"]) {
  test(`an agent that stops working after saying OUTCOME: ${outcome} is ended as reported`, async () => {
    const script = `status working\nsay All good.\\nOUTCOME: ${outcome}\nstatus done\nsleep 60`;
    const { terminal, runDir } = startedWithShortGrace("implementer", `stop-${outcome.replace("_", "-")}`, script);
    const done = await finished(terminal);
    assert.equal(done.exit_code, 0, await hc.read(terminal, 50));
    assert.equal(done.labels["churn.result"], "reported");
    const result = json(runDir, "attempt-result.json");
    assert.deepEqual(
      [result.result, result.outcome, result.summary, result.denied, result.signal, result.changedLines],
      ["reported", outcome, "All good.", [], "SIGTERM", 0],
    );
    assert.deepEqual(processes(runDir), []);
    assert.equal("endReason" in result, false);
    assert.equal(stored(`stop-${outcome.replace("_", "-")}`).end_reason, null);
  });
}

test("an agent that stops with no OUTCOME line is ended at once as no_report", async () => {
  const { terminal, runDir } = startedWithShortGrace("implementer", "unsaid", "status working\nsay I stopped.\nstatus idle\nsleep 60");
  assert.match(readFileSync(join(CHURN_STATE_DIR!, "bin/churn"), "utf8"), /^export CHURN_STOPPED_GRACE_MS='1000'$/m);
  assert.equal((await finished(terminal)).labels["churn.result"], "no_report");
  const result = json(runDir, "attempt-result.json");
  assert.deepEqual([result.result, result.outcome, result.summary], ["no_report", undefined, "I stopped."]);
});

test("a permission prompt, or work taken up again, does not end the attempt", async () => {
  const script = [
    "status working",
    "status blocked",
    "sleep 6",
    "status done",
    "sleep 1",
    "status working",
    "sleep 6",
    "say Finished.\\nOUTCOME: done",
    "status done",
    "sleep 60",
  ].join("\n");
  const { terminal, runDir } = started("implementer", "resumed", script);
  assert.equal((await finished(terminal)).labels["churn.result"], "reported");
  assert.equal(json(runDir, "attempt-result.json").summary, "Finished.");
});

test("a refused tool call is listed, and the next attempt gets the next number", async () => {
  const first = started("implementer", "refused", "deny git push\nsay Could not push.\\nOUTCOME: failed");
  assert.equal((await finished(first.terminal)).labels["churn.result"], "reported");
  assert.deepEqual(json(first.runDir, "attempt-result.json").denied, [{ tool: "Bash", input: "git push" }]);

  const next = started("implementer", "refused", "say Again.\\nOUTCOME: done");
  assert.equal(next.runDir, join(dirname(first.runDir), "implementer-2"));
  assert.equal((await finished(next.terminal)).labels["churn.result"], "reported");
});

/** The attempt, its task and its order, as the database has them. */
function stored(order: string) {
  const db = new DatabaseSync(join(PROJECT_STATE_DIR, "churn.sqlite"), { readOnly: true, timeout: 5_000 });
  try {
    return db
      .prepare(
        `SELECT result, summary, end_reason, tasks.state AS task, orders.state AS "order", reason FROM attempts
         JOIN tasks USING (task_id, order_id) JOIN orders USING (order_id) WHERE order_id = ?`,
      )
      .get(`t/${order}`)!;
  } finally {
    db.close();
  }
}

/** The attempt did not start: its task waits, and its order is blocked with the reason of its summary. */
function assertNotStarted(order: string, reason: RegExp) {
  const { result, summary, task, order: state, reason: blocked } = stored(order);
  assert.deepEqual([result, task, state], ["not_started", "waiting", "blocked"]);
  assert.match(summary as string, reason);
  assert.equal(blocked, summary);
}

test("an agent that works and exits without a report ends as no_report", async () => {
  const { terminal, runDir } = withRealLastStatus(() => started("implementer", "silent", "status working\nexit 3"));
  const done = await finished(terminal);
  assert.equal(done.exit_code, 1);
  assert.equal(done.labels["churn.result"], "no_report");
  assert.equal(json(runDir, "attempt-result.json").exitCode, 3);
});

test("an agent that exits before its first turn did not start", async () => {
  const { terminal } = withRealLastStatus(() => started("implementer", "early", "exit 3"));
  const done = await finished(terminal);
  assert.equal(done.exit_code, 1);
  assert.equal(done.labels["churn.result"], "not_started");
  assertNotStarted("early", /^the agent exited before it began a turn \(exit code 3\)$/);
});

/** An attempt whose wrapper is lost stays running, so another wrapper can be run on it, here with another agent. */
async function lostWrapper(order: string, argv: string[]): Promise<string> {
  const { terminal, runDir } = started("implementer", order, "sleep 60");
  await until(agentRunning(runDir), "the agent");
  for (const pid of processes(runDir)) process.kill(Number(pid), "SIGKILL");
  await finished(terminal);
  writeFileSync(join(runDir, "attempt.json"), JSON.stringify({ ...json(runDir, "attempt.json"), argv }));
  return runDir;
}

test("an agent that cannot be started did not start", async () => {
  const runDir = await lostWrapper("missing", ["no-such-program"]);
  const result = churn(["attempt", runDir]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /no-such-program/);
  assert.equal(json(runDir, "attempt-result.json").result, "not_started");
  assertNotStarted("missing", /^the agent could not be started: ENOENT$/);
});

test("without hc's telemetry, a silent agent is not taken to have done no work", async () => {
  const runDir = await lostWrapper("untold", [process.execPath, "-e", ""]);
  withRealLastStatus(() => churn(["attempt", runDir]));
  assert.equal(json(runDir, "attempt-result.json").result, "no_report");
});

/**
 * A `PATH` whose `hc` shows one terminal, at `address`, with this status and turn count. Once the file `later` exists, it
 * reports that the terminal is at work.
 */
function fakeHc(address: string, status: { state: string } | null, turn: number, later?: string): string {
  const bin = join(root, `${address}-bin`);
  mkdirSync(bin);
  const fake = `#!/usr/bin/env node
const terminal = ${JSON.stringify({ address, state: "live", status, turn, labels: {} })};
const later = ${JSON.stringify(later ?? null)};
const send = (message) => console.log(JSON.stringify({ jsonrpc: "2.0", ...message }));
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method } = JSON.parse(line);
  send({ id, result: method === "events.subscribe" ? { seq: 1, terminals: [terminal] } : terminal });
  if (method !== "events.subscribe" || !later) return;
  const poll = setInterval(() => {
    if (!require("node:fs").existsSync(later)) return;
    clearInterval(poll);
    terminal.status = { state: "working" };
    const params = { seq: 2, type: "status", terminal: terminal.address, data: { status: terminal.status } };
    send({ method: "event", params });
  }, 50);
  poll.unref();
});
`;
  writeFileSync(join(bin, "hc"), fake, { mode: 0o755 });
  return `${bin}${delimiter}${process.env.PATH}`;
}

/**
 * Runs a wrapper, on a terminal that hc shows no status of, as a resumed launch: the transcript holds an earlier
 * attempt's report. The agent is `body`, which may use `transcript`, `runDir`, `put` and `say`.
 */
async function quietWrapper(order: string, body: string, limits = {}) {
  const runDir = await lostWrapper(order, []);
  const record = json(runDir, "attempt.json");
  const said = { type: "assistant", message: { id: "old", content: [{ type: "text", text: "Old.\nOUTCOME: failed" }] } };
  const earlier = `${JSON.stringify(said)}\n`;
  writeFileSync(record.transcriptPath, earlier);
  const source = `const fs = require("node:fs");
const [, transcript, runDir] = process.argv;
const put = (entry) => fs.appendFileSync(transcript, JSON.stringify(entry) + "\\n");
const say = (id, text) => put({ type: "assistant", message: { id, content: [{ type: "text", text }] } });
${body}`;
  writeFileSync(join(runDir, "attempt.json"), JSON.stringify({
    ...record,
    transcriptOffset: Buffer.byteLength(earlier),
    limits: { ...record.limits, ...limits },
    argv: [process.execPath, "-e", source, record.transcriptPath, runDir],
  }));
  const wrapped = churn(["attempt", runDir], {
    PATH: fakeHc(order, null, 0, join(runDir, "status")),
    HC_TERMINAL_ID: order,
    CHURN_REPORT_QUIET_MS: "2000",
  });
  return { runDir, wrapped, result: json(runDir, "attempt-result.json") };
}

test("a reported, quiet agent without an hc status is ended after the quiet interval", async () => {
  const { runDir, wrapped, result } = await quietWrapper(
    "quiet",
    `process.on("SIGTERM", () => {
  if (!fs.existsSync(runDir + "/termed")) fs.writeFileSync(runDir + "/termed", String(Date.now()));
});
require("node:child_process").spawn(process.execPath, ["-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)", runDir], { stdio: "ignore" });
fs.writeFileSync(runDir + "/said", String(Date.now()));
say("new", "All good.\\nOUTCOME: done");
setInterval(() => {}, 1000);`,
    // The deadline passes between SIGTERM and SIGKILL.
    { minutes: 0.1 },
  );
  assert.equal(wrapped.status, 0, wrapped.stderr);
  assert.deepEqual(
    [result.result, result.outcome, result.signal, result.endReason],
    ["reported", "done", "SIGKILL", "transcript_quiet"],
  );
  const at = (name: string) => Number(readFileSync(join(runDir, name), "utf8"));
  assert.ok(at("termed") - at("said") >= 2_000);
  assert.equal(stored("quiet").end_reason, "transcript_quiet");
  await drained(runDir);
});

const unended = [
  {
    name: "work after a report",
    order: "goes-on",
    body: `say("new", "OUTCOME: done");
const call = { type: "tool_use", id: "a", name: "Bash", input: { command: "ls" } };
setTimeout(() => put({ type: "assistant", message: { id: "call", content: [call] } }), 500);
setTimeout(() => { say("last", "Really done.\\nOUTCOME: failed"); process.exit(0); }, 5_000);`,
    expected: ["reported", "failed"],
  },
  {
    name: "a status that hc shows later",
    order: "shown",
    body: `say("new", "OUTCOME: done");
setTimeout(() => fs.writeFileSync(runDir + "/status", ""), 500);
setTimeout(() => process.exit(0), 5_000);`,
    expected: ["reported", "done"],
  },
  { name: "only an earlier attempt's report", order: "old-only", body: "setTimeout(() => {}, 5_000);", expected: ["not_started", undefined] },
];

for (const { name, order, body, expected } of unended) {
  test(`with ${name}, a quiet agent is left to exit`, async () => {
    const { result } = await quietWrapper(order, body);
    assert.deepEqual([result.result, result.outcome, result.exitCode, result.signal], [...expected, 0, null]);
    assert.equal("endReason" in result, false);
    assert.equal(stored(order).end_reason, null);
  });
}

test("a turn count that no prompt explains shows work whose working status was missed", async () => {
  const runDir = await lostWrapper("missed", []);
  const record = json(runDir, "attempt.json");
  const said = { type: "assistant", message: { id: "m", content: [{ type: "text", text: "No.\nOUTCOME: failed" }] } };
  const line = JSON.stringify(`${JSON.stringify(said)}\n`);
  const agent = `require("node:fs").appendFileSync(${JSON.stringify(record.transcriptPath)}, ${line}); setTimeout(() => {}, 60_000)`;
  writeFileSync(join(runDir, "attempt.json"), JSON.stringify({ ...record, argv: [process.execPath, "-e", agent] }));
  // An hc that shows only the state after the turn.
  const path = fakeHc("missed", { state: "idle" }, 1);
  const result = withRealLastStatus(() => churn(["attempt", runDir], {
    PATH: path,
    HC_TERMINAL_ID: "missed",
    CHURN_STOPPED_GRACE_MS: "1000",
  }));
  assert.equal(result.status, 0, result.stderr);
  const { result: ended, outcome, signal } = json(runDir, "attempt-result.json");
  assert.deepEqual([ended, outcome, signal], ["reported", "failed", "SIGTERM"]);
});

test("a terminal closed before a turn, with no prompt, did not start", async () => {
  const { terminal, runDir } = started("implementer", "shut", "sleep 60");
  await until(agentRunning(runDir), "the agent");
  await hc.kill(terminal);
  await finished(terminal);
  assertNotStarted("shut", /^the terminal was closed before the agent began a turn$/);
});

test("an agent that works past its minutes is ended", async () => {
  const { terminal, runDir } = started("quick", "slow", "status working\nsleep 60");
  assert.equal((await finished(terminal)).labels["churn.result"], "over_minutes");
  assert.equal(json(runDir, "attempt-result.json").signal, "SIGTERM");
  assert.deepEqual(processes(runDir), []);
});

test("a prompt that outlasts the minutes is no turn, although hc counts one", async () => {
  const { terminal } = started("quick", "prompted", "status blocked:kind=auth\nsleep 60");
  assert.equal((await finished(terminal)).labels["churn.result"], "not_started");
  assertNotStarted("prompted", /^the agent did not begin a turn within 0\.03 minutes, while it waited at a startup prompt \(auth\)$/);
});

test("a terminal closed at a startup prompt did not start", async () => {
  const { terminal } = started("implementer", "closed", "status blocked:kind=auth\nsleep 60");
  await until(() => stored("closed").summary, "the prompt to be noted");
  await hc.kill(terminal);
  await finished(terminal);
  assertNotStarted("closed", /^the terminal was closed before the agent began a turn.*startup prompt \(auth\)$/);
});

test("a dismissed startup prompt is not given as the cause", async () => {
  const release = join(root, "dismissed.release");
  const leave = join(root, "dismissed.leave");
  const script = `status blocked:kind=auth\nwait ${release}\nstatus idle\nwait ${leave}\nexit 3`;
  const { terminal } = started("implementer", "dismissed", script);
  await until(() => stored("dismissed").summary, "the prompt to be noted");
  writeFileSync(release, "");
  await until(() => stored("dismissed").summary === null, "the note to be taken back");
  writeFileSync(leave, "");
  await finished(terminal);
  assertNotStarted("dismissed", /^the agent exited before it began a turn \(exit code 3\)$/);
});

test("committed, changed, and untracked lines count toward diffLines", async () => {
  // README.md: two lines replaced by one is 3; the untracked file is 1 more; ignored files are not counted.
  const over = started("small", "big", "write README.md changed\nwrite new.txt a\nwrite ignored a\nsay Big.\\nOUTCOME: done");
  assert.equal((await finished(over.terminal)).labels["churn.result"], "over_diff");
  assert.equal(json(over.runDir, "attempt-result.json").changedLines, 4);

  const within = started("small", "little", "write README.md changed\nsay Little.\\nCOMMIT: docs: update readme\\nOUTCOME: done");
  assert.equal((await finished(within.terminal)).labels["churn.result"], "reported");
  assert.equal(json(within.runDir, "attempt-result.json").changedLines, 3);
});

/** An ended attempt whose agent is then swapped for a script, to be run again in a terminal of its own. */
async function withAgent(order: string, source: string, limits = {}) {
  // What it says stays in the transcript, so the second run counts as one that worked.
  const { terminal, runDir } = started("implementer", order, "say Ran.\nexit 0");
  await finished(terminal);
  const script = join(root, `${order}.mjs`);
  writeFileSync(script, source);
  const record = json(runDir, "attempt.json");
  writeFileSync(
    join(runDir, "attempt.json"),
    JSON.stringify({ ...record, limits: { ...record.limits, ...limits }, argv: [process.execPath, script, runDir] }),
  );
  const wrapped = await hc.run({
    name: order,
    cwd: record.worktree,
    labels: {},
    command: { argv: [join(CHURN_STATE_DIR!, "bin/churn"), "attempt", runDir] },
    env: {},
  });
  const screen = (text: string) => until(async () => (await hc.read(wrapped.address, 20)).includes(text), text);
  return { address: wrapped.address, runDir, screen };
}

test("the agent has the terminal: its status, input, and size changes reach it", async () => {
  const { address, screen } = await withAgent(
    "tty",
    `process.stdin.setRawMode(true);
process.stdin.on("data", (key) => console.log("got " + key));
process.stdout.on("resize", () => console.log("size " + process.stdout.columns + "x" + process.stdout.rows));
process.stdout.write("\\x1b]7501;state=working\\x1b\\\\ready " + process.stdin.isTTY + "\\n");
`,
  );
  await screen("ready true");
  await until(async () => (await hc.get(address))!.status?.state === "working", "the agent's status");
  await hc.keys(address, ["g"]);
  await screen("got g");

  // A viewer of another size: `hc attach` in a terminal that stty has made 101x31.
  const viewer = await hc.run({
    name: "viewer",
    cwd: root,
    labels: {},
    command: { line: `stty cols 101 rows 31; exec hc attach ${address}` },
    env: {},
  });
  await screen("size 101x31");
  await hc.kill(viewer.address);
  await hc.kill(address);
});

test("an agent that ignores SIGTERM is killed, with what it started", async () => {
  const { address, runDir } = await withAgent(
    "stubborn",
    `import { spawn } from "node:child_process";
process.on("SIGTERM", () => {});
spawn(process.execPath, ["-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)", process.argv[2]], { stdio: "ignore" });
setInterval(() => {}, 1000);
`,
    { minutes: 0.03 },
  );
  assert.equal((await finished(address)).labels["churn.result"], "over_minutes");
  const result = json(runDir, "attempt-result.json");
  assert.deepEqual([result.result, result.signal], ["over_minutes", "SIGKILL"]);
  await drained(runDir);
});

test("an unknown role, a forbidden account, and an untrusted checkout start nothing", async () => {
  const before = (await terminals()).length;
  const fails = (result: ReturnType<typeof churn>, message: RegExp) => {
    assert.equal(result.status, 1);
    assert.match(result.stderr, message);
  };
  fails(start("nobody", "no", "exit 0"), /unknown role "nobody"; the roles are: .*implementer/);
  fails(start("claude", "no", "exit 0"), /is not trusted/);
  configure(`trees:\n  - path: ${repo}\n    accounts: [work]\n`);
  fails(start("implementer", "no", "exit 0"), /account "personal" may not run in/);
  configure();
  assert.equal((await terminals()).length, before);
  assert.equal(git(repo, "branch", "--list", "churn/no"), "");
  assert.ok(!existsSync(join(PROJECT_STATE_DIR, "orders/no")));
});

test("churn --help and churn -h print the usage and succeed, but not for a worker", () => {
  const unknown = churn(["nonsense"]);
  assert.equal(unknown.status, 1);
  assert.equal(unknown.stdout, "");
  assert.match(unknown.stderr, /^usage:\n  churn start /);
  assert.match(unknown.stderr, /churn roster --json/);
  for (const flag of ["--help", "-h"]) {
    const help = churn([flag]);
    assert.deepEqual([help.status, help.stderr, help.stdout], [0, "", unknown.stderr]);
    const refused = churn([flag], { CHURN_WORKER: "1" });
    assert.deepEqual([refused.status, refused.stdout], [1, ""]);
  }
});

test("a worker may run no churn command", async () => {
  const before = (await terminals()).length;
  const brief = join(root, "worker.md");
  for (const args of [["start", "implementer", "--brief", brief, "--order", "worker"], ["attempt", join(root, "nowhere")], ["report", "a/b/1", "done"], ["move-state"]]) {
    const result = churn(args, { CHURN_WORKER: "1" });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /a worker may run no churn command but `churn check`/);
  }
  assert.equal((await terminals()).length, before);
});
