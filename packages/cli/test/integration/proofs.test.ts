import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { createOrder, migrations, openDb, openDbForReading, readSnapshot, rosterRows } from "../../src/db.ts";
import {
  agentRunning, cli, finished, git, hc, json, makeRepo, processes, repo, root, PROJECT_STATE_DIR, churn, started,
  until, worker,
} from "../env.ts";
import { roster as shownRoster, rosterView } from "../../src/roster.ts";

// `churn start` carries this to the wrapper. It fits the normal commits and the 30 seconds that `finished` waits.
process.env.CHURN_COMMIT_LIMIT_MS = "10000";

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
    unit: { run: "test ! -e broken && echo unit ok" }
    lint: { run: "echo lint worker=\${CHURN_WORKER-unset} key=\${AGENT_KEY-unset} >&2" }
    hang: { run: "echo hanging; sleep 3171 & sleep 3172", timeoutMinutes: 0.02 }
    counted: { run: "echo counted $(git branch --show-current) >> ${root}/ran && echo counted ok" }
    failing: { run: "echo failing $(git branch --show-current) >> ${root}/ran; exit 1" }
    rewrite: { run: "echo rewrite $(git branch --show-current) >> ${root}/ran; echo changed > a.txt" }
    inherits:
      run: "echo named=\${NAMED_VAR-unset} dropped=\${DROPPED_VAR-unset} other=\${OTHER_VAR-unset} openai=\${OPENAI_API_KEY-unset} codex=\${CODEX_HOME-unset}"
      inheritEnv: [NAMED_VAR, DROPPED_VAR, OPENAI_API_KEY, CODEX_HOME]
blueprint:
  worker: foreman
  start:
    to: work
  stages:
