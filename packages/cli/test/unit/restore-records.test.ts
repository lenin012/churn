// What `churn restore-usage` reads and writes of the database (ADR 0104).
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, test } from "node:test";
import {
  addPiRun, claimAttempt, type Db, migrations, openDb, recordResult, setRestoredUsage, setSession, timingRecords,
  usageToRestore,
} from "../../src/db.ts";

const root = mkdtempSync(join(tmpdir(), "churn-restore-records-"));
after(() => rmSync(root, { recursive: true, force: true }));

function claim(db: Db, slug: string, repo = "/repo", role = "implementer"): string {
  const claimed = claimAttempt(db, {
    factory: "t", repo, slug, title: slug, goal: "g", definitionHash: "h", role, checks: [], minutes: 1, lastRunDir: 0,
    runDir: (id) => join(root, id),
  });
  assert.ok("attemptId" in claimed);
  return claimed.attemptId;
}
const tokens = { input: 1, cacheRead: 2, cacheCreation: 3, output: 4 };
const end = (db: Db, id: string, usage: { model?: string; modelCalls?: number } = {}) =>
  recordResult(db, id, {
    result: "reported", outcome: "done", changedLines: 0, endedAt: "end",
    usage: { tokens, refusedCalls: 0, ...usage },
  });
const row = (db: Db, id: string) => ({
  ...db.prepare(
    `SELECT harness, model, model_source, model_calls, cache_creation_5m_tokens AS five,
       cache_creation_1h_tokens AS hour, input_tokens, cache_read_tokens, cache_creation_tokens, output_tokens
     FROM attempts WHERE attempt_id = ?`,
  ).get(id),
});

test("a database from before the columns keeps its rows and gets NULLs", () => {
  const path = join(root, "before.sqlite");
  const version = migrations.findIndex((migration) => migration.includes("ADD COLUMN model_source"));
  const old = new DatabaseSync(path);
  old.exec("CREATE TABLE schema_version (version INTEGER NOT NULL)");
  for (const migration of migrations.slice(0, version)) old.exec(migration);
  old.prepare("INSERT INTO schema_version VALUES (?)").run(version);
  old.exec(`INSERT INTO orders (order_id, factory, repo, slug, title, goal, state, branch, definition_hash, created_at, updated_at)
      VALUES ('t/o', 't', '/repo', 'o', 'o', 'g', 'open', 'churn/o', 'h', 'at', 'at');
    INSERT INTO tasks (task_id, order_id, n, role, brief, state, checks, created_at, updated_at)
      VALUES ('t/o#1', 't/o', 1, 'implementer', 'b', 'passed', '[]', 'at', 'at');
    INSERT INTO attempts (attempt_id, order_id, task_id, starter_pid, run_dir, result, minutes, started_at, ended_at,
        input_tokens)
      VALUES ('o/implementer/1', 't/o', 't/o#1', 1, '/nowhere', 'reported', 1, 'at', 'end', 7);`);
  old.close();

  const db = openDb(path);
  assert.deepEqual(
    { ...db.prepare("SELECT input_tokens, model, harness, model_source FROM attempts").get() },
    { input_tokens: 7, model: null, harness: null, model_source: null },
  );
  assert.deepEqual({ ...db.prepare("SELECT prompt_cache_ttl FROM attempts").get() }, { prompt_cache_ttl: null });
  db.close();
});

test("each attempt keeps the lifetime of its own launch, also in a resumed session", () => {
  const db = openDb(join(root, "lifetimes.sqlite"));
  const launched = (resumed: boolean, lifetime?: "5m" | "1h") => {
    const id = claim(db, "o");
    setSession(db, id, "s", resumed, "claude-code", lifetime);
    end(db, id);
  };
  launched(false, "5m");
  launched(true, "1h");
  launched(true);
  assert.deepEqual(timingRecords(db).attempts.map((a) => a.promptCacheTtl), ["5m", "1h", null]);
  db.close();
});

