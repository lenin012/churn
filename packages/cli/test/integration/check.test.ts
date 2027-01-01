import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { excerpt } from "../../src/check-log.ts";
import { runCheck } from "../../src/checks.ts";
import {
  claimAttempt, type Claimed, createOrder, fileProof, hasPassingProof, joinLine, lineTickets, openDb, recordProof,
  removeTicket, unstartedAttempt,
} from "../../src/db.ts";
import { cli, finished, git,hc, json, makeRepo, repo, root, PROJECT_STATE_DIR, churn, start, started, until, worker } from "../env.ts";
import { mergeRow, orderState } from "../wait-state.ts";

const stage = (name: string, role: string, checks: string) => `    ${name}:
      worker: ${role}
      prompt: Do the work.
      x-churn: { checks: [${checks}] }
      to: end
`;

makeRepo({
  ".factory/factory.yaml": `schemaVersion: "0.2.0"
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
  checks:
    counted: { run: "echo counted $(git branch --show-current) >> ${root}/ran && echo counted ok" }
    seen: { run: "echo key=\${AGENT_KEY-unset} worker=\${CHURN_WORKER-unset} attempt=\${CHURN_ATTEMPT-unset}" }
    failing: { run: "echo failing $(git branch --show-current) >> ${root}/ran; test -e ${root}/mended" }
    typecheck: { run: "echo typecheck >> ${root}/full; test ! -e ill-typed" }
    test: { run: "echo test >> ${root}/full" }
    install: { run: "echo install >> ${root}/full", workerDefault: false }
    lint: { run: "echo lint ok" }
    unit: { run: "echo unit >> ${root}/full", runFiles: { run: "printf 'ran %s\\\\n'", files: "test/**/*.t" } }
    extra:
      run: "echo extra >> ${root}/full"
      workerDefault: false
      runFiles: { run: "printf 'extra %s\\\\n'", files: "extra/*" }
blueprint:
  worker: foreman
  start:
    to: work
  stages:
${stage("work", "implementer", "counted, seen")}${stage("retry", "retrier", "failing, counted")}${stage("pick", "picker", "install, lint, unit, extra")}${stage("code", "coder", "install, typecheck, test, lint, unit, extra")}${stage("untyped", "tester", "test, unit")}${stage("read", "critic", "typecheck, test")}${stage("verify", "verifier", "typecheck, test")}`,
  ".factory/workers/foreman/worker.md": worker("foreman"),
  ".factory/workers/implementer/worker.md": worker("custom"),
  ".factory/workers/retrier/worker.md": worker("custom"),
  ".factory/workers/picker/worker.md": worker("custom"),
  ".factory/workers/coder/worker.md": worker("implement"),
  ".factory/workers/tester/worker.md": worker("implement"),
  ".factory/workers/critic/worker.md": worker("review"),
  ".factory/workers/verifier/worker.md": worker("verify"),
  ".gitignore": "test/ignored.t\n",
  "test/old.t": "old\n",
  "test/thing.t": "thing\n",
  "test/gone.t": "gone\n",
  "test/guess.t": "guess\n",
  "src/guess.js": "guess\n",
});
// The agent gets a key that the checks must not get.
writeFileSync(
  join(process.env.CHURN_CONFIG_DIR!, "config.yaml"),
  "accounts:\n  personal: { secretEnv: { AGENT_KEY: key } }\nsecrets:\n  key: { command: [echo, shh] }\n",
);

function proofs(order: string): any[] {
  const db = new DatabaseSync(join(PROJECT_STATE_DIR, "churn.sqlite"), { readOnly: true, timeout: 5_000 });
  try {
    return db.prepare("SELECT * FROM proofs WHERE order_id = ? ORDER BY rowid").all(`t/${order}`).map((row) => ({ ...row }));
  } finally {
    db.close();
  }
}

function passes(order: string): any[] {
  const db = new DatabaseSync(join(PROJECT_STATE_DIR, "churn.sqlite"), { readOnly: true, timeout: 5_000 });
  try { return db.prepare("SELECT * FROM check_passes WHERE order_id = ? ORDER BY rowid").all(`t/${order}`); }
  finally { db.close(); }
}

/** How often a check that counts itself ran for an order. */
const runs = (check: string, order: string) =>
  readFileSync(join(root, "ran"), "utf8").split("\n").filter((line) => line === `${check} churn/${order}`).length;

/** What ends the log of a failed check. */
const HINT = "churn: a check gets only a short environment. If this command needs another variable, " +
  "name it in the check's `inheritEnv` in factory.yaml. The failure may have another cause.";

const sha256 = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");

/** Runs an attempt of a stub worker that reports done, and waits for its wrapper to end. */
async function run(role: string, order: string, script: string) {
  const attempt = started(role, order, `${script}\nsay Done.\\nCOMMIT: test: update ${order} fixtures\\nOUTCOME: done`);
  return { ...attempt, done: await finished(attempt.terminal) };
}

/** The `churn check` of the worker of an attempt, called directly. */
const check = (runDir: string, ...names: string[]) =>
  churn(["check", ...names], { CHURN_WORKER: "1", CHURN_ATTEMPT: runDir, CHURN_CHECK_ENV: JSON.stringify(process.env) });