${stage("work", "implementer", "unit, lint")}${stage("wait", "sleeper", "hang")}${stage("hurry", "quick", "unit")}${stage("trim", "small", "unit")}${stage("count", "counter", "counted")}${stage("retry", "retrier", "counted, failing")}${stage("edit", "editor", "rewrite, counted")}${stage("inherit", "heir", "inherits")}`,
  ".factory/workers/foreman/worker.md": worker("foreman"),
  ".factory/workers/implementer/worker.md": worker("custom"),
  ".factory/workers/sleeper/worker.md": worker("custom"),
  ".factory/workers/quick/worker.md": worker("custom", "x-churn:\n  limits: { minutes: 0.03 }\n"),
  ".factory/workers/small/worker.md": worker("custom", "x-churn:\n  limits: { diffLines: 1 }\n"),
  ".factory/workers/counter/worker.md": worker("custom"),
  ".factory/workers/retrier/worker.md": worker("custom"),
  ".factory/workers/editor/worker.md": worker("custom"),
  ".factory/workers/heir/worker.md": worker("custom"),
});
// The agent gets a key that the checks must not get.
writeFileSync(
  join(process.env.CHURN_CONFIG_DIR!, "config.yaml"),
  "accounts:\n  personal: { secretEnv: { AGENT_KEY: key }, dropEnv: [DROPPED_VAR] }\nsecrets:\n  key: { command: [echo, shh] }\n",
);

function rows(sql: string, ...values: string[]): any[] {
  const db = new DatabaseSync(join(PROJECT_STATE_DIR, "churn.sqlite"), { readOnly: true, timeout: 5_000 });
  try {
    return db.prepare(sql).all(...values).map((row) => ({ ...row }));
  } finally {
    db.close();
  }
}

const attemptRow = (order: string) => rows("SELECT * FROM attempts WHERE attempt_id LIKE ? ORDER BY rowid DESC", `${order}/%`)[0];
const taskStates = (order: string) => rows("SELECT state FROM tasks WHERE order_id = ? ORDER BY n", `t/${order}`).map((r) => r.state);
const proofs = (order: string) => rows("SELECT * FROM proofs WHERE order_id = ? ORDER BY rowid", `t/${order}`);
const events = (order: string) =>
  rows("SELECT * FROM events WHERE order_id = ?", `t/${order}`).map((e) => ({ ...e, payload: JSON.parse(e.payload) }));

function roster() {
  const result = churn(["roster", "--json"]);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}
const rosterOrder = (slug: string) => roster().repos[0].orders.find((order: any) => order.slug === slug);

/** Starts an attempt and waits for its wrapper to end. */
async function run(role: string, order: string, script: string, subject = true) {
  if (subject && role !== "small" && script.includes("write ") && script.includes("OUTCOME: done") && !script.includes("COMMIT:")) {
    script = script.replace("OUTCOME: done", "COMMIT: fix: update work\\nOUTCOME: done");
  }
  const attempt = started(role, order, script);
  const terminal = await finished(attempt.terminal);
  return { ...attempt, done: terminal };
}

test("a done attempt is committed, checked, and proved", async () => {
  const { runDir, done, terminal } = await run("implementer", "good", "write a.txt a\nsay Added a.\\nOUTCOME: done");
  assert.equal(done.exit_code, 0, await hc.read(terminal, 50));
  assert.deepEqual([done.labels["churn.result"], done.labels["churn.proofs"]], ["reported", "passed"]);
  assert.match(await hc.read(terminal, 50), /unit ok/);

  const head = git(repo, "rev-parse", "churn/good");
  assert.equal(git(repo, "rev-list", "--count", "main..churn/good"), "1");
  assert.equal(git(repo, "log", "-1", "--format=%B", "churn/good"), "fix: update work\n\nWork order good, attempt good/implementer/1.");
  assert.equal(git(repo, "show", "--format=", "--name-only", "churn/good"), "a.txt");

  const found = proofs("good");
  assert.deepEqual(found.map((p) => [p.name, p.commit_sha, p.passed, p.exit_code, p.timed_out]), [
    ["unit", head, 1, 0, 0],
    ["lint", head, 1, 0, 0],
  ]);
  assert.equal(found[0].log_path, join(runDir, "checks/unit.log"));
  assert.equal(readFileSync(found[0].log_path, "utf8"), "unit ok\n");
  assert.equal(readFileSync(found[1].log_path, "utf8"), "lint worker=unset key=unset\n");
  assert.equal(found[0].output_sha256, createHash("sha256").update("unit ok\n").digest("hex"));

  const row = attemptRow("good");
  assert.deepEqual([row.result, row.outcome, row.summary, row.changed_lines, row.head_commit, row.terminal], [
    "reported", "done", "Added a.", 1, head, terminal,
  ]);
  assert.equal(row.base_commit, git(repo, "rev-parse", "main"));
  assert.deepEqual(taskStates("good"), ["passed"]);
  assert.deepEqual(events("good").map((e) => [e.event_id, e.kind, e.payload]), [
    ["ended:good/implementer/1", "attempt_ended", {
      result: "reported",
      outcome: "done",
      headCommit: head,
      proofs: [{ name: "unit", passed: true }, { name: "lint", passed: true }],
    }],
  ]);
});

test("every check runs when one fails", async () => {
  const { done } = await run("implementer", "bad", "write broken x\nsay Broke it.\\nOUTCOME: done");
  assert.equal(done.labels["churn.proofs"], "failed");
  assert.deepEqual(proofs("bad").map((p) => [p.name, p.passed, p.exit_code]), [["unit", 0, 1], ["lint", 1, 0]]);
  assert.deepEqual(taskStates("bad"), ["failed"]);
});

test("the roster shows each work order, newest first, with the newest commit's proofs", async () => {
  const first = git(repo, "rev-parse", "--short=7", "churn/good");
  const { runDir } = await run("implementer", "good", "write b.txt b\nsay Added b.\\nOUTCOME: done");
  const second = git(repo, "rev-parse", "--short=7", "churn/good");

  const shown = roster();
  assert.deepEqual(Object.keys(shown), ["repos"]);
  const [{ orders, ...heading }] = shown.repos;
  assert.deepEqual(heading, { repo, name: "repo", running: 0 });
  assert.deepEqual(orders.map((o: any) => o.slug), ["bad", "good"]);

  const { updatedAt, tasks, ...order } = orders[1];
  assert.deepEqual(order, {
    order: "t/good", slug: "good", title: "Work on good", state: "open", lane: null, reason: null, ownerAction: null, hold: null,
    allowanceHold: null, branch: "churn/good",
    mergeable: true, queued: false, waitsFor: [], merge: null, linePlace: null, mergeFailure: null, unreadReply: false,
    foreman: null,
    mergedCommit: null,
  });
  assert.ok(Date.parse(updatedAt));
  assert.deepEqual(tasks.map((t: any) => [t.n, t.role, t.state]), [[1, "implementer", "passed"], [2, "implementer", "passed"]]);
  const [{ terminal, startedAt, endedAt, ...attempt }] = tasks[1].attempts;
  assert.deepEqual(attempt, {
    attempt: "good/implementer/2", result: "reported", stoppedBy: null, outcome: "done", summary: "Added b.", changedLines: 1, minutes: 60,
    headCommit: second,
  });
  assert.ok(terminal && Date.parse(startedAt) && Date.parse(endedAt));
  const [{ ranAt, ...proof }] = tasks[1].proofs;
  assert.deepEqual(proof, {
    name: "unit", passed: true, timedOut: false, commit: second, logPath: join(runDir, "checks/unit.log"),
  });
  assert.ok(Date.parse(ranAt));
  assert.deepEqual(tasks.map((t: any) => t.proofs.map((p: any) => p.commit)), [[first, first], [second, second]]);
  assert.deepEqual(rosterOrder("bad").tasks[0].proofs.map((p: any) => [p.name, p.passed]), [["unit", false], ["lint", true]]);
});

/** How often a check that counts itself ran for an order. */
const runs = (check: string, order: string) =>
  readFileSync(join(root, "ran"), "utf8").split("\n").filter((line) => line === `${check} churn/${order}`).length;

test("a check that passed on the same files does not run again", async () => {
  const first = await run("counter", "same", "write a.txt a\nsay Added a.\\nOUTCOME: done");
  const [before] = proofs("same");
  const second = await run("counter", "same", "say Nothing to add.\\nOUTCOME: done");

  assert.equal(runs("counted", "same"), 1);
  assert.equal(second.done.labels["churn.proofs"], "passed");
  assert.deepEqual(taskStates("same"), ["passed", "passed"]);
  assert.match(await hc.read(second.terminal, 50), /counted already passed/);
  assert.deepEqual(proofs("same"), [{ ...before, task_id: "t/same#2", attempt_id: "same/counter/2" }]);
  assert.equal(before.log_path, join(first.runDir, "checks/counted.log"));
  assert.equal(readFileSync(before.log_path, "utf8"), "counted ok\n");
});

test("files that changed and changed back take the first pass again", async () => {
  const first = await run("counter", "back", "write a.txt a\nsay Done.\\nOUTCOME: done");
  await run("counter", "back", "write a.txt b\nsay Done.\\nOUTCOME: done");
  await run("counter", "back", "write a.txt a\nsay Done.\\nOUTCOME: done");

  assert.equal(runs("counted", "back"), 2);
  const found = proofs("back");
  assert.equal(new Set(found.map((p) => p.commit_sha)).size, 3);
  assert.deepEqual([found[2].attempt_id, found[2].log_path], ["back/counter/3", join(first.runDir, "checks/counted.log")]);
});

test("a failing check runs again on the same files", async () => {
  await run("retrier", "again", "write a.txt a\nsay Done.\\nOUTCOME: done");
  const second = await run("retrier", "again", "say Done.\\nOUTCOME: done");

  assert.deepEqual([runs("failing", "again"), runs("counted", "again")], [2, 1]);
  assert.equal(second.done.labels["churn.proofs"], "failed");
  const failing = proofs("again").find((p) => p.name === "failing");
  assert.deepEqual([failing.passed, failing.log_path], [0, join(second.runDir, "checks/failing.log")]);
});

test("a check that changes files leaves no pass to reuse", async () => {
  await run("editor", "edited", "write a.txt a\nsay Done.\\nOUTCOME: done");
  const head = git(repo, "rev-parse", "churn/edited");
  await run("editor", "edited", "write a.txt a\nsay Done.\\nOUTCOME: done");

  assert.equal(git(repo, "rev-parse", "churn/edited"), head);
  assert.deepEqual([runs("rewrite", "edited"), runs("counted", "edited")], [2, 0]);
  assert.deepEqual(taskStates("edited"), ["failed", "failed"]);
  const error = 'Check "rewrite" changed tracked files ("a.txt"). Checks must not edit tracked files.';
  assert.deepEqual(events("edited").map((e) => [e.event_id, e.payload.error]), [
    ["ended:edited/editor/1", error],
    ["ended:edited/editor/2", error],
  ]);
  assert.deepEqual(proofs("edited"), []);
  assert.deepEqual(rows("SELECT * FROM check_passes WHERE order_id = 't/edited'"), []);
});

test("a check past its limit is stopped with everything it started", async () => {
  const { done } = await run("sleeper", "hung", "write a.txt a\nsay Done.\\nOUTCOME: done");
  assert.equal(done.labels["churn.proofs"], "failed");
  const [proof] = proofs("hung");
  assert.deepEqual([proof.passed, proof.timed_out], [0, 1]);
  assert.equal(
    readFileSync(proof.log_path, "utf8"),
    "hanging\nchurn: a check gets only a short environment. If this command needs another variable, " +
      "name it in the check's `inheritEnv` in factory.yaml. The failure may have another cause.\n",
  );
  assert.equal(spawnSync("pgrep", ["-f", "sleep 317[12]"]).status, 1);
  assert.deepEqual(taskStates("hung"), ["failed"]);
});

for (const [result, role, script] of [
  ["no_report", "implementer", "write a.txt a\nsay Wrote.\nexit 0"],
  ["over_minutes", "quick", "write a.txt a\nsay Wrote.\nsleep 60"],
  ["over_diff", "small", "write a.txt a\\nb\nwrite b.txt b\nsay Big.\\nOUTCOME: done"],
] as const) {
  test(`${result}: no commit, no proofs, a failed task, and an event`, async () => {
    const order = result.replace("_", "-");
    const { done } = await run(role, order, script);
    assert.deepEqual([done.labels["churn.result"], done.labels["churn.proofs"]], [result, "none"]);
    assert.equal(git(repo, "rev-parse", `churn/${order}`), git(repo, "rev-parse", "main"));
    assert.deepEqual(proofs(order), []);
    assert.deepEqual(taskStates(order), ["failed"]);
    assert.deepEqual(events(order).map((e) => [e.payload.result, e.payload.headCommit, e.payload.proofs]), [[result, null, []]]);
  });
}

test("a COMMIT line is the subject and is not in the summary", async () => {
  await run("implementer", "named", "write a.txt a\nsay Added a.\\n`COMMIT: feat: add a`\\nOUTCOME: done");
  assert.equal(git(repo, "log", "-1", "--format=%s", "churn/named"), "feat: add a");
  assert.equal(attemptRow("named").summary, "Added a.");
});

for (const [order, line] of [["missing-subject", ""], ["bad-subject", "COMMIT: fix(): invalid\\n"],
  ["nul-subject", "COMMIT: fix: keep\0changes\\n"]] as const) {
  test(`${order} leaves edits for a retry`, async () => {
    const first = await run("implementer", order, `write retained content\nsay Done.\\n${line}OUTCOME: done`, false);
    const tree = json(first.runDir, "attempt.json").worktree;
    assert.equal(git(repo, "rev-parse", `churn/${order}`), git(repo, "rev-parse", "main"));
    assert.equal(readFileSync(join(tree, "retained"), "utf8"), "content\n");
    assert.deepEqual(proofs(order), []);
    assert.match(events(order)[0].payload.error, /Report a conventional `COMMIT:` subject/);
    assert.deepEqual(taskStates(order), ["failed"]);
    await run("implementer", order, "say Fixed.\\nCOMMIT: custom(scope)!: retain edits\\nOUTCOME: done", false);
    assert.equal(git(repo, "log", "-1", "--format=%B", `churn/${order}`), `custom(scope)!: retain edits\n\nWork order ${order}, attempt ${order}/implementer/2.`);
    assert.equal(readFileSync(join(tree, "retained"), "utf8"), "content\n");
  });
}

test("an attempt with nothing to commit proves its base commit", async () => {
  const first = await run("implementer", "idle", "say Nothing to do.\\nOUTCOME: done");
  const tree = json(first.runDir, "attempt.json").worktree;
  writeFileSync(join(repo, ".git", "info", "exclude"), "ignored-file\n");
  writeFileSync(join(tree, "ignored-file"), "ignored\n");
  await run("implementer", "idle", "say Nothing to do.\\nOUTCOME: done");
  assert.equal(attemptRow("idle").head_commit, git(repo, "rev-parse", "main"));
  assert.deepEqual(taskStates("idle"), ["passed", "passed"]);
});

test("a commit that git refuses fails the task and says why", async () => {
  git(repo, "config", "commit.gpgsign", "true");
  git(repo, "config", "gpg.program", "false");
  try {
    const { done } = await run("implementer", "unsigned", "write a.txt a\nsay Done.\\nOUTCOME: done");
    assert.deepEqual([done.exit_code, done.labels["churn.proofs"]], [1, "none"]);
    assert.deepEqual(taskStates("unsigned"), ["failed"]);
    assert.deepEqual(proofs("unsigned"), []);
    assert.match(events("unsigned")[0].payload.error, /gpg|sign/);
  } finally {
    git(repo, "config", "commit.gpgsign", "false");
    git(repo, "config", "--unset", "gpg.program");
  }
});

test("an attempt runs no Git hook of its order's worktree", async () => {
  const first = await run("implementer", "hooked", "write a.txt a\nsay Done.\\nOUTCOME: done");
  const { worktree } = json(first.runDir, "attempt.json");
  const marker = join(root, "git-hooks-ran");
  // Relative, so that only the order's worktree has these hooks and not the main checkout.
  const hooks = join(worktree, ".hooks");
  mkdirSync(hooks);
  writeFileSync(join(hooks, ".gitignore"), "*\n");
  for (const event of ["pre-commit", "prepare-commit-msg", "commit-msg", "post-commit", "post-index-change", "reference-transaction"]) {
    writeFileSync(join(hooks, event), `#!/bin/sh\necho ${event} >> '${marker}'\n`, { mode: 0o755 });
  }
  git(repo, "config", "core.hooksPath", ".hooks");
  try {
    const { done } = await run("implementer", "hooked", "write b.txt b\nsay Done.\\nOUTCOME: done");
    assert.equal(done.labels["churn.proofs"], "passed");
    assert.equal(existsSync(marker) ? readFileSync(marker, "utf8") : "", "");
    assert.equal(git(repo, "show", "--format=", "--name-only", "churn/hooked"), "b.txt");
    // The control: Git itself does run them there.
    git(worktree, "commit", "-q", "--allow-empty", "-m", "control");
    assert.match(readFileSync(marker, "utf8"), /^pre-commit$/m);
  } finally {
    git(repo, "config", "--unset", "core.hooksPath");
  }
});

