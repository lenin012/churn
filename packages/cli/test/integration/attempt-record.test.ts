// Each attempt keeps the model, effort and account that were configured at its launch (ADR 0118). The stub agent stands
// in for a model, the stand-in foreman talks to a fake one, and no Claude Code process is started.
import {
  CHURN_STATE_DIR, churn, finished, HOME, json, makeRepo, PROJECT_STATE_DIR, repo, root, started, TEST_LIMIT_MS, until,
  worker,
} from "../env.ts";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import type { HcDriver, HcRunRequest, LateSessionAdapter } from "@churn/contracts";
import { statePaths } from "@churn/journal";
import { claimAttempt, migrations, openDb } from "../../src/db.ts";
import { launchAttempt, loadFactory } from "../../src/start.ts";
import { fakeModel } from "../fake.ts";
import { foremanFactory } from "../foreman-factory.ts";
import { waking } from "../wait-state.ts";

const claude = "harness:\n  type: claude-code\n  model: sonnet\n";
const files = foremanFactory();
files[".factory/workers/implementer/worker.md"] =
  worker("custom", "harness:\n  type: stub\n  model: configured\n  reasoningLevel: high\n");
files[".factory/workers/effortful/worker.md"] = worker("custom", `${claude}  reasoningLevel: high\n`);
files[".factory/workers/plain/worker.md"] = worker("custom", claude);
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