test("only this repository's ended attempts that lack a model or a harness are offered", () => {
  const db = openDb(join(root, "offered.sqlite"));
  const legacy = claim(db, "legacy");
  end(db, legacy);
  const recorded = claim(db, "recorded");
  end(db, recorded, { model: "m", modelCalls: 1 });
  const several = claim(db, "several");
  end(db, several, { modelCalls: 2 });
  const known = claim(db, "known");
  setSession(db, known, "s", false, "claude-code");
  end(db, known, { model: "m" });
  claim(db, "running");
  end(db, claim(db, "theirs", "/other"));

  assert.deepEqual(usageToRestore(db, "/repo").map((r) => [r.attemptId, r.legacy, r.harness]), [
    [legacy, true, null],
    [recorded, false, null],
    [several, false, null],
  ]);
  const [first] = usageToRestore(db, "/repo");
  assert.deepEqual(first, {
    attemptId: legacy, runDir: join(root, legacy), harness: null, homeCommit: null, inputTokens: 1, cacheReadTokens: 2,
    cacheCreationTokens: 3, outputTokens: 4, legacy: true, laterRunDirs: [],
  });
  db.close();
});

test("a write fills only what is missing, never a total, and a second write changes nothing", () => {
  const db = openDb(join(root, "write.sqlite"));
  const legacy = claim(db, "legacy");
  end(db, legacy);
  const several = claim(db, "several");
  end(db, several, { modelCalls: 2 });
  const found = {
    harness: "claude-code",
    model: {
      id: "claude-opus-5-6", source: "restored" as const, calls: 5, cacheLifetimes: { fiveMinutes: 1, oneHour: 2 },
    },
  };
  assert.deepEqual(setRestoredUsage(db, legacy, found), { harness: true, model: true });
  const written = {
    harness: "claude-code", model: "claude-opus-5-6", model_source: "restored", model_calls: 5, five: 1, hour: 2,
    input_tokens: 1, cache_read_tokens: 2, cache_creation_tokens: 3, output_tokens: 4,
  };
  assert.deepEqual(row(db, legacy), written);
  assert.equal(timingRecords(db).attempts.find((a) => a.attemptId === legacy)!.promptCacheTtl, null);
  const other = { harness: "pi", model: { id: "other", source: "inferred" as const } };
  assert.deepEqual(setRestoredUsage(db, legacy, other), { harness: false, model: false });
  assert.deepEqual(row(db, legacy), written);
  assert.deepEqual(setRestoredUsage(db, several, other), { harness: true, model: false });
  assert.deepEqual([row(db, several).model, row(db, several).model_calls], [null, 2]);
  assert.deepEqual(usageToRestore(db, "/repo"), []);
  db.close();
});

test("the later run directories are those of the order's later attempts in the same session", () => {
  const db = openDb(join(root, "later.sqlite"));
  const run = (slug: string, session: string | undefined, role = "implementer") => {
    const id = claim(db, slug, "/repo", role);
    if (session) setSession(db, id, session, false, "claude-code");
    end(db, id);
    return id;
  };
  const first = run("o", "s");
  const second = run("o", "s", "tester-fixer");
  run("o", "t", "reviewer");
  run("elsewhere", "s");
  const third = run("o", "s");
  const unnamed = run("o", undefined);
  run("o", undefined);
  const later = new Map(usageToRestore(db, "/repo").map((r) => [r.attemptId, r.laterRunDirs]));
  assert.deepEqual(later.get(first), [join(root, second), join(root, third)]);
  assert.deepEqual(later.get(second), [join(root, third)]);
  assert.deepEqual(later.get(third), []);
  assert.deepEqual(later.get(unnamed), []);
  db.close();
});

test("the records carry the harness and the model's source, and a pi run is on pi", () => {
  const db = openDb(join(root, "records.sqlite"));
  const id = claim(db, "o");
  end(db, id);
  setRestoredUsage(db, id, { harness: "claude-code", model: { id: "m", source: "inferred" } });
  addPiRun(db, { runId: "foreman", kind: "foreman", orderId: "t/o", startedAt: "at", endedAt: "end" });
  const records = timingRecords(db);
  assert.deepEqual(records.attempts.map((a) => [a.harness, a.modelSource]), [["claude-code", "inferred"]]);
  assert.deepEqual(records.piRuns.map((r) => r.harness), ["pi"]);
  db.close();
});