test("a worker's check is handed only declared variables, without what the account drops", async () => {
  const [begin, release] = [join(root, "heir.begin"), join(root, "heir.release")];
  const script = `wait ${begin}\nwrite a.txt a\nchurn check\nwait ${release}\nsay Done.\\nCOMMIT: fix: update work\\nOUTCOME: done`;
  const { runDir, terminal } = started("heir", "heir", script);
  await until(agentRunning(runDir), "the agent");
  // A terminal need not inherit the test's environment, so another wrapper takes the attempt over with these variables.
  for (const pid of processes(runDir)) process.kill(Number(pid), "SIGKILL");
  await finished(terminal);
  writeFileSync(begin, "");
  const wrapper = spawn(process.execPath, [cli, "attempt", runDir], {
    cwd: json(runDir, "attempt.json").worktree,
    env: { ...process.env, NAMED_VAR: "yes", DROPPED_VAR: "yes", OTHER_VAR: "yes", OPENAI_API_KEY: "test-key", CODEX_HOME: "/test-codex" },
    stdio: "ignore",
  });
  const exited = once(wrapper, "exit");
  try {
    // The agent's environment holds what the wrapper hands to `churn check`.
    const handed = await until(() => processes(runDir)
      .map((pid) => spawnSync("ps", ["eww", "-o", "command=", "-p", pid], { encoding: "utf8" }).stdout)
      .find((shown) => shown.includes("CHURN_CHECK_ENV=")), "the agent's environment");
    assert.match(handed, /"NAMED_VAR":"yes"/);
    assert.doesNotMatch(handed, /"(OTHER_VAR|DROPPED_VAR|OPENAI_API_KEY|CODEX_HOME)":/);
    assert.doesNotMatch(handed, /OPENAI_API_KEY=/);
  } finally {
    writeFileSync(release, "");
    await exited;
  }
  assert.equal(wrapper.exitCode, 0);
  const [proof] = proofs("heir");
  assert.equal(proof.log_path.startsWith(join(runDir, "checks")), true);
  assert.equal(readFileSync(proof.log_path, "utf8"), "named=yes dropped=unset other=unset openai=unset codex=unset\n");
});

