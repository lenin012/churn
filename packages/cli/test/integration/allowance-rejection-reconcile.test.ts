// A confirmed rejection whose wrapper was killed (ADR 0060): a stand-in `claude` outlives it, `churn reconcile` stops the
// agent and settles the attempt, and the stand-in foreman talks to a fake model.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import type { AllowanceHold } from "@churn/contracts";
import {
  finished, HOME, json, makeRepo, PROJECT_STATE_DIR, repo, root, CHURN_CONFIG_DIR, CHURN_STATE_DIR, churn, terminals,
  TEST_LIMIT_MS, until, worker,
} from "../env.ts";
import { statePaths } from "@churn/journal";
import { claimAttempt, openDb, setTerminal } from "../../src/db.ts";
import { fakeModel } from "../fake.ts";
import { foremanFactory } from "../foreman-factory.ts";
import { drained, exited, waking } from "../wait-state.ts";

const resetSeconds = Math.floor(Date.now() / 1000) + 3600;
const resetsAt = new Date(resetSeconds * 1000).toISOString();
const usage = { input_tokens: 1, cache_read_input_tokens: 2, cache_creation_input_tokens: 3, output_tokens: 4 };
const working = `${JSON.stringify({
  type: "assistant",
  timestamp: new Date().toISOString(),
  message: { id: "w", content: [{ type: "text", text: "Working." }], usage },
})}\n`;
const counted = { input_tokens: 1, cache_read_tokens: 2, cache_creation_tokens: 3, output_tokens: 4, refused_calls: 0 };
const countsOf = (attempt: any) => Object.fromEntries(Object.keys(counted).map((column) => [column, attempt[column]]));
const record = (quota: object) =>
  `${working}${JSON.stringify({
    type: "assistant",
    timestamp: new Date().toISOString(),
    isApiErrorMessage: true,
    message: { id: "e", content: [{ type: "text", text: "You have hit your limit." }] },
    ...quota,
  })}\n`;

const files = foremanFactory();
files[".factory/workers/implementer/worker.md"] = worker("custom", "harness:\n  type: claude-code\n  model: sonnet\n");
makeRepo(files);
writeFileSync(join(HOME!, ".claude.json"), JSON.stringify({ projects: { [repo]: { hasTrustDialogAccepted: true } } }));
const bin = join(root, "bin");
mkdirSync(bin);
writeFileSync(
  join(CHURN_CONFIG_DIR!, "config.yaml"),
  `accounts:\n  personal: { env: { PATH: ${JSON.stringify(`${bin}:${process.env.PATH}`)} } }\n`,
);
const said = join(root, "said");
const pidFile = join(root, "agent.pid");
// The usage probe fails, so that only the cached reading counts. The agent lets go of the terminal and stays.
writeFileSync(
  join(bin, "claude"),
  `#!${process.execPath}
const fs = require("fs"), path = require("path");
const argv = process.argv.slice(2);
if (argv[0] === "-p") process.exit(1);
process.on("SIGHUP", () => {});
fs.appendFileSync(${JSON.stringify(join(root, "launches"))}, "launched\\n");
const dir = path.join(process.env.HOME, ".claude/projects", process.cwd().replace(/[^a-zA-Z0-9]/g, "-"));
fs.mkdirSync(dir, { recursive: true });
const session = argv[argv.indexOf("--session-id") + 1];
fs.writeFileSync(path.join(dir, session + ".jsonl"), fs.readFileSync(${JSON.stringify(said)}));
fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
for (const fd of [0, 1, 2]) fs.closeSync(fd);
setInterval(() => {}, 1000);
`,
);
chmodSync(join(bin, "claude"), 0o755);
const model = await fakeModel(CHURN_STATE_DIR!, HOME!);
const options = { timeout: TEST_LIMIT_MS };

