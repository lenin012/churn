import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { claimAttempt, type Claimed, fileProof, hasPassingProof, openDb, recordProof, unstartedAttempt } from "../src/db.ts";
import { finished, git, hc, json, makeRepo, repo, root, PROJECT_STATE_DIR, sf, started, worker } from "./env.ts";

const stage = (name: string, role: string, checks: string) => `    ${name}:
      worker: ${role}
      prompt: Do the work.
      x-sf: { checks: [${checks}] }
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
x-sf:
  id: t
  account: personal
  merge:
    target: main
  checks:
    counted: { run: "echo counted $(git branch --show-current) >> ${root}/ran && echo counted ok" }
    seen: { run: "echo key=\${AGENT_KEY-unset} worker=\${SF_WORKER-unset} attempt=\${SF_ATTEMPT-unset}" }
    failing: { run: "echo failing $(git branch --show-current) >> ${root}/ran; exit 1" }
blueprint:
  worker: foreman
  start:
    to: work
  stages:
${stage("work", "implementer", "counted, seen")}${stage("retry", "retrier", "failing, counted")}`,
  ".factory/workers/foreman/worker.md": worker("foreman"),
  ".factory/workers/implementer/worker.md": worker("implement"),
  ".factory/workers/retrier/worker.md": worker("custom"),
});
// The agent gets a key that the checks must not get.
writeFileSync(
  join(process.env.SF_CONFIG_DIR!, "config.yaml"),
  "accounts:\n  personal: { secretEnv: { AGENT_KEY: key } }\nsecrets:\n  key: { command: [echo, shh] }\n",
);

function proofs(order: string): any[] {
  const db = new DatabaseSync(join(PROJECT_STATE_DIR, "sf.sqlite"), { readOnly: true, timeout: 5_000 });
  try {
    return db.prepare("SELECT * FROM proofs WHERE order_id = ? ORDER BY rowid").all(`t/${order}`).map((row) => ({ ...row }));
  } finally {
    db.close();
  }
}

/** How often a check that counts itself ran for an order. */
const runs = (check: string, order: string) =>
  readFileSync(join(root, "ran"), "utf8").split("\n").filter((line) => line === `${check} sf/${order}`).length;

const sha256 = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");

/** Runs an attempt of a stub worker that reports done, and waits for its wrapper to end. */
async function run(role: string, order: string, script: string) {
  const attempt = started(role, order, `${script}\nsay Done.\\nOUTCOME: done`);
  return { ...attempt, done: await finished(attempt.terminal) };
}

/** The `sf check` of the worker of an attempt, called directly. */
const check = (runDir: string, ...names: string[]) =>
  sf(["check", ...names], { SF_WORKER: "1", SF_ATTEMPT: runDir, SF_CHECK_ENV: JSON.stringify(process.env) });

test("a worker's pass is the proof, and no check runs twice", async () => {
  const { done, terminal, runDir } = await run("implementer", "once", "write a.txt a\nsf check");
  assert.equal(done.labels["sf.proofs"], "passed", await hc.read(terminal, 50));
  assert.equal(runs("counted", "once"), 1);

  const head = git(repo, "rev-parse", "sf/once");
  const logs = join(runDir, "checks", git(repo, "rev-parse", "sf/once^{tree}").slice(0, 7));
  assert.deepEqual(proofs("once").map((p) => [p.name, p.commit_sha, p.passed, p.log_path]), [
    ["counted", head, 1, join(logs, "counted.log")],
    ["seen", head, 1, join(logs, "seen.log")],
  ]);
  // The worker's run got neither the agent's key nor its marks.
  assert.equal(readFileSync(join(logs, "seen.log"), "utf8"), "key=unset worker=unset attempt=unset\n");
  assert.ok(!existsSync(join(runDir, "checks/seen.log")));
});

test("changed files are checked again, and each pass keeps its log", async () => {
  await run("implementer", "changed", "write a.txt a\nsf check\nwrite a.txt b\nsf check");
  assert.equal(runs("counted", "changed"), 2);
  const [proof] = proofs("changed");
  assert.equal(proof.output_sha256, sha256(proof.log_path));
});

test("a failing check runs again each time", async () => {
  const { done } = await run("retrier", "retried", "write a.txt a\nsf check\nsf check");
  assert.equal(done.labels["sf.proofs"], "failed");
  assert.deepEqual([runs("failing", "retried"), runs("counted", "retried")], [3, 1]);
});

test("`sf check` runs the named check, fails with it, and leaves the index alone", async () => {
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
  assert.match(all.stdout, /^failing failed, log .*failing\.log\nnot run: counted\n$/);

  const unknown = check(runDir, "x");
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /unknown check "x"; the checks of this task are: failing, counted/);
});

test("`sf check` runs in order, stops at a failure or timeout, and shows the end of its log", async () => {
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
  const tail = [...Array.from({ length: 19 }, (_, i) => String(i + 6)), "0".repeat(200)];
  assert.deepEqual(lines.slice(2), [...tail, "not run: third, fourth", ""]);
  const log = readFileSync(lines[1]!.split(", log ")[1]!, "utf8");
  assert.equal(log, `${Array.from({ length: 24 }, (_, i) => i + 1).join("\n")}\n${"0".repeat(300)}\n`);

  const slow = withChecks(["slow", "sleep 30", 0.01], ["after", "true"]);
  assert.equal(slow.status, 1, slow.stderr);
  assert.match(slow.stdout, /^slow timed out, log .*slow\.log\nnot run: after\n$/);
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

test("`sf check` works only inside an attempt, and a worker may run nothing else", () => {
  const outside = sf(["check"]);
  assert.equal(outside.status, 1);
  assert.match(outside.stderr, /works only inside an attempt/);

  const roster = sf(["roster", "--json"], { SF_WORKER: "1" });
  assert.equal(roster.status, 1);
  assert.match(roster.stderr, /a worker may run no sf command but `sf check`/);
});
