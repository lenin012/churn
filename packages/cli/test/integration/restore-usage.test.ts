// `churn restore-usage` on transcripts and launch records that the test writes.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { claimAttempt, type Db, migrations, openDb, recordResult, setSession } from "../../src/db.ts";

const cli = fileURLToPath(new URL("../../src/main.ts", import.meta.url));
const root = realpathSync(mkdtempSync(join(tmpdir(), "churn-restore-usage-")));
after(() => rmSync(root, { recursive: true, force: true }));

const tokens = (input: number, cacheRead: number, cacheCreation: number, output: number) =>
  ({ input, cacheRead, cacheCreation, output });
/** One response of 1 input, 2 cache read, 10 cache creation (4 for 5 minutes, 6 for 1 hour) and 3 output tokens. */
const response = (id: string, model: string) => `${JSON.stringify({
  type: "assistant",
  timestamp: "2026-01-01T10:00:00.000Z",
  message: {
    id,
    model,
    content: [{ type: "text", text: id }],
    usage: {
      input_tokens: 1, cache_read_input_tokens: 2, cache_creation_input_tokens: 10, output_tokens: 3,
      cache_creation: { ephemeral_5m_input_tokens: 4, ephemeral_1h_input_tokens: 6 },
    },
  },
})}\n`;
const one = tokens(1, 2, 10, 3);
const other = tokens(100, 200, 300, 400);

interface Launch {
  slug: string;
  usage?: ReturnType<typeof tokens>;
  repo?: string;
  role?: string;
  session?: string;
  /** Without it the launch left no record. */
  record?: { transcriptPath?: string; transcriptOffset?: number; resumes?: string };
  model?: string;
}

/** An ended attempt from before the harness was stored, with its launch record. */
function launch(db: Db, runs: string, { slug, usage = one, repo, role = "implementer", session, record, model }: Launch) {
  const claimed = claimAttempt(db, {
    factory: "t", repo: repo!, slug, title: slug, goal: "g", definitionHash: "h", role, checks: [], minutes: 1,
    lastRunDir: 0, runDir: (id) => join(runs, id),
  });
  assert.ok("attemptId" in claimed);
  const { attemptId: id, runDir } = claimed;
  if (session) setSession(db, id, session, record?.resumes !== undefined, "claude-code");
  recordResult(db, id, {
    result: "reported", outcome: "done", changedLines: 0, endedAt: "end",
    usage: { tokens: usage, refusedCalls: 0, ...(model && { model }) },
  });
  db.prepare("UPDATE attempts SET harness = NULL WHERE attempt_id = ?").run(id);
  if (record) {
    mkdirSync(runDir, { recursive: true });
    writeFileSync(join(runDir, "attempt.json"), JSON.stringify({ id, harness: "claude-code", ...record }));
  }
  return id;
}