/** Holds the signing's process id from when it hangs. */
const signingPid = join(root, "signing.pid");

/** Makes git's signing hang, as a passphrase dialog does, while `body` runs. */
async function withHungSigning(body: () => Promise<void>) {
  const program = join(root, "hung-gpg");
  writeFileSync(program, `#!/bin/sh\nsleep 3191 &\necho $$ > ${signingPid}\nsleep 3192\n`, { mode: 0o755 });
  rmSync(signingPid, { force: true });
  git(repo, "config", "commit.gpgsign", "true");
  git(repo, "config", "gpg.program", program);
  // The tests wait this limit out.
  process.env.CHURN_COMMIT_LIMIT_MS = "2000";
  try {
    await body();
  } finally {
    process.env.CHURN_COMMIT_LIMIT_MS = "10000";
    git(repo, "config", "commit.gpgsign", "false");
    git(repo, "config", "--unset", "gpg.program");
  }
}

const signing = () => spawnSync("pgrep", ["-f", "sleep 319[12]"]).status === 0;

test("a commit that hangs is stopped, fails the task, and says why", async () => {
  await withHungSigning(async () => {
    const { done } = await run("implementer", "stuck", "write a.txt a\nsay Done.\\nOUTCOME: done");
    assert.deepEqual([done.exit_code, done.labels["churn.proofs"]], [1, "none"]);
    assert.deepEqual(taskStates("stuck"), ["failed"]);
    assert.deepEqual(proofs("stuck"), []);
    assert.match(events("stuck")[0].payload.error, /time limit/);
    assert.equal(signing(), false);
  });
});