test("a live Claude worker receives one advisory for an executing check, and its proof is reused", async () => {
  const workerRelease = join(root, "chat-worker-release");
  const commandRelease = join(root, "chat-command-release");
  const commandStarted = join(root, "chat-command-started");
  const { terminal, runDir } = started("implementer", "chat-check", `status working\nwait ${workerRelease}\nsay Done.\\nOUTCOME: done`);
  const record = json(runDir, "attempt.json");
  writeFileSync(join(runDir, "attempt.json"), JSON.stringify({ ...record, harness: "claude-code", commandCheckInMinutes: 0.005,
    checks: [
      { name: "slow", run: `touch ${commandStarted}; while test ! -e ${commandRelease}; do sleep 0.05; done`, timeoutMinutes: 1 },
      { name: "empty", run: "exit 1", timeoutMinutes: 1, workerDefault: false,
        runFiles: { run: "exit 1", files: "nothing/**/*.t" } },
    ] }));
  await until(async () => (await hc.get(terminal))?.status?.state === "working", "worker status");
  const child = spawn(process.execPath, [cli, "check"], { cwd: repo,
    env: { ...process.env, CHURN_WORKER: "1", CHURN_ATTEMPT: runDir, CHURN_CHECK_ENV: JSON.stringify(process.env) },
    stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  const ended = new Promise<number | null>((resolve) => child.once("close", resolve));
  try {
    await until(() => existsSync(commandStarted), "the check to start");
    await until(async () => (await hc.read(terminal, 100)).includes("Please see whether it is hung."), "the advisory");
    await sleep(700);
    const screen = await hc.read(terminal, 100);
    assert.equal((screen.match(/Please see whether it is hung\./g) ?? []).length, 1);
    assert.match(screen, /Check slow has been running for \d+ seconds/);
    assert.equal(child.exitCode, null);
    assert.deepEqual(proofs("chat-check"), []);
    writeFileSync(commandRelease, "");
    assert.equal(await ended, 0, output);
    assert.match(output, /slow passed, log /);
    assert.deepEqual(passes("chat-check").map((p) => p.name), ["slow"]);
    const again = check(runDir, "slow");
    assert.equal(again.status, 0, again.stderr);
    const empty = check(runDir, "empty");
    assert.equal(empty.status, 0, empty.stderr);
    assert.match(empty.stdout, /empty passed: no files to run/);
    assert.equal(passes("chat-check").length, 1);
    await sleep(700);
    assert.equal(((await hc.read(terminal, 100)).match(/Please see whether it is hung\./g) ?? []).length, 1);
  } finally {
    writeFileSync(commandRelease, "");
    await ended;
    writeFileSync(workerRelease, "");
    await finished(terminal);
  }
});

test("a stale terminal receives no advisory while a check runs", async () => {
  const workerRelease = join(root, "stale-worker-release");
  const commandRelease = join(root, "stale-command-release");
  const commandStarted = join(root, "stale-command-started");
  const { terminal, runDir } = started("implementer", "stale-check", `status working\nwait ${workerRelease}\nsay Done.\\nOUTCOME: done`);
  const record = json(runDir, "attempt.json");
  writeFileSync(join(runDir, "attempt.json"), JSON.stringify({ ...record, harness: "claude-code", commandCheckInMinutes: 0.005,
    checks: [{ name: "slow", run: `touch ${commandStarted}; while test ! -e ${commandRelease}; do sleep 0.05; done`, timeoutMinutes: 1 }] }));
  const db = openDb(join(PROJECT_STATE_DIR, "churn.sqlite"));
  db.prepare("UPDATE attempts SET terminal = ? WHERE attempt_id = ?").run("stale/address", record.id);
  const child = spawn(process.execPath, [cli, "check"], { cwd: repo,
    env: { ...process.env, CHURN_WORKER: "1", CHURN_ATTEMPT: runDir, CHURN_CHECK_ENV: JSON.stringify(process.env) },
    stdio: "ignore" });
  const ended = new Promise<number | null>((resolve) => child.once("close", resolve));
  try {
    await until(() => existsSync(commandStarted), "the stale check to start");
    await sleep(1200);
    assert.doesNotMatch(await hc.read(terminal, 100), /Please see whether it is hung/);
    writeFileSync(commandRelease, "");
    assert.equal(await ended, 0);
    assert.deepEqual(passes("stale-check").map((p) => p.name), ["slow"]);
  } finally {
    writeFileSync(commandRelease, "");
    await ended;
    db.prepare("UPDATE attempts SET terminal = ? WHERE attempt_id = ?").run(terminal, record.id);
    db.close();
    writeFileSync(workerRelease, "");
    await finished(terminal);
  }
});

test("an omitted interval sends no Claude chat while a worker check is held", async () => {
  const workerRelease = join(root, "unset-worker-release");
  const commandRelease = join(root, "unset-command-release");
  const commandStarted = join(root, "unset-command-started");
  const { terminal, runDir } = started("implementer", "unset-check", `status working\nwait ${workerRelease}\nsay Done.\\nOUTCOME: done`);
  const record = json(runDir, "attempt.json");
  delete record.commandCheckInMinutes;
  writeFileSync(join(runDir, "attempt.json"), JSON.stringify({ ...record, harness: "claude-code",
    checks: [{ name: "slow", run: `touch ${commandStarted}; while test ! -e ${commandRelease}; do sleep 0.05; done`, timeoutMinutes: 1 }] }));
  const child = spawn(process.execPath, [cli, "check"], { cwd: repo,
    env: { ...process.env, CHURN_WORKER: "1", CHURN_ATTEMPT: runDir, CHURN_CHECK_ENV: JSON.stringify(process.env) }, stdio: "ignore" });
  const ended = new Promise<number | null>((resolve) => child.once("close", resolve));
  try {
    await until(() => existsSync(commandStarted), "unset check starts");
    await sleep(1200);
    assert.equal(child.exitCode, null);
    assert.doesNotMatch(await hc.read(terminal, 100), /Please see whether it is hung/);
  } finally {
    writeFileSync(commandRelease, "");
    assert.equal(await ended, 0);
    writeFileSync(workerRelease, "");
    await finished(terminal);
  }
});

test("a check-in measures execution after the gate and fires only once", async () => {
  const release = join(root, "check-in-release");
  let notices = 0;
  let signal: AbortSignal | undefined;
  const running = runCheck({ name: "slow", run: `while test ! -e ${release}; do sleep 0.05; done`, timeoutMinutes: 1, required: true },
    repo, join(root, "check-in.log"), process.env, {
      quiet: true,
      onStart: async () => { await sleep(250); assert.equal(notices, 0); },
      checkIn: { minutes: 0.002, notify: async (_elapsed, abort) => { notices++; signal = abort; } },
    });
  try {
    await until(() => notices === 1, "the check-in");
    await sleep(300);
    assert.equal(notices, 1);
  } finally {
    writeFileSync(release, "");
  }
  assert.equal((await running).passed, true);
  assert.equal(signal?.aborted, true);
});

test("fast checks and checks without an interval send no check-in", async () => {
  let notices = 0;
  const notify = async () => { notices++; };
  const command = { name: "fast", run: "true", timeoutMinutes: 1, required: true };
  assert.equal((await runCheck(command, repo, join(root, "check-in-fast.log"), process.env,
    { quiet: true, checkIn: { minutes: 0.01, notify } })).passed, true);
  assert.equal((await runCheck(command, repo, join(root, "check-in-unset.log"), process.env,
    { quiet: true })).passed, true);
  await sleep(100);
  assert.equal(notices, 0);
});

test("a worker's pass is the proof, and no check runs twice", async () => {
  const { done, terminal, runDir } = await run("implementer", "once", "write a.txt a\nchurn check");
  assert.equal(done.labels["churn.proofs"], "passed", await hc.read(terminal, 50));
  assert.equal(runs("counted", "once"), 1);

  const head = git(repo, "rev-parse", "churn/once");
  const logs = join(runDir, "checks", git(repo, "rev-parse", "churn/once^{tree}").slice(0, 7));
  assert.deepEqual(proofs("once").map((p) => [p.name, p.commit_sha, p.passed, p.log_path]), [
    ["counted", head, 1, join(logs, "counted.log")],
    ["seen", head, 1, join(logs, "seen.log")],
  ]);
  // The worker's run got neither the agent's key nor its marks.
  assert.equal(readFileSync(join(logs, "seen.log"), "utf8"), "key=unset worker=unset attempt=unset\n");
  assert.ok(!existsSync(join(runDir, "checks/seen.log")));
});

test("changed files are checked again, and each pass keeps its log", async () => {
  await run("implementer", "changed", "write a.txt a\nchurn check\nwrite a.txt b\nchurn check");
  assert.equal(runs("counted", "changed"), 2);
  const [proof] = proofs("changed");
  assert.equal(proof.output_sha256, sha256(proof.log_path));
});

test("a failing check runs again each time", async () => {
  const { done } = await run("retrier", "retried", "write a.txt a\nchurn check\nchurn check");
  assert.equal(done.labels["churn.proofs"], "failed");
  assert.deepEqual([runs("failing", "retried"), runs("counted", "retried")], [3, 1]);
});

test("`churn check` runs the named check, fails with it, and leaves the index alone", async () => {
  const { runDir } = await run("retrier", "direct", "write a.txt a");
  const { worktree } = json(runDir, "attempt.json");
  writeFileSync(join(worktree, "new.txt"), "new\n");

  const passing = check(runDir, "counted");
  assert.equal(passing.status, 0, passing.stderr);
  assert.match(passing.stdout, /^counted passed, log .*counted\.log\n$/);
  assert.equal(runs("failing", "direct"), 1);
  assert.equal(git(worktree, "diff", "--cached"), "");

  const all = check(runDir);
  assert.equal(all.status, 1);
  assert.match(all.stdout, /^failing failed, log .*failing\.log\n.*\nnot run: counted\n$/);
  assert.equal(all.stdout.split("\n")[1], HINT);

  const unknown = check(runDir, "x");
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /unknown check "x"; the checks of this task are: failing, counted/);
});

test("`churn check` runs in order, stops at a failure or timeout, and shows the end of its log", async () => {
  const { runDir } = await run("implementer", "fast", "write a.txt a");
  const record = json(runDir, "attempt.json");
  const withChecks = (...checks: [string, string, number?][]) => {
    const of = checks.map(([name, run, timeoutMinutes = 1]) => ({ name, run, timeoutMinutes }));
    writeFileSync(join(runDir, "attempt.json"), JSON.stringify({ ...record, checks: of }));
    return check(runDir);
  };

  // 25 lines, the last of 300 characters.
  const long = "seq 1 24; printf '%0300d\\n' 0; exit 1";
  const failed = withChecks(["first", "echo quiet"], ["long", long], ["third", "true"], ["fourth", "true"]);
  assert.equal(failed.status, 1, failed.stderr);
  const lines = failed.stdout.split("\n");
  assert.match(lines[0]!, /^first passed, log .*first\.log$/);
  assert.match(lines[1]!, /^long failed, log .*long\.log$/);
  const tail = [...Array.from({ length: 18 }, (_, i) => String(i + 7)), "0".repeat(200), HINT];
  assert.deepEqual(lines.slice(2), [...tail, "not run: third, fourth", ""]);
  const log = readFileSync(lines[1]!.split(", log ")[1]!, "utf8");
  assert.equal(log, `${Array.from({ length: 24 }, (_, i) => i + 1).join("\n")}\n${"0".repeat(300)}\n${HINT}\n`);

  const slow = withChecks(["slow", "sleep 30", 0.01], ["after", "true"]);
  assert.equal(slow.status, 1, slow.stderr);
  assert.match(slow.stdout, /^slow timed out, log .*slow\.log\n.*\nnot run: after\n$/);
  assert.equal(slow.stdout.split("\n")[1], HINT);
  assert.equal(readFileSync(/, log (.*)$/m.exec(slow.stdout)![1]!, "utf8"), `${HINT}\n`);

  // Output without a newline at its end does not take the line onto its own.
  const unended = withChecks(["unended", "printf half; exit 1"]);
  assert.equal(readFileSync(/, log (.*)$/m.exec(unended.stdout)![1]!, "utf8"), `half\n${HINT}\n`);
});

test("a named `churn check test` shows an early failure before the end of its log", async () => {
  const { runDir } = await run("implementer", "early", "write a.txt a");
  const command = "printf '✖ failing tests:\\n\\n✖ adds numbers\\n  expected 2\\n'; seq 1 30; exit 1";
  const record = json(runDir, "attempt.json");
  const checks = [{ name: "test", run: command, timeoutMinutes: 1 }];
  writeFileSync(join(runDir, "attempt.json"), JSON.stringify({ ...record, checks }));

  const failed = check(runDir, "test");
  assert.equal(failed.status, 1, failed.stderr);
  const logPath = /^test failed, log (.*)$/m.exec(failed.stdout)![1]!;
  const numbers = Array.from({ length: 30 }, (_, i) => String(i + 1));
  const output = ["✖ failing tests:", "", "✖ adds numbers", "  expected 2", ...numbers];
  assert.equal(readFileSync(logPath, "utf8"), `${output.join("\n")}\n${HINT}\n`);
  const shown = failed.stdout.split("\n").slice(1, -1);
  assert.deepEqual(shown.slice(0, 4), output.slice(0, 4));
  assert.deepEqual(shown.slice(-20), [...numbers.slice(-19), HINT]);
});

test("a check sees a variable only when it names it itself", async () => {
  const { runDir } = await run("implementer", "inherit", "write a.txt a");
  const record = json(runDir, "attempt.json");
  const shell = "echo got=${NAMED-unset}";
  const runFiles = { run: "echo files=${NAMED-unset}", files: "test/**/*.t" };
  const checks = [
    { name: "bare", run: shell },
    { name: "named", run: shell, inheritEnv: ["NAMED"] },
    { name: "bare-files", run: shell, runFiles },
    { name: "named-files", run: shell, runFiles, inheritEnv: ["NAMED"] },
  ].map((check) => ({ ...check, timeoutMinutes: 1 }));
  writeFileSync(join(runDir, "attempt.json"), JSON.stringify({ ...record, checks }));

  const logOf = (name: string, ...files: string[]) => {
    const result = churn(["check", name, ...files], {
      CHURN_WORKER: "1", CHURN_ATTEMPT: runDir, CHURN_CHECK_ENV: JSON.stringify({ ...process.env, NAMED: "yes" }),
    });
    assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
    return readFileSync(/, log (.*)$/m.exec(result.stdout)![1]!, "utf8");
  };
  assert.equal(logOf("bare"), "got=unset\n");
  assert.equal(logOf("named"), "got=yes\n");
  assert.match(logOf("bare-files", "test/old.t"), /^files=unset test\/old\.t$/m);
  assert.match(logOf("named-files", "test/old.t"), /^files=yes test\/old\.t$/m);
  assert.doesNotMatch(logOf("named"), /inheritEnv/);

  // The line of a failure names no value.
  const failing = [{ name: "fails", run: "exit 1", inheritEnv: ["NAMED"], timeoutMinutes: 1 }];
  writeFileSync(join(runDir, "attempt.json"), JSON.stringify({ ...record, checks: failing }));
  const failed = churn(["check"], {
    CHURN_WORKER: "1", CHURN_ATTEMPT: runDir, CHURN_CHECK_ENV: JSON.stringify({ ...process.env, NAMED: "s3cret-value" }),
  });
  assert.match(failed.stdout, /inheritEnv/);
  assert.doesNotMatch(failed.stdout, /s3cret-value/);
});

test("an excerpt bounds its early lines, line lengths and characters, and keeps the end", () => {
  const path = join(root, "excerpt.log");
  const tail = Array.from({ length: 20 }, (_, i) => `end ${i}`);
  const noisy = Array.from({ length: 50 }, (_, i) => [`not ok ${i}`, "x".repeat(500), "a", "b", "c", "d"]).flat();
  const output = `${[...noisy, "\x1b[31m✖ failing tests:\x1b[39m", "the broken one", ...tail].join("\n")}\n`;
  writeFileSync(path, output);

  const shown = excerpt(path, 20).split("\n");
  assert.equal(shown.filter((line) => line !== "…").length, 40 + 20);
  assert.ok(shown.every((line) => line.length <= 200));
  assert.ok(shown.includes("the broken one") && shown.includes("not ok 0") && shown.includes("…"));
  assert.deepEqual(shown.slice(-20), tail);
  assert.equal(new Set(shown.slice(-22)).size, 22);

  const capped = excerpt(path, 20, 300);
  assert.ok(capped.length <= 300);
  assert.ok(capped.includes("✖ failing tests:"));
  assert.ok(capped.endsWith(tail.join("\n")));
  assert.equal(excerpt(path, 20, 12), "end 19");
  assert.equal(excerpt(path, 20, 3), "end");
  assert.equal(readFileSync(path, "utf8"), output);

  writeFileSync(path, `${["early", ...tail].join("\n")}\n`);
  assert.equal(excerpt(path, 20), tail.join("\n"));
});

test("an excerpt shows two early summaries that passing output separates", () => {
  const path = join(root, "two-summaries.log");
  const passing = (name: string) => Array.from({ length: 45 }, (_, i) => `${name} passed ${i}`);
  const tail = passing("last").slice(-20);
  const first = ["✖ failing tests:", "", "first-broken-test"];
  const second = ["✖ failing tests:", "", "second-broken-test"];
  writeFileSync(path, `${[...first, ...passing("b"), ...second, ...passing("last")].join("\n")}\n`);

  const shown = excerpt(path, 20);
  assert.match(shown, /first-broken-test\n[\s\S]*second-broken-test\n[\s\S]*\n…\n/);
  assert.ok(shown.endsWith(tail.join("\n")));
});

test("an excerpt finds the early failures of several runners, and no passing line", () => {
  const path = join(root, "cues.log");
  const tail = Array.from({ length: 20 }, (_, i) => `end ${i}`);
  const show = (line: string) => {
    writeFileSync(path, `${[line, ...tail].join("\n")}\n`);
    return excerpt(path, 20);
  };
  for (const line of [
    "src/x.ts(3,1): error TS2322: Type 'string' is not assignable to type 'number'.",
    "failing tests:",
    "Failing tests:",
    "FAIL src/x.test.ts",
    "test_adds FAILED",
    "  ✖ adds numbers",
    "✗ adds numbers",
    "✘ adds numbers",
    "× adds numbers",
    "not ok 1 - adds numbers",
  ]) {
    assert.equal(show(line), [line, ...tail].join("\n"), line);
  }
  for (const line of ["✔ a failing check", "ℹ fail 0"]) assert.equal(show(line), tail.join("\n"), line);
});

test("a long tail leaves room for the early failures", () => {
  const path = join(root, "long-tail.log");
  const cue = "src/x.ts(3,1): error TS2322: wrong type";
  const tail = Array.from({ length: 40 }, (_, i) => `${i} ${"x".repeat(500)}`);
  writeFileSync(path, `${[cue, ...tail].join("\n")}\n`);

  const shown = excerpt(path, 40, 8_000);
  assert.ok(shown.length <= 8_000);
  assert.ok(shown.startsWith(`${cue}\n`));
  assert.ok(shown.endsWith(tail.at(-1)!.slice(0, 200)));
});

test("a merge needs a proof of its own, and failed files of one run are named together", () => {
  const db = openDb(join(root, "proofs.sqlite"));
  const claim = (eventId?: string) =>
    claimAttempt(db, {
      factory: "t", repo, slug: "scope", title: "Scope", goal: "Scope.", definitionHash: "h", role: "implementer",
      checks: ["unit"], eventId, minutes: 1, lastRunDir: 0, runDir: (id) => join(root, "runs", id),
    }) as Claimed;
  const first = claim();
  const prove = (name: string, commit: string, logPath: string, passed = true) =>
    recordProof(db, first.attemptId, {
      name, commit, logPath, passed, command: "true", exitCode: passed ? 0 : 1, timedOut: false, outputSha256: "s",
    });

  prove("unit", "own", join(first.runDir, "checks/unit.log"));
  // Beside the run directory, whose name it starts with.
  prove("unit", "merged", `${first.runDir}0/unit.log`);
  prove(fileProof("unit", "a"), "file", join(root, "merge/unit.log"));
  assert.ok(hasPassingProof(db, "t/scope", "unit", "own"));
  assert.ok(!hasPassingProof(db, "t/scope", "unit", "own", "merge"));
  assert.ok(hasPassingProof(db, "t/scope", "unit", "merged", "merge"));
  assert.ok(!hasPassingProof(db, "t/scope", "unit", "file"));

  const batch = join(first.runDir, "checks/unit.files.log");
  prove(fileProof("unit", "a"), "head", batch, false);
  prove(fileProof("unit", "b"), "head", batch, false);
  prove("lint", "head", join(first.runDir, "checks/lint.log"), false);
  claim("e");
  assert.deepEqual(unstartedAttempt(db, "e")!.failedChecks, [
    { name: "unit -- a, unit -- b", logPath: batch },
    { name: "lint", logPath: join(first.runDir, "checks/lint.log") },
  ]);
  db.close();
});

/** The files that the run of a log was given. */
const ranOn = (logPath: string): string[] => JSON.parse(/^files (.*)$/m.exec(readFileSync(logPath, "utf8"))![1]!);
const full = () => (existsSync(join(root, "full")) ? readFileSync(join(root, "full"), "utf8") : "");
const proofsAt = (order: string, commit: string) => proofs(order).filter((p) => p.commit_sha === commit);

test("a worker's picked files are proved step by step, and the merge runs the whole checks", async () => {
  await run("picker", "steps", "write test/one.t 1\nchurn check");
  const first = git(repo, "rev-parse", "churn/steps");
  assert.deepEqual(proofsAt("steps", first).map((p) => p.name), ["lint", "unit -- test/one.t"]);

  const script = "write test/two.t 2\nwrite src/guess.js changed\nchurn check\nchurn check unit test/thing.t";
  const { runDir } = await run("picker", "steps", script);
  const head = git(repo, "rev-parse", "churn/steps");
  const found = proofsAt("steps", head);
  assert.deepEqual(found.map((p) => p.name), [
    "lint", "unit -- test/one.t", "unit -- test/thing.t", "unit -- test/two.t",
  ]);
  // The end ran nothing again: each proof has the log of the worker's run, which had only the files without a pass.
  const logs = join(runDir, "checks", git(repo, "rev-parse", "churn/steps^{tree}").slice(0, 7));
  assert.ok(found.every((p) => p.log_path.startsWith(`${logs}/`)));
  assert.deepEqual(found.slice(1).map((p) => ranOn(p.log_path)), [
    ["test/one.t", "test/two.t"], ["test/thing.t"], ["test/one.t", "test/two.t"],
  ]);
  assert.match(readFileSync(found[1].log_path, "utf8"), /^tree [0-9a-f]+\nfiles .*\nran test\/one\.t\nran test\/two\.t\n$/);
  assert.equal(full(), "");

  // The merge runs every declared check, also those that no task of the order names.
  writeFileSync(join(root, "mended"), "");
  try {
    assert.equal(churn(["merge", "t/steps"]).status, 0);
    await until(() => orderState("t/steps") !== "open" && !mergeRow("t/steps"), "the merge");
    assert.equal(git(repo, "rev-parse", "main"), head);
  } finally {
    rmSync(join(root, "mended"));
  }
  const log = readFileSync(join(PROJECT_STATE_DIR, "orders/steps/merge.log"), "utf8");
  assert.deepEqual(
    [...log.matchAll(/ running (\S+) on /g)].map((match) => match[1]),
    ["counted", "seen", "failing", "typecheck", "test", "install", "lint", "unit", "extra"],
  );
  assert.equal(full(), "typecheck\ntest\ninstall\nunit\nextra\n");
});

test("the pick is what the branch and the worktree add or change", async () => {
  const { done, runDir } = await run("picker", "picked", "say Nothing.");
  assert.equal(done.labels["churn.result"], "reported");
  const { worktree } = json(runDir, "attempt.json");
  const before = full();

  const empty = check(runDir);
  assert.equal(empty.status, 0, empty.stderr);
  assert.match(empty.stdout, /unit passed: no files to run\n$/);
  assert.deepEqual(proofs("picked").map((p) => p.name), ["lint"]);

  writeFileSync(join(worktree, "test/committed.t"), "c\n");
  git(worktree, "add", ".");
  git(worktree, "commit", "-q", "-m", "committed");
  writeFileSync(join(worktree, "test/old.t"), "edited\n");
  writeFileSync(join(worktree, "test/new.t"), "n\n");
  rmSync(join(worktree, "test/gone.t"));
  // Changed on the target only.
  writeFileSync(join(repo, "test/thing.t"), "target\n");
  git(repo, "commit", "-q", "-am", "target");

  const picked = check(runDir, "unit");
  assert.equal(picked.status, 0, picked.stderr);
  const log = /^unit passed on 3 files, log (.*)$/m.exec(picked.stdout)![1]!;
  assert.deepEqual(ranOn(log), ["test/committed.t", "test/new.t", "test/old.t"]);
  const again = check(runDir, "unit");
  assert.equal(again.stdout, "unit: 3 of 3 files already passed on this tree\n");
  assert.equal(full(), before);
});

test("a named file stays in the pick until it is deleted, and an explicit pass is proved", async () => {
  const script = "write extra/a x\nchurn check unit test/thing.t\nchurn check extra\nchurn check install";
  const { runDir } = await run("picker", "asked", `${script}`);
  const head = git(repo, "rev-parse", "churn/asked");
  assert.deepEqual(proofsAt("asked", head).map((p) => p.name), [
    "install", "lint", "unit -- test/thing.t", "extra -- extra/a",
  ]);

  const { worktree } = json(runDir, "attempt.json");
  const bare = check(runDir);
  assert.equal(bare.status, 0, bare.stderr);
  assert.match(bare.stdout, /unit: 1 of 1 files already passed/);
  assert.doesNotMatch(bare.stdout, /install|extra/);
  rmSync(join(worktree, "test/thing.t"));
  assert.match(check(runDir).stdout, /unit passed: no files to run/);
});

test("only regular files that the glob takes are run, each as it is written", async () => {
  const { runDir } = await run("picker", "names", "say Nothing.");
  const { worktree } = json(runDir, "attempt.json");
  writeFileSync(join(worktree, "test/ignored.t"), "i\n");
  symlinkSync("thing.t", join(worktree, "test/link.t"));
  symlinkSync(".", join(worktree, "test/dir"));

  const good = "test/thing.t";
  for (const bad of [
    "test/../test/thing.t", join(worktree, good), "test/missing.t", "test", "test/ignored.t", "src/guess.js",
    "test/link.t", "test/dir/thing.t", "-x.t", "test/*.t",
  ]) {
    const refused = check(runDir, "unit", good, "--", bad);
    assert.equal(refused.status, 1, bad);
    assert.match(refused.stderr, /unit cannot run /, bad);
    assert.equal(refused.stdout, "");
  }
  for (const args of [["unit", "--json"], ["lint", good], ["install", "--", good]]) {
    assert.equal(check(runDir, ...args).status, 1, args.join(" "));
  }
  assert.ok(!existsSync(join(runDir, "selected-files.json")));
  rmSync(join(worktree, "test/link.t"));

  const odd = `test/a 'b' "c";$(touch pwned) $HOME.t`;
  writeFileSync(join(worktree, odd), "o\n");
  const literal = check(runDir, "unit", odd);
  assert.equal(literal.status, 0, literal.stderr);
  const log = /, log (.*)$/m.exec(literal.stdout)![1]!;
  assert.ok(readFileSync(log, "utf8").endsWith(`\nran ${odd}\n`));
  assert.ok(!existsSync(join(worktree, "pwned")));

  // A name that reads as a pattern is refused, picked or named.
  writeFileSync(join(worktree, "test/[x].t"), "x\n");
  for (const args of [["unit"], ["unit", "test/[x].t"]]) {
    assert.match(check(runDir, ...args).stderr, /unit cannot run "test\/\[x\]\.t"/);
  }
});

test("an implementer runs and proves only the typecheck, and the merge still runs every check", async () => {
  const before = full();
  const script = "write test/coded.t c\nchurn check\nchurn check test\nchurn check unit test/coded.t\nchurn check extra";
  const { done, runDir } = await run("coder", "coded", script);
  assert.equal(done.labels["churn.proofs"], "passed");
  assert.deepEqual(proofs("coded").map((p) => p.name), ["typecheck"]);

  // The stage gave the task every check, as a task stored before this rule has them.
  for (const args of [["test"], ["test", "test/coded.t"], ["unit"], ["unit", "test/coded.t"], ["extra"], ["install"]]) {
    const refused = check(runDir, ...args);
    assert.equal(refused.status, 1, args.join(" "));
    assert.match(refused.stderr, new RegExp(`unknown check "${args[0]}"; the checks of this task are: typecheck\n`));
    assert.equal(refused.stdout, "");
  }
  assert.match(check(runDir, "typecheck", "test/coded.t").stderr, /typecheck takes no files/);
  assert.ok(!existsSync(join(runDir, "selected-files.json")));
  assert.equal(full(), `${before}typecheck\n`);

  const ill = await run("coder", "illtyped", "write ill-typed x");
  assert.equal(ill.done.labels["churn.proofs"], "failed");
  assert.deepEqual(proofs("illtyped").map((p) => [p.name, p.passed]), [["typecheck", 0]]);

  const atMerge = full();
  writeFileSync(join(root, "mended"), "");
  try {
    assert.equal(churn(["merge", "t/coded"]).status, 0);
    await until(() => orderState("t/coded") !== "open" && !mergeRow("t/coded"), "the merge");
    assert.match(git(repo, "log", "--format=%B", "main"), /attempt coded\/coder\/1/);
  } finally {
    rmSync(join(root, "mended"));
  }
  assert.equal(full(), `${atMerge}typecheck\ntest\ninstall\nunit\nextra\n`);
});

test("an implementer with no typecheck among its checks does not start", () => {
  const before = full();
  const refused = start("tester", "untyped", "write a.txt a");
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /runs only the check "typecheck", and this task has none of that name, only: test, unit/);
  assert.deepEqual(proofs("untyped"), []);
  assert.equal(full(), before);
});