/** A project with its own state directory, a repository and one database that another repository shares. */
function fixture(name: string) {
  const home = join(root, name);
  const repo = join(home, "repo");
  mkdirSync(repo, { recursive: true });
  execFileSync("git", ["-C", repo, "init", "-q", "-b", "main"]);
  const env = {
    PATH: process.env.PATH!,
    HOME: home,
    CHURN_STATE_DIR: join(home, "state"),
    CHURN_CONFIG_DIR: join(home, "config"),
    HC_SESSION: "churn-restore-usage-test",
  };
  const database = join(env.CHURN_STATE_DIR, "projects/t/churn.sqlite");
  const transcripts: string[] = [];
  const transcript = (file: string, ...parts: string[]) => {
    const path = join(home, `${file}.jsonl`);
    writeFileSync(path, parts.join(""));
    transcripts.push(path);
    return path;
  };

  const db = openDb(database);
  const add = (entry: Launch) => launch(db, join(home, "runs"), { repo, ...entry });
  const shared = [response("a", "claude-opus-5-6"), response("b", "claude-sonnet-5-6")];
  const two = transcript("two", ...shared);
  const first = add({ slug: "two", session: "s", record: { transcriptPath: two } });
  const resumed = add({
    slug: "two", role: "tester-fixer", session: "s",
    record: { transcriptPath: two, transcriptOffset: Buffer.byteLength(shared[0]!), resumes: first },
  });
  const disagree = add({
    slug: "disagree", usage: other, record: { transcriptPath: transcript("disagree", response("c", "claude-opus-5-6")) },
  });
  const mixed = add({
    slug: "mixed",
    record: {
      transcriptPath: transcript("mixed", response("d", "claude-opus-5-6"), response("e", "claude-sonnet-5-6")),
    },
  });
  const malformed = add({ slug: "malformed", record: { transcriptPath: transcript("malformed", "nonsense\n") } });
  // The later launch left no record, so where this one ended is unknown.
  const open = add({
    slug: "open", usage: other, session: "o",
    record: { transcriptPath: transcript("open", response("f", "claude-opus-5-6")) },
  });
  const lost = add({ slug: "open", role: "tester-fixer", session: "o" });
  // It resumed a session, and where it began is unknown.
  const unbegun = add({
    slug: "unbegun", usage: other,
    record: { transcriptPath: transcript("unbegun", response("g", "claude-opus-5-6")), resumes: "earlier" },
  });
  const recorded = add({
    slug: "recorded", model: "claude-fable-5-2",
    record: { transcriptPath: transcript("recorded", response("h", "claude-opus-5-6")) },
  });
  add({
    slug: "theirs", repo: "/other",
    record: { transcriptPath: transcript("theirs", response("i", "claude-opus-5-6")) },
  });
  db.close();

  const ids = { first, resumed, disagree, mixed, malformed, open, lost, unbegun, recorded };
  const run = (args: string[] = [], extra: Record<string, string> = {}) =>
    spawnSync(process.execPath, [cli, "restore-usage", ...args], {
      cwd: repo, env: { ...env, ...extra }, encoding: "utf8",
    });
  const restore = () => {
    const result = run();
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  const rows = (where = "1", path = database) => {
    const read = new DatabaseSync(path, { readOnly: true });
    try {
      return read.prepare(`SELECT attempts.* FROM attempts JOIN orders USING (order_id) WHERE ${where} ORDER BY attempts.rowid`)
        .all().map((row) => ({ ...row }));
    } finally {
      read.close();
    }
  };
  const row = (id: string) => {
    const found = rows().find((each) => each.attempt_id === id)!;
    return [found.harness, found.model, found.model_source, found.model_calls, found.cache_creation_5m_tokens,
      found.cache_creation_1h_tokens];
  };
  return { home, repo, env, database, transcripts, ids, run, restore, rows, row };
}

const counts = (repo: string, restoredModelRuns: number, harnessRuns: number, unresolvedModelRuns: number) =>
  ({ repo, restoredModelRuns, inferredModelRuns: 0, harnessRuns, unresolvedModelRuns });
const restoredAs = (model: string) => ["claude-code", model, "restored", 1, 4, 6];
const unresolved = ["claude-code", null, null, null, null, null];

test("each launch gets what its own part of the transcript shows, and only what can be trusted", () => {
  const { repo, ids, restore, rows, row, transcripts } = fixture("each");
  const totals = () => rows().map((each) =>
    [each.attempt_id, each.input_tokens, each.cache_read_tokens, each.cache_creation_tokens, each.output_tokens]);
  const before = totals();
  const theirs = rows("repo = '/other'");

  assert.deepEqual(restore(), counts(repo, 3, 8, 5));
  assert.deepEqual(row(ids.first), restoredAs("claude-opus-5-6"));
  assert.deepEqual(row(ids.resumed), restoredAs("claude-sonnet-5-6"));
  assert.deepEqual(row(ids.disagree), ["claude-code", "claude-opus-5-6", "restored", null, null, null]);
  for (const id of [ids.mixed, ids.malformed, ids.open, ids.unbegun]) assert.deepEqual(row(id), unresolved, id);
  assert.deepEqual(row(ids.lost), [null, null, null, null, null, null]);
  assert.deepEqual(row(ids.recorded), ["claude-code", "claude-fable-5-2", null, null, null, null]);
  assert.deepEqual(totals(), before);
  assert.deepEqual(rows("repo = '/other'"), theirs);

  const written = rows();
  for (const path of transcripts) rmSync(path);
  assert.deepEqual(restore(), counts(repo, 0, 0, 5));
  assert.deepEqual(rows(), written);
});

test("a database without this project's records keeps its bytes, and none is created", () => {
  const { env, restore } = fixture("elsewhere");
  // An older version, so that opening it for writing would change it.
  const path = join(env.CHURN_STATE_DIR, "projects/u/churn.sqlite");
  mkdirSync(dirname(path), { recursive: true });
  const old = new DatabaseSync(path);
  old.exec("CREATE TABLE schema_version (version INTEGER NOT NULL)");
  for (const migration of migrations.slice(0, -1)) old.exec(migration);
  old.prepare("INSERT INTO schema_version VALUES (?)").run(migrations.length - 1);
  old.close();
  const bytes = readFileSync(path);
  restore();
  assert.deepEqual(readFileSync(path), bytes);
  assert.equal(existsSync(join(env.CHURN_STATE_DIR, "churn.sqlite")), false);
});

test("an attempt that two databases hold counts once", () => {
  const { repo, env, database, restore } = fixture("moved");
  const db = new DatabaseSync(database);
  db.prepare("VACUUM INTO ?").run(join(env.CHURN_STATE_DIR, "churn.sqlite"));
  db.close();
  assert.deepEqual(restore(), counts(repo, 3, 8, 5));
});

test("two runs at once give the same rows as one", async () => {
  const { repo, env, rows } = fixture("both");
  const once = () => new Promise<ReturnType<typeof counts>>((resolve, reject) => {
    const child = spawn(process.execPath, [cli, "restore-usage"], { cwd: repo, env });
    let out = "";
    let failed = "";
    child.stdout.on("data", (data) => (out += data));
    child.stderr.on("data", (data) => (failed += data));
    child.on("close", (code) => (code === 0 ? resolve(JSON.parse(out)) : reject(new Error(failed))));
  });
  const [a, b] = await Promise.all([once(), once()]);
  assert.deepEqual(
    [a.restoredModelRuns + b.restoredModelRuns, a.harnessRuns + b.harnessRuns, a.unresolvedModelRuns,
      b.unresolvedModelRuns],
    [3, 8, 5, 5],
  );
  const alone = fixture("alone");
  alone.restore();
  const values = (all: ReturnType<typeof rows>) => all.map((each) => [each.attempt_id, each.harness, each.model,
    each.model_source, each.model_calls, each.cache_creation_5m_tokens, each.cache_creation_1h_tokens]);
  assert.deepEqual(values(rows()), values(alone.rows()));
});

test("a worker, an argument and an option are refused, and nothing is written", () => {
  const { run, rows } = fixture("refused");
  const before = rows();
  const worker = run([], { CHURN_WORKER: "1" });
  assert.equal(worker.status, 1);
  assert.match(worker.stderr, /a worker may run no churn command/);
  for (const args of [["extra"], ["--json"]]) {
    const refused = run(args);
    assert.equal(refused.status, 1, args[0]);
    assert.match(refused.stderr, /usage:/);
  }
  assert.deepEqual(rows(), before);
});
