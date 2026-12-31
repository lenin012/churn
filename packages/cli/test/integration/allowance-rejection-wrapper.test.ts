// A confirmed rejection from the wrapper's exit to the queue (ADR 0060): a stand-in `claude` ends on the limit while the
// cached reading of the allowance is fresh and open, and the stand-in foreman talks to a fake model.
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import type { AllowanceHold } from "@churn/contracts";
import { openDb, orderHistory } from "../../src/db.ts";
import { confirmedRejection } from "../../src/rejection.ts";
import type { AttemptRecord } from "../../src/start.ts";
import {
  finished, HOME, json, makeRepo, PROJECT_STATE_DIR, repo, root, CHURN_CONFIG_DIR, CHURN_STATE_DIR, churn, started, terminals,
  TEST_LIMIT_MS, until, worker,
} from "../env.ts";
import { fakeModel } from "../fake.ts";
import { codexHome, fake, installFakeCodex } from "../fake-codex.ts";
import { foremanFactory } from "../foreman-factory.ts";
import { waking } from "../wait-state.ts";

const resetSeconds = Math.floor(Date.now() / 1000) + 3600;
const resetsAt = new Date(resetSeconds * 1000).toISOString();
/** The last record of a session that the five-hour limit rejected. */
const rejected = JSON.stringify({
  type: "assistant",
  timestamp: new Date().toISOString(),
  isApiErrorMessage: true,
  message: { id: "e", content: [{ type: "text", text: "You have hit your limit." }] },
  quotaLimits: { status: "rejected", rateLimitType: "five_hour", resetsAt: resetSeconds },
});