test("a reviewer has no check to run", async () => {
  const before = full();
  const { runDir } = await run("critic", "read", "churn check\nchurn check test");

  assert.deepEqual(json(runDir, "attempt.json").checks, []);
  for (const args of [[], ["test"], ["unit", "test/thing.t"]]) {
    assert.match(check(runDir, ...args).stderr, /the task of this attempt has no checks/);
  }
  assert.deepEqual(proofs("read"), []);
  assert.equal(full(), before);
});

test("a verifier's tests wait in the test line, and only its typecheck is a proof", async () => {
  const db = openDb(join(PROJECT_STATE_DIR, "churn.sqlite"));
  try {
    const before = full();
    // A ticket names a work order. A cancelled one is never woken.
    const { orderId } = createOrder(db, {
      factory: "t", repo, slug: "ahead", title: "Ahead", goal: "Hold the line.", direct: true, definitionHash: "",
    });
    db.prepare("UPDATE orders SET state = 'cancelled' WHERE order_id = ?").run(orderId);
    const ahead = joinLine(db, { orderId, repo, pid: process.pid });
    const release = join(root, "line-worker-release");
    const { terminal, runDir } = started("verifier", "verified", `status working\nwait ${release}\nwrite a.txt a\nchurn check\nsay Done.\\nCOMMIT: test: add a.txt\\nOUTCOME: done`);
    const record = json(runDir, "attempt.json");
    writeFileSync(join(runDir, "attempt.json"), JSON.stringify({ ...record, harness: "claude-code", commandCheckInMinutes: 0.005 }));
    writeFileSync(release, "");
    await until(() => lineTickets(db, repo).length === 2, "the verifier to join the test line");
    assert.equal(full(), `${before}typecheck\n`);
    await sleep(1200);
    assert.doesNotMatch(await hc.read(terminal, 100), /Please see whether it is hung/);

    removeTicket(db, ahead);
    const done = await finished(terminal);
    assert.doesNotMatch(await hc.read(terminal, 100), /Please see whether it is hung/);
    assert.equal(done.labels["churn.proofs"], "passed", await hc.read(terminal, 50));
    assert.equal(json(runDir, "attempt.json").testLine, true);
    assert.deepEqual(lineTickets(db, repo), []);
    // The end of the attempt ran no test again.
    assert.equal(full(), `${before}typecheck\ntest\n`);
    assert.deepEqual(proofs("verified").map((p) => p.name), ["typecheck"]);
  } finally {
    db.close();
  }
});