test("a signalled wrapper still stops a commit that hangs", async () => {
  await withHungSigning(async () => {
    const { runDir, terminal } = started("implementer", "cut", "write a.txt a\nsay Done.\\nCOMMIT: fix: update work\\nOUTCOME: done");
    await until(() => existsSync(signingPid), "the signing");
    const [wrapper] = spawnSync("pgrep", ["-f", `main.ts attempt ${runDir}`], { encoding: "utf8" }).stdout.split("\n");
    // Without this, a wrapper that is not found would signal the test's own process group.
    assert.ok(wrapper);
    process.kill(Number(wrapper), "SIGHUP");
    process.kill(Number(wrapper), "SIGTERM");
    // A limit that passed before the signals would prove nothing.
    assert.ok(signing());
    await finished(terminal);
    assert.match(events("cut")[0].payload.error, /time limit/);
    assert.equal(signing(), false);
  });
});

test("the same event starts one attempt", async () => {
  const brief = join(root, "once.md");
  writeFileSync(brief, "# Once\n\nstub:\nsay Once.\\nOUTCOME: done\n");
  const args = ["start", "implementer", "--brief", brief, "--order", "once", "--event", "input:1"];
  const first = JSON.parse(churn(args).stdout);
  await finished(first.terminal);
  const again = churn(args);
  assert.equal(again.status, 0, again.stderr);
  assert.deepEqual(JSON.parse(again.stdout), first);
  assert.equal(rows("SELECT * FROM attempts WHERE order_id = 't/once'").length, 1);
  assert.equal(rows("SELECT * FROM tasks WHERE order_id = 't/once'").length, 1);
});

test("an attempt that cannot start is not_started, and its task waits for the next", async () => {
  const holder = await hc.run({ name: "held-implementer", cwd: root, labels: {}, command: { line: "exec sleep 60" }, env: {} });
  const brief = join(root, "held.md");
  writeFileSync(brief, "# Held\n\nstub:\nexit 0\n");
  const refused = churn(["start", "implementer", "--brief", brief, "--order", "held"]);
  assert.equal(refused.status, 1);
  assert.equal(attemptRow("held").result, "not_started");
  assert.match(attemptRow("held").summary, /name/);
  assert.deepEqual(taskStates("held"), ["waiting"]);

  await hc.kill(holder.address);
  await run("implementer", "held", "say Ran.\nexit 0");
  assert.equal(attemptRow("held").attempt_id, "held/implementer/2");
  assert.deepEqual(taskStates("held"), ["failed"]);
  assert.equal(events("held").length, 1);
});

test("reconcile ends an attempt whose wrapper was killed, once", async () => {
  const { runDir, terminal } = started("implementer", "killed", "sleep 60");
  await until(agentRunning(runDir), "the agent");
  assert.equal(churn(["reconcile"]).status, 0);
  assert.equal(attemptRow("killed").result, "running");
  assert.equal(roster().repos[0].running, 1);

  const [wrapper] = spawnSync("pgrep", ["-f", `main.ts attempt ${runDir}`], { encoding: "utf8" }).stdout.split("\n");
  const agents = processes(runDir).filter((pid) => pid !== wrapper);
  process.kill(Number(wrapper), "SIGKILL");
  try {
    await finished(terminal);
    assert.equal(churn(["reconcile"]).status, 0);
    assert.equal(attemptRow("killed").result, "lost");
    assert.equal(churn(["reconcile"]).status, 0);
    roster();
  } finally {
    // The agent has a group of its own, so it outlives a wrapper that is killed this way.
    for (const pid of agents) spawnSync("kill", ["-9", pid]);
  }
  assert.deepEqual(taskStates("killed"), ["failed"]);
  assert.deepEqual(events("killed").map((e) => e.payload.result), ["lost"]);
  // `churn start` made the order, so no foreman is woken for it.
  assert.equal(existsSync(join(PROJECT_STATE_DIR, "orders/killed/wake.log")), false);
});

/** Kills the wrapper first, so that it records nothing, and then the agent, which has a group of its own. */
function killAll(runDir: string) {
  const [wrapper] = spawnSync("pgrep", ["-f", `main.ts attempt ${runDir}`], { encoding: "utf8" }).stdout.split("\n");
  assert.ok(wrapper);
  const agents = processes(runDir).filter((pid) => pid !== wrapper);
  process.kill(Number(wrapper), "SIGKILL");
  for (const pid of agents) spawnSync("kill", ["-9", pid]);
}

/** Cleans up after a test that failed before it killed its processes. */
const stopAll = (runDir: string) => processes(runDir).forEach((pid) => spawnSync("kill", ["-9", pid]));

test("a short or exact-ID roster reconciles first", async () => {
  for (const [slug, args] of [["by-short", ["--short"]], ["by-id", ["--order", "t/by-id"]]] as const) {
    const { runDir, terminal } = started("implementer", slug, "sleep 60");
    try {
      await until(agentRunning(runDir), "the agent");
      killAll(runDir);
      await finished(terminal);
    } finally {
      stopAll(runDir);
    }
    const result = churn(["roster", "--json", ...args]);
    assert.equal(result.status, 0, result.stderr);
    const shown = JSON.parse(result.stdout);
    const record = shown.repos ? shown.repos[0].orders.find((order: any) => order.slug === slug) : shown;
    assert.equal(record.tasks.at(-1).attempts.at(-1).result, "lost");
    assert.equal(attemptRow(slug).result, "lost");
    assert.deepEqual(taskStates(slug), ["failed"]);
  }
});

/** A database of its own with one work order, and a second connection to it. */
function twoConnections(name: string) {
  const path = join(root, `${name}.sqlite`);
  const db = openDb(path);
  const { orderId } = createOrder(db, {
    factory: "t", repo: "/repo", slug: name, title: name, goal: "g", direct: true, definitionHash: "h",
  });
  return { path, db, orderId, other: new DatabaseSync(path) };
}