const files = foremanFactory();
files[".factory/workers/implementer/worker.md"] = worker("custom", "harness:\n  type: claude-code\n  model: sonnet\nx-churn:\n  promptCacheTtl: 5m\n");
files[".factory/workers/stubbed/worker.md"] = worker("custom");
files[".factory/workers/sol/worker.md"] = worker("spec", "harness:\n  type: codex\n  model: gpt-6.2-sol\n");
makeRepo(files);
writeFileSync(join(HOME!, ".claude.json"), JSON.stringify({ projects: { [repo]: { hasTrustDialogAccepted: true } } }));
const bin = join(root, "bin");
mkdirSync(bin);
installFakeCodex();
writeFileSync(fake("go"), "");
const path = `${bin}:${dirname(fake("codex"))}:${process.env.PATH}`;
writeFileSync(
  join(CHURN_CONFIG_DIR!, "config.yaml"),
  `accounts:\n  personal: { env: { PATH: ${JSON.stringify(path)}, CODEX_HOME: ${codexHome}, CLAUDE_CODE_PROMPT_CACHE_TTL: 1h } }\n`,
);
// The usage probe fails, so that only the cached reading counts.
writeFileSync(
  join(bin, "claude"),
  `#!${process.execPath}
const fs = require("fs"), path = require("path");
const argv = process.argv.slice(2);
if (argv[0] === "-p") process.exit(1);
const cache = ["FORCE_PROMPT_CACHING_5M", "CLAUDE_CODE_PROMPT_CACHE_TTL", "CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL", "ENABLE_PROMPT_CACHING_1H"];
fs.writeFileSync(${JSON.stringify(join(root, "cache-variables"))}, JSON.stringify(Object.fromEntries(cache.map((name) => [name, process.env[name]]))));
fs.appendFileSync(${JSON.stringify(join(root, "launches"))}, "launched\\n");
const dir = path.join(process.env.HOME, ".claude/projects", process.cwd().replace(/[^a-zA-Z0-9]/g, "-"));
fs.mkdirSync(dir, { recursive: true });
const session = argv[argv.indexOf("--session-id") + 1];
fs.writeFileSync(path.join(dir, session + ".jsonl"), ${JSON.stringify(`${rejected}\n`)});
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
const sessionHold = { window: "session", model: null, until: resetsAt };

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
const terminalsOf = async (slug: string) => (await terminals()).filter((t) => t.labels["churn.order"] === slug);
const launches = () => (existsSync(join(root, "launches")) ? readFileSync(join(root, "launches"), "utf8") : "");

test("only an unreported Claude Code attempt has a confirmed rejection", () => {
  const rejection = { window: "session", resetsAt } as const;
  const direction = { apiError: { rejection }, todos: [], recentTools: [], denied: [], refusedCalls: 0 };
  const of = (harness: string | undefined, result: string) =>
    confirmedRejection({ harness } as AttemptRecord, direction, result);
  assert.deepEqual(of("claude-code", "no_report"), rejection);
  assert.deepEqual(of("claude-code", "over_minutes"), rejection);
  assert.equal(of("claude-code", "reported"), undefined);
  assert.equal(of("stub", "no_report"), undefined);
  assert.equal(of(undefined, "no_report"), undefined);
  assert.equal(of("codex", "no_report"), undefined);
  assert.equal(of("codex", "lost"), undefined);
  const gateway = { harness: "claude-code", gateway: true } as AttemptRecord;
  assert.equal(confirmedRejection(gateway, direction, "no_report"), undefined);
});

test("a direct attempt that the limit rejected keeps its result and holds the window", options, async () => {
  openAllowance();
  const { terminal, runDir } = started("implementer", "direct", "unused");
  await finished(terminal);

  const [attempt] = attemptsOf("direct");
  assert.equal(attempt.result, "no_report");
  assert.deepEqual(json(root, "cache-variables"), { FORCE_PROMPT_CACHING_5M: "1" });
  assert.equal(json(runDir, "attempt.json").promptCacheTtl, "5m");
  assert.equal(attempt.prompt_cache_ttl, "5m");
  assert.deepEqual(JSON.parse(attempt.allowance), { window: "session", resetsAt });
  const result = json(runDir, "attempt-result.json");
  assert.equal(result.result, "no_report");
  assert.equal(result.summary, "The session ended on an API error.");
  assert.deepEqual(result.allowance, { window: "session", resetsAt });
  assert.deepEqual(holds(), [otherHold, sessionHold]);
  assert.deepEqual(queued("direct"), []);
});

test("the same transcript of another harness is charged", options, async () => {
  openAllowance();
  const transcript = join(PROJECT_STATE_DIR, "orders/other/attempts/stubbed-1/transcript.jsonl");
  const { terminal } = started("stubbed", "other", `write ${transcript} ${rejected}`);
  await finished(terminal);

  const [attempt] = attemptsOf("other");
  assert.equal(attempt.result, "no_report");
  assert.equal(attempt.allowance, null);
  assert.deepEqual(holds(), [otherHold]);
});

test("the foreman's rejected attempt queues its retry, which the hold keeps back", options, async () => {
  openAllowance();
  const before = launches();
  model.scripts.handed = (prompt) =>
    prompt.includes("a new work order")
      ? [["add_task", { role: "implementer", brief: "Do it." }], ["start_attempt", { task: 1 }]]
      : [];
  const goal = join(root, "handed.goal");
  writeFileSync(goal, "The goal of handed.\n");
  const ordered = churn(["order", "--title", "handed", "--goal-file", goal, "--direct"]);
  assert.equal(ordered.status, 0, ordered.stderr);
  await until(() => queued("handed").length && !waking("t/handed"), "the retry of handed to be queued");
  const [terminal] = await terminalsOf("handed");
  await finished(terminal!.address);
  const reconciled = churn(["reconcile"]);
  assert.equal(reconciled.status, 0, reconciled.stderr);

  const attempts = attemptsOf("handed");
  assert.equal(attempts.length, 1);
  assert.equal(queued("handed")[0].event_id, `ended:${attempts[0].attempt_id}`);
  assert.deepEqual(holds(), [otherHold, sessionHold]);
  assert.equal((await terminalsOf("handed")).length, 1);
  assert.equal(launches(), `${before}launched\n`);
  assert.equal(model.prompts.handed!.length, 1);
});

// The full meter comes last, because its reading then holds Codex.
test("no ending of a Codex turn is an allowance rejection, so each is charged", options, async () => {
  const limit = "You've hit your usage limit.";
  const failed = (error: object) => ({ last_agent_message: null, error: { message: limit, ...error } });
  const full = { used_percent: 100, window_minutes: 300, resets_at: resetSeconds };
  const cases = [
    { slug: "codex-text", ending: failed({}) },
    { slug: "codex-structured", ending: failed({ type: "usage_limit_reached", resets_at: resetSeconds }) },
    { slug: "codex-full", ending: failed({}), rate_limits: { primary: full, secondary: full } },
  ];
  for (const { slug, ending, rate_limits } of cases) {
    writeFileSync(fake("ending"), JSON.stringify(ending));
    if (rate_limits) writeFileSync(fake("rate_limits"), JSON.stringify(rate_limits));
    const { terminal, runDir } = started("sol", slug, "unused");
    await finished(terminal);

    const [attempt] = attemptsOf(slug);
    assert.equal(attempt.result, "no_report", slug);
    assert.equal(attempt.allowance, null, slug);
    assert.equal("allowance" in json(runDir, "attempt-result.json"), false, slug);
    const db = openDb(join(PROJECT_STATE_DIR, "churn.sqlite"));
    try {
      assert.equal(orderHistory(db, `t/${slug}`).tasks[0]!.used, 1, slug);
    } finally {
      db.close();
    }
  }
});