/** A hold of another window, which a rejection must leave. */
const other: AllowanceHold = { window: "weekly_scoped", model: "Opus", since: new Date().toISOString(), until: resetsAt };
const allowanceFile = join(CHURN_STATE_DIR!, "allowance.json");
/** A fresh and open reading, so that nothing but a hold keeps a worker from starting. */
function openAllowance() {
  const readAt = new Date().toISOString();
  const windows = ["session", "weekly_all"].map((window) => ({ window, model: null, usedPercent: 10, resetsAt }));
  const account = { probe: { startedAt: readAt, endedAt: readAt }, reading: { readAt, windows }, holds: [other] };
  mkdirSync(CHURN_STATE_DIR!, { recursive: true });
  writeFileSync(allowanceFile, JSON.stringify({ version: 1, claude: { personal: account } }));
}
const holds = () =>
  (JSON.parse(readFileSync(allowanceFile, "utf8")).claude.personal.holds as AllowanceHold[]).map(
    ({ since: _, ...hold }) => hold,
  );
const { since: _, ...otherHold } = other;

function project(sql: string, ...values: string[]): any[] {
  const db = new DatabaseSync(join(PROJECT_STATE_DIR, "churn.sqlite"), { timeout: 5_000 });
  try {
    return db.prepare(sql).all(...values).map((row) => ({ ...row }));
  } finally {
    db.close();
  }
}
const queued = (slug: string) => project("SELECT * FROM queued_starts WHERE order_id = ?", `t/${slug}`);
const attemptsOf = (slug: string) => project("SELECT * FROM attempts WHERE order_id = ? ORDER BY rowid", `t/${slug}`);
const launches = () => (existsSync(join(root, "launches")) ? readFileSync(join(root, "launches"), "utf8") : "");
const runs = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Hands an order to the foreman, whose agent writes this transcript, and kills the wrapper of its attempt. */
async function lostWrapper(slug: string, transcript: string) {
  openAllowance();
  rmSync(pidFile, { force: true });
  writeFileSync(said, transcript);
  model.scripts[slug] = (prompt) =>
    prompt.includes("a new work order")
      ? [["add_task", { role: "implementer", brief: "Do it." }], ["start_attempt", { task: 1 }]]
      : [];
  const goal = join(root, `${slug}.goal`);
  writeFileSync(goal, `The goal of ${slug}.\n`);
  const ordered = churn(["order", "--title", slug, "--goal-file", goal, "--direct"]);
  assert.equal(ordered.status, 0, ordered.stderr);
  await until(() => existsSync(pidFile) && readFileSync(pidFile, "utf8") && !waking(`t/${slug}`), `the agent of ${slug}`);
  const agent = Number(readFileSync(pidFile, "utf8"));
  const [{ run_dir: runDir }] = attemptsOf(slug);
  const wrapper = spawnSync("pgrep", ["-f", `main.ts attempt ${runDir}`], { encoding: "utf8" }).stdout.trim();
  process.kill(Number(wrapper), "SIGKILL");
  await exited([Number(wrapper)]);
  const [terminal] = (await terminals()).filter((t) => t.labels["churn.order"] === slug);
  await finished(terminal!.address);
  assert.ok(runs(agent));
  return { agent, runDir: runDir as string };
}

function reconcile() {
  const result = churn(["reconcile"]);
  assert.equal(result.status, 0, result.stderr);
}

test("an uncertain ending of a lost wrapper is charged and wakes the foreman", options, async () => {
  const { agent } = await lostWrapper("unsure", record({ error: "rate_limit" }));
  try {
    reconcile();
    await until(() => model.prompts.unsure!.length === 2 && !waking("t/unsure"), "the foreman to hear of the lost attempt");

    const [attempt] = attemptsOf("unsure");
    assert.equal(attempt.result, "lost");
    assert.equal(attempt.allowance, null);
    assert.deepEqual(countsOf(attempt), counted);
    assert.deepEqual(queued("unsure"), []);
    assert.deepEqual(holds(), [otherHold]);
  } finally {
    if (runs(agent)) process.kill(agent, "SIGKILL");
  }
});