test("the roster and the floor are read beside another connection's writer reservation", () => {
  const { path, db, orderId, other } = twoConnections("reserved");
  const reader = openDbForReading(path);
  try {
    other.exec("BEGIN IMMEDIATE");
    const found = rosterRows(db);
    assert.deepEqual(found.map((order) => order.order_id), [orderId]);
    const shown = shownRoster(found);
    const short = rosterView(shown, { short: true }) as ReturnType<typeof shownRoster>;
    assert.deepEqual(short.repos.flatMap((repo) => repo.orders).map((order: any) => order.order), [orderId]);
    assert.equal((rosterView(shown, { order: orderId }) as any).order, orderId);
    assert.deepEqual(readSnapshot(reader, () => rosterRows(reader)), found);
    assert.equal(other.isTransaction, true);
    other.exec("ROLLBACK");
  } finally {
    reader.close();
    other.close();
    db.close();
  }
});

test("roster rows keep one snapshot", () => {
  const { path, db, other } = twoConnections("snapshot");
  const reader = openDbForReading(path);
  try {
    const before = readSnapshot(reader, () => {
      const first = rosterRows(reader);
      other.exec("UPDATE orders SET title = 'changed'");
      assert.deepEqual(rosterRows(reader), first);
      return first;
    });
    assert.notDeepEqual(rosterRows(reader), before);
  } finally {
    reader.close();
    other.close();
    db.close();
  }
});

test("opening a current database writes nothing", () => {
  const { path, db, other } = twoConnections("current");
  try {
    const version = () => other.prepare("PRAGMA data_version").get()!.data_version;
    const before = version();
    openDb(path).close();
    assert.equal(version(), before);
  } finally {
    other.close();
    db.close();
  }
});

test("opening waits for a writer, and then refuses", () => {
  const { path, db, other } = twoConnections("held");
  try {
    other.exec("BEGIN IMMEDIATE");
    assert.throws(() => openDb(path), { errcode: 5 });
    other.exec("ROLLBACK");
    openDb(path).close();
  } finally {
    other.close();
    db.close();
  }
});

test("reconcile ends an attempt lost at a startup prompt as not started, once, and a late wrapper adds nothing", async () => {
  const { runDir, terminal } = started("implementer", "signin", "status blocked:kind=auth\nsleep 60");
  try {
    await until(() => attemptRow("signin").summary, "the prompt to be noted");
    assert.deepEqual(
      [attemptRow("signin").result, attemptRow("signin").summary],
      ["running", "the agent stopped at a startup prompt (auth) before its first turn"],
    );
    killAll(runDir);
    await finished(terminal);
  } finally {
    stopAll(runDir);
  }
  const state = () => [
    attemptRow("signin"),
    taskStates("signin"),
    rows("SELECT state, reason FROM orders WHERE order_id = 't/signin'"),
    proofs("signin"),
    events("signin"),
    rows("SELECT * FROM outbox ORDER BY seq"),
  ];
  assert.equal(churn(["reconcile"]).status, 0);

  const { result, summary } = attemptRow("signin");
  assert.equal(result, "not_started");
  assert.equal(summary, "the agent stopped at a startup prompt (auth) before its first turn");
  assert.deepEqual(taskStates("signin"), ["waiting"]);
  assert.deepEqual(rows("SELECT state, reason FROM orders WHERE order_id = 't/signin'"), [{ state: "blocked", reason: summary }]);
  assert.deepEqual(proofs("signin"), []);
  assert.deepEqual(events("signin").filter((e) => e.kind === "attempt_ended"), []);

  const settled = state();
  assert.equal(churn(["reconcile"]).status, 0);
  assert.deepEqual(state(), settled);

  // The wrapper again, with an agent that leaves an outcome, as if the first had only been late.
  const record = json(runDir, "attempt.json");
  const said = { type: "assistant", message: { id: "late", content: [{ type: "text", text: "Late.\nOUTCOME: done" }] } };
  const script = `require("node:fs").appendFileSync(${JSON.stringify(record.transcriptPath)}, ${JSON.stringify(`${JSON.stringify(said)}\n`)})`;
  writeFileSync(join(runDir, "attempt.json"), JSON.stringify({ ...record, argv: [process.execPath, "-e", script] }));
  const late = churn(["attempt", runDir]);
  assert.equal(late.status, 1, late.stderr);
  assert.match(readFileSync(record.transcriptPath, "utf8"), /OUTCOME: done/);
  assert.equal(existsSync(join(runDir, "attempt-result.json")), false);
  assert.deepEqual(state(), settled);
});

test("a closure before a turn is stored before the agent has ended, for reconcile", async () => {
  const { runDir, terminal } = started("implementer", "shutting", "sleep 60");
  try {
    await until(agentRunning(runDir), "the agent");
    const [wrapper] = spawnSync("pgrep", ["-f", `main.ts attempt ${runDir}`], { encoding: "utf8" }).stdout.split("\n");
    // A stopped agent takes no SIGTERM, so the wrapper is still waiting for it when it dies.
    for (const pid of processes(runDir)) if (pid !== wrapper) process.kill(Number(pid), "SIGSTOP");
    process.kill(Number(wrapper), "SIGHUP");
    await until(() => attemptRow("shutting").summary, "the closure to be noted");
    killAll(runDir);
    await finished(terminal);
  } finally {
    stopAll(runDir);
  }
  assert.equal(churn(["reconcile"]).status, 0);
  assert.deepEqual(
    [attemptRow("shutting").result, attemptRow("shutting").summary],
    ["not_started", "the terminal was closed before the agent began a turn"],
  );
  assert.deepEqual(taskStates("shutting"), ["waiting"]);
});