test("the end of a verifier's attempt runs no test that its worker did not", async () => {
  const before = full();
  const { done } = await run("verifier", "unasked", "write a.txt a");
  assert.equal(done.labels["churn.proofs"], "passed");
  assert.equal(full(), `${before}typecheck\n`);
  assert.deepEqual(proofs("unasked").map((p) => p.name), ["typecheck"]);
});

test("`churn check` from a folder inside the worktree runs at its root", async () => {
  const { runDir } = await run("picker", "descendant", "say Nothing.");
  const record = json(runDir, "attempt.json");
  const { worktree } = record;
  // A name of its own for each form, so that no pass serves another.
  const checks = [
    { name: "bare", run: "pwd -P" },
    { name: "named", run: "pwd -P", workerDefault: false },
    { name: "files", run: "exit 1", workerDefault: false, runFiles: { run: "pwd -P; cat", files: "test/**/*.t" } },
  ].map((check) => ({ ...check, timeoutMinutes: 1 }));
  writeFileSync(join(runDir, "attempt.json"), JSON.stringify({ ...record, checks }));

  const checkBelow = (...args: string[]) =>
    spawnSync(process.execPath, [cli, "check", ...args], {
      cwd: join(worktree, "test"),
      env: { ...process.env, CHURN_WORKER: "1", CHURN_ATTEMPT: runDir, CHURN_CHECK_ENV: JSON.stringify(process.env) },
      encoding: "utf8",
    });
  const logOf = (output: RegExp, ...args: string[]) => {
    const result = checkBelow(...args);
    assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
    assert.match(result.stdout, output);
    return readFileSync(/, log (.*)$/m.exec(result.stdout)![1]!, "utf8");
  };
  const at = `${realpathSync(worktree)}\n`;
  assert.equal(logOf(/^bare passed, log .*\n$/), at);
  assert.equal(logOf(/^named passed, log .*\n$/, "named"), at);
  const files = logOf(/^files passed on 1 files, log .*\n$/, "files", "test/old.t");
  assert.ok(files.endsWith(`\n${at}old\n`), files);

  // Names are paths from the root, not from the caller's folder.
  const refused = checkBelow("files", "old.t");
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /files cannot run "old\.t"/);
});

test("`churn check` works only inside an attempt, and a worker may run nothing else", () => {
  const outside = churn(["check"]);
  assert.equal(outside.status, 1);
  assert.match(outside.stderr, /works only inside an attempt/);

  const roster = churn(["roster", "--json"], { CHURN_WORKER: "1" });
  assert.equal(roster.status, 1);
  assert.match(roster.stderr, /a worker may run no churn command but `churn check`/);
});