/** An attempt that lost its wrapper after a rejection, with these fields added to its launch record. */
function lostAttempt(slug: string, fields: { harness?: string; gateway?: boolean }) {
  const db = openDb(statePaths(process.env, "t").db);
  const runDir = join(PROJECT_STATE_DIR, `orders/${slug}/attempts/implementer-1`);
  const claim = claimAttempt(db, {
    factory: "t", repo, slug, title: slug, goal: "g", definitionHash: "h", role: "implementer",
    checks: [], minutes: 5, lastRunDir: 0, runDir: () => runDir,
  });
  assert.ok("attemptId" in claim);
  setTerminal(db, claim.attemptId, "gone");
  db.close();
  mkdirSync(runDir, { recursive: true });
  const transcriptPath = join(runDir, "transcript.jsonl");
  const quota = { quotaLimits: { status: "rejected", rateLimitType: "five_hour", resetsAt: resetSeconds } };
  writeFileSync(transcriptPath, record(quota));
  writeFileSync(join(runDir, "attempt.json"), JSON.stringify({
    id: claim.attemptId, role: "implementer", account: "personal", repo, worktree: repo, transcriptPath, ...fields,
  }));
}

test("a lost gateway attempt is charged, and its error holds no window", { timeout: TEST_LIMIT_MS }, async () => {
  openAllowance();
  lostAttempt("gateway", { harness: "claude-code", gateway: true });

  reconcile();

  const [attempt] = attemptsOf("gateway");
  assert.equal(attempt.result, "lost");
  assert.equal(attempt.allowance, null);
  assert.deepEqual(holds(), [otherHold]);
  // A wake that reconcile started may not be at its lock yet.
  await drained("main.ts wake-run t/gateway$");
});

test("a lost attempt is read by its recorded harness, whatever its role is declared as", options, async () => {
  openAllowance();
  lostAttempt("unrecorded", {});
  lostAttempt("unreadable", { harness: "other" });

  reconcile();

  const [unrecorded] = attemptsOf("unrecorded");
  assert.equal(unrecorded.result, "lost");
  assert.equal(unrecorded.allowance, null);
  assert.equal(unrecorded.harness, null);
  assert.deepEqual(countsOf(unrecorded), counted);
  const [unreadable] = attemptsOf("unreadable");
  assert.equal(unreadable.result, "lost");
  assert.deepEqual(
    [unreadable.input_tokens, unreadable.cache_read_tokens, unreadable.cache_creation_tokens, unreadable.output_tokens],
    [null, null, null, null],
  );
  assert.deepEqual(holds(), [otherHold]);
  for (const slug of ["unrecorded", "unreadable"]) await drained(`main.ts wake-run t/${slug}$`);
});

test("reconcile stops the agent of a lost wrapper and settles its rejection once", options, async () => {
  const before = launches();
  const quota = { quotaLimits: { status: "rejected", rateLimitType: "five_hour", resetsAt: resetSeconds } };
  const { agent, runDir } = await lostWrapper("limited", record(quota));
  reconcile();
  await until(() => !runs(agent), "the agent to end");
  reconcile();

  const attempts = attemptsOf("limited");
  assert.equal(attempts.length, 1);
  assert.equal(attempts[0].result, "lost");
  assert.deepEqual(countsOf(attempts[0]), counted);
  assert.deepEqual(JSON.parse(attempts[0].allowance), { window: "session", resetsAt });
  const result = json(runDir, "attempt-result.json");
  assert.equal(result.result, "lost");
  assert.deepEqual(result.denied, []);
  assert.deepEqual(result.allowance, { window: "session", resetsAt });
  assert.deepEqual(holds(), [otherHold, { window: "session", model: null, until: resetsAt }]);
  assert.deepEqual(queued("limited").map((start) => start.event_id), [`ended:${attempts[0].attempt_id}`]);
  assert.equal(launches(), `${before}launched\n`);
  assert.equal(model.prompts.limited!.length, 1);
});