test("an attempt lost after its work began is lost and counted", async () => {
  const release = join(root, "resumed.release");
  const script = `status blocked:kind=auth\nwait ${release}\nstatus working\nsleep 60`;
  const { runDir, terminal } = started("implementer", "resumed", script);
  try {
    await until(() => attemptRow("resumed").summary, "the prompt to be noted");
    writeFileSync(release, "");
    await until(() => attemptRow("resumed").summary === null, "the note to be taken back");
    killAll(runDir);
    await finished(terminal);
  } finally {
    stopAll(runDir);
  }
  assert.equal(churn(["reconcile"]).status, 0);
  assert.deepEqual([attemptRow("resumed").result, attemptRow("resumed").summary], ["lost", null]);
  assert.deepEqual(taskStates("resumed"), ["failed"]);
  assert.deepEqual(events("resumed").map((e) => e.payload.result), ["lost"]);
});

test("reconcile fails the task of a reported attempt whose wrapper died, once", async () => {
  const { runDir, terminal } = started("implementer", "unproved", "sleep 60");
  await until(agentRunning(runDir), "the agent");
  const [wrapper] = spawnSync("pgrep", ["-f", `main.ts attempt ${runDir}`], { encoding: "utf8" }).stdout.split("\n");
  const agents = processes(runDir).filter((pid) => pid !== wrapper);
  process.kill(Number(wrapper), "SIGKILL");
  for (const pid of agents) spawnSync("kill", ["-9", pid]);
  await finished(terminal);
  // What the wrapper has written when it dies between the report and the commit.
  const db = new DatabaseSync(join(PROJECT_STATE_DIR, "churn.sqlite"), { timeout: 5_000 });
  db.exec(`UPDATE attempts SET result = 'reported', outcome = 'done', summary = 'Did it.', ended_at = started_at
    WHERE attempt_id = 'unproved/implementer/1'`);
  db.close();

  const state = () => [attemptRow("unproved"), taskStates("unproved"), events("unproved")];
  assert.equal(churn(["reconcile"]).status, 0);
  const { result, outcome, summary } = attemptRow("unproved");
  assert.deepEqual([result, outcome, summary], ["reported", "done", "Did it."]);
  assert.deepEqual(taskStates("unproved"), ["failed"]);
  assert.deepEqual(events("unproved").map((e) => [e.event_id, e.payload.result]), [
    ["ended:unproved/implementer/1", "reported"],
  ]);
  const settled = state();
  assert.equal(churn(["reconcile"]).status, 0);
  assert.deepEqual(state(), settled);
});

test("two work orders at once both end with their rows", async () => {
  const orders = ["left", "right"];
  const release = join(root, "both.release");
  let addresses;
  try {
    addresses = await Promise.all(
      orders.map(async (order) => {
        const brief = join(root, `${order}.md`);
        writeFileSync(brief, `# ${order}\n\nstub:\nwrite ${order} x\nwait ${release}\nsay Done.\\nCOMMIT: fix: update work\\nOUTCOME: done\n`);
        const child = spawn(process.execPath, [cli, "start", "implementer", "--brief", brief, "--order", order], { cwd: repo });
        let out = "";
        let error = "";
        child.stdout.on("data", (chunk) => (out += chunk));
        child.stderr.on("data", (chunk) => (error += chunk));
        const [status] = await once(child, "close");
        assert.equal(status, 0, error);
        return JSON.parse(out).terminal;
      }),
    );
  } finally {
    writeFileSync(release, "");
  }
  const results = await Promise.all(addresses.map((address) => finished(address)));
  for (const [i, order] of orders.entries()) {
    assert.equal(results[i]!.exit_code, 0, await hc.read(results[i]!.address, 50));
    assert.deepEqual(taskStates(order), ["passed"]);
    assert.equal(proofs(order).length, 2);
    assert.equal(events(order).length, 1);
  }
});

test("a database of another program is refused and left unchanged", () => {
  const path = join(root, "theirs.sqlite");
  const theirs = new DatabaseSync(path);
  theirs.exec("CREATE TABLE tasks (name TEXT)");
  theirs.close();
  const before = readFileSync(path);

  assert.throws(() => openDb(path), { message: `${path} is not a factory database` });
  assert.deepEqual(readFileSync(path), before);
});

test("a file at schema version 0 is brought to the current version, also by many at once", async () => {
  const path = join(root, "old.sqlite");
  const old = new DatabaseSync(path);
  old.exec("CREATE TABLE schema_version (version INTEGER NOT NULL); INSERT INTO schema_version VALUES (0)");
  old.close();
  openDb(path).close();
  const db = openDb(path);
  assert.deepEqual({ ...db.prepare("SELECT version FROM schema_version").get() }, { version: migrations.length });
  assert.equal(db.prepare("SELECT name FROM sqlite_schema WHERE name = 'proofs'").all().length, 1);
  db.close();

  const module = JSON.stringify(new URL("../../src/db.ts", import.meta.url).href);
  const fresh = JSON.stringify(join(root, "raced.sqlite"));
  const openers = Array.from({ length: 12 }, () =>
    spawn(process.execPath, ["--input-type=module", "-e", `(await import(${module})).openDb(${fresh}).close()`], {
      stdio: "inherit",
    }),
  );
  const statuses = await Promise.all(openers.map(async (child) => (await once(child, "exit"))[0]));
  assert.deepEqual(statuses, Array(12).fill(0));
});

test("a file at schema version 3 keeps its events and decisions, and takes a failed merge", () => {
  const path = join(root, "three.sqlite");
  const old = new DatabaseSync(path);
  for (const migration of migrations.slice(0, 3)) old.exec(migration);
  old.exec(`CREATE TABLE schema_version (version INTEGER NOT NULL); INSERT INTO schema_version VALUES (3);
    INSERT INTO orders (order_id, factory, repo, slug, title, goal, state, branch, definition_hash, created_at, updated_at)
      VALUES ('t/o', 't', '/repo', 'o', 'o', 'g', 'open', 'churn/o', 'h', 'at', 'at');
    INSERT INTO events (rowid, event_id, order_id, kind, payload, created_at)
      VALUES (7, 'b', 't/o', 'input', '{}', 'at'), (3, 'a', 't/o', 'attempt_ended', '{}', 'at');
    INSERT INTO decisions (rowid, event_id, tool, args, result, is_error, at)
      VALUES (9, 'b', 'second', '{}', '', 0, 'at'), (2, 'a', 'first', '{}', '', 0, 'at');`);
  old.close();

  const db = openDb(path);
  const all = (sql: string) => db.prepare(sql).all().map((row) => ({ ...row }));
  assert.deepEqual(all("SELECT rowid, event_id FROM events ORDER BY rowid"), [{ rowid: 3, event_id: "a" }, { rowid: 7, event_id: "b" }]);
  assert.deepEqual(all("SELECT rowid, tool FROM decisions ORDER BY rowid"), [{ rowid: 2, tool: "first" }, { rowid: 9, tool: "second" }]);
  const insert = db.prepare("INSERT INTO events (event_id, order_id, kind, payload, created_at) VALUES (?, 't/o', ?, '{}', 'at')");
  insert.run("c", "merge_failed");
  assert.throws(() => insert.run("d", "other"), /CHECK constraint failed/);
  assert.throws(() => db.exec(`INSERT INTO decisions (event_id, model, tool, args, result, is_error, at, voided)
    VALUES ('none', NULL, 't', '{}', '', 0, 'at', 0)`), /FOREIGN KEY/);
  assert.deepEqual(all("PRAGMA foreign_key_check"), []);
  db.close();
});

test("a file at schema version 13 keeps the newest foreman's merge of an order", () => {
  const path = join(root, "thirteen.sqlite");
  const old = new DatabaseSync(path);
  for (const migration of migrations.slice(0, 13)) old.exec(migration);
  old.exec(`CREATE TABLE schema_version (version INTEGER NOT NULL); INSERT INTO schema_version VALUES (13);
    INSERT INTO orders (order_id, factory, repo, slug, title, goal, state, branch, definition_hash, created_at, updated_at)
      VALUES ('t/o', 't', '/repo', 'o', 'o', 'g', 'open', 'churn/o', 'h', 'at', 'at');
    INSERT INTO foreman_merges (pid, order_id, asked_at, doing)
      VALUES (1, 't/o', '2026-01-02', 'checking'), (2, 't/o', '2026-01-01', 'waiting');`);
  old.close();

  const db = openDb(path);
  const merges = db.prepare("SELECT order_id, pid, asked_at, doing, asked_by, started, restarted FROM merges").all();
  assert.deepEqual(merges.map((row) => ({ ...row })), [
    { order_id: "t/o", pid: 1, asked_at: "2026-01-02", doing: "checking", asked_by: "foreman", started: null, restarted: 0 },
  ]);
  db.close();
});

/** The rows with only the columns of `like`, so a column that a later migration adds changes nothing. */
const pick = (from: Record<string, unknown>[], like: object) =>
  from.map((row) => Object.fromEntries(Object.keys(like).map((column) => [column, row[column]])));

test("a file at schema version 4 keeps its rows", () => {
  const path = join(root, "four.sqlite");
  const old = new DatabaseSync(path);
  for (const migration of migrations.slice(0, 4)) old.exec(migration);
  old.exec(`CREATE TABLE schema_version (version INTEGER NOT NULL); INSERT INTO schema_version VALUES (4);
    INSERT INTO orders (order_id, factory, repo, slug, title, goal, state, branch, definition_hash, created_at, updated_at)
      VALUES ('t/o', 't', '/repo', 'o', 'o', 'g', 'open', 'churn/o', 'h', 'at', 'at');
    INSERT INTO tasks (task_id, order_id, n, role, brief, state, checks, created_at, updated_at)
      VALUES ('t/o#1', 't/o', 1, 'implementer', 'b', 'passed', '[]', 'at', 'at');
    INSERT INTO attempts (attempt_id, order_id, task_id, starter_pid, run_dir, result, minutes, started_at)
      VALUES ('o/implementer/1', 't/o', 't/o#1', 1, '/run', 'reported', 5, 'at');
    INSERT INTO events (event_id, order_id, kind, payload, created_at) VALUES ('a', 't/o', 'input', '{}', 'at');
    INSERT INTO decisions (event_id, tool, args, result, is_error, at) VALUES ('a', 'block', '{}', '', 0, 'at');`);
  const rowsOf = (from: DatabaseSync) =>
    ["orders", "tasks", "attempts", "events", "decisions"].map((table) =>
      from.prepare(`SELECT * FROM ${table}`).all().map((row) => ({ ...row })),
    );
  const before = rowsOf(old);
  old.close();
  // What the orders, the tasks and the attempts gain.
  const added = [
    {
      owner_released: 0, kind: null, need: null, files: null, lead_pid: null, owner_action: null, lead_wait_cancelled: 0,
      home_commit: null, landed_home_commit: null, block_cause: null, lane: null,
    },
    { retired_by: null, retired_at: null, retired_reason: null, stage: null },
    { reviewed_change: null, stopped_by: null, group_pid: null, group_started: null, queued_at: null, allowance: null, direct: null, session_id: null, resumed: null, input_tokens: null, cache_read_tokens: null, cache_creation_tokens: null, output_tokens: null, refused_calls: null, home_commit: null, launched_at: null, end_reason: null, model: null, model_calls: null, cache_creation_5m_tokens: null, cache_creation_1h_tokens: null, tokens_lower_bound: null, model_parts: null, harness: null, model_source: null },
  ];

  const db = openDb(path);
  const after = rowsOf(db);
  before.forEach((old, n) => assert.deepEqual(pick(after[n]!, old[0]!), old));
  added.forEach((columns, n) => assert.deepEqual(pick(after[n]!, columns), before[n]!.map(() => columns)));
  assert.deepEqual(db.prepare("SELECT * FROM queued_starts").all(), []);
  db.close();
});
