// `churn restore-usage` on transcripts and launch records that the test writes.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { commitSource, directorySource, loadDefinition, type Source } from "@churn/definition";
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
  record?: { transcriptPath?: string; transcriptOffset?: number; resumes?: string; harness?: string };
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

const identity = ["-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false"];
const git = (dir: string, ...args: string[]) =>
  execFileSync("git", ["-C", dir, ...identity, ...args], { encoding: "utf8" }).trim();

const factory = `schemaVersion: "0.2.0"
name: test
description: A factory for tests.
codeForges: [github]
repositories:
  - owner: example
    name: test
workerDefaults:
  harness:
    type: claude-code
    model: haiku
  x-churn:
    guidance: [AGENTS.md]
x-churn:
  id: t
  account: personal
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
const worker = (workerRole: string, model?: string) => `---
description: The ${workerRole} of the test factory.
workerRole: ${workerRole}
${model ? `harness:\n  type: claude-code\n  model: ${model}\n` : ""}---
Do what the brief says.
`;
const reviewer = ".factory/workers/reviewer/worker.md";

/** Writes the files, commits everything, and gives the commit. */
function commitFiles(dir: string, files: Record<string, string>) {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "change");
  return git(dir, "rev-parse", "HEAD");
}
const factoryFiles = {
  ".factory/factory.yaml": factory,
  ".factory/workers/foreman/worker.md": worker("foreman"),
  ".factory/workers/implementer/worker.md": worker("implement"),
  [reviewer]: worker("custom", "opus"),
  "AGENTS.md": "one\n",
};

async function hashOf(source: Source) {
  const loaded = await loadDefinition({ ...source, defaultBranch: undefined });
  assert.ok(loaded.ok, JSON.stringify(loaded.problems));
  return loaded.hash;
}

interface Past {
  role?: string;
  definition: string;
  base: string;
  homeCommit?: string;
  harness?: string;
  transcriptPath?: string;
}

/** A legacy attempt whose transcript is gone, with the record that its launch left, if it left one. */
function past(db: Db, repo: string, runs: string, slug: string, { role = "reviewer", ...rest }: Past | { role?: string },
  recorded = true) {
  const id = launch(db, runs, { slug, repo, role });
  if (!recorded) return id;
  const runDir = String(db.prepare("SELECT run_dir FROM attempts WHERE attempt_id = ?").get(id)!.run_dir);
  mkdirSync(runDir, { recursive: true });
  writeFileSync(join(runDir, "attempt.json"), JSON.stringify({ id, role, harness: "claude-code", ...rest }));
  return id;
}

const inferredAs = (model: string) => ["claude-code", model, "inferred", null, null, null];

test("without a transcript the model comes from the definition that has the recorded hash, and no other", async () => {
  const { home, repo, database, restore, rows, row, transcripts } = fixture("history");
  // Only the attempts of this test.
  for (const path of transcripts) rmSync(path);
  rmSync(database);
  const first = commitFiles(repo, factoryFiles);
  const firstHash = await hashOf(commitSource(repo, first));
  const guided = commitFiles(repo, { "AGENTS.md": "two\n" });
  const guidedHash = await hashOf(commitSource(repo, guided));
  const later = commitFiles(repo, { [reviewer]: worker("custom", "sonnet") });
  const laterHash = await hashOf(commitSource(repo, later));
  // Never committed.
  writeFileSync(join(repo, reviewer), worker("custom", "claude-fable-5-2"));
  const workingHash = await hashOf(directorySource(repo));

  const db = openDb(database);
  const add = (slug: string, record: Past, recorded = true) => past(db, repo, join(home, "past"), slug, record, recorded);
  const gone = join(home, "gone.jsonl");
  const old = add("old", { definition: firstHash, base: later, transcriptPath: gone });
  const guidance = add("guidance", { definition: guidedHash, base: later });
  const current = add("current", { definition: laterHash, base: later });
  const fromTarget = add("target", { definition: firstHash, base: "0".repeat(40) });
  const harnessless = add("harnessless", { definition: firstHash, base: first, harness: undefined });
  const unknown = add("unknown", { definition: "nope", base: later });
  const working = add("working", { definition: workingHash, base: later });
  const unpriced = add("unpriced", { role: "implementer", definition: laterHash, base: later });
  const missing = add("missing", { definition: firstHash, base: first }, false);
  const transcriptPath = join(home, "mixed-again.jsonl");
  writeFileSync(transcriptPath, response("j", "claude-opus-5-6") + response("k", "claude-sonnet-5-6"));
  const mixed = add("mixed-again", { definition: firstHash, base: first, transcriptPath });
  db.close();

  assert.deepEqual(restore(), { ...counts(repo, 0, 9, 5), inferredModelRuns: 5 });
  assert.deepEqual(row(old), inferredAs("claude-opus-5-6"));
  assert.deepEqual(row(guidance), inferredAs("claude-opus-5-6"));
  assert.deepEqual(row(current), inferredAs("claude-sonnet-5-6"));
  assert.deepEqual(row(fromTarget), inferredAs("claude-opus-5-6"));
  assert.deepEqual(row(harnessless), inferredAs("claude-opus-5-6"));
  for (const id of [unknown, working, unpriced, mixed]) assert.deepEqual(row(id), unresolved, id);
  assert.deepEqual(row(missing), [null, null, null, null, null, null]);

  const written = rows();
  assert.deepEqual(restore(), counts(repo, 0, 0, 5));
  assert.deepEqual(rows(), written);
});

test("a launch that recorded no harness is read as Claude Code's, and gets none", () => {
  const { home, repo, database, restore, row, transcripts } = fixture("unrecorded");
  for (const path of transcripts) rmSync(path);
  rmSync(database);
  const shared = [response("a", "claude-opus-5-6"), response("b", "claude-sonnet-5-6")];
  const transcriptPath = join(home, "shared.jsonl");
  writeFileSync(transcriptPath, shared.join(""));

  const db = openDb(database);
  // One order and one session, so that the second launch's offset ends the first one's part.
  const add = (record: NonNullable<Launch["record"]>, role?: string) =>
    launch(db, join(home, "unrecorded"), { slug: "two", repo, role, session: "s", record });
  const first = add({ transcriptPath, harness: undefined });
  const second = add(
    { transcriptPath, transcriptOffset: Buffer.byteLength(shared[0]!), resumes: first, harness: undefined },
    "tester-fixer",
  );
  db.close();

  assert.deepEqual(restore(), counts(repo, 2, 0, 0));
  assert.deepEqual(row(first), [null, "claude-opus-5-6", "restored", 1, 4, 6]);
  assert.deepEqual(row(second), [null, "claude-sonnet-5-6", "restored", 1, 4, 6]);
});

test("a definition that only a merged branch had is found, and a broken history leaves only its own attempt", async () => {
  const { home, repo, database, restore, row, transcripts } = fixture("branches");
  for (const path of transcripts) rmSync(path);
  rmSync(database);
  commitFiles(repo, factoryFiles);
  // The branch takes its change back, so the merge has the same factory as main.
  git(repo, "checkout", "-q", "-b", "side");
  const side = commitFiles(repo, { [reviewer]: worker("custom", "claude-fable-5-2") });
  const definition = await hashOf(commitSource(repo, side));
  commitFiles(repo, { [reviewer]: factoryFiles[reviewer]! });
  git(repo, "checkout", "-q", "main");
  git(repo, "merge", "-q", "--no-ff", "-m", "merge", "side");
  const merged = git(repo, "rev-parse", "HEAD");
  // A commit whose parent is gone.
  git(repo, "checkout", "-q", "-b", "broken");
  const parent = commitFiles(repo, { "AGENTS.md": "two\n" });
  const base = commitFiles(repo, { "AGENTS.md": "three\n" });
  git(repo, "checkout", "-q", "main");
  rmSync(join(repo, ".git/objects", parent.slice(0, 2), parent.slice(2)));

  const db = openDb(database);
  const add = (slug: string, record: Past) => past(db, repo, join(home, "past"), slug, record);
  const broken = add("broken", { definition, base });
  const found = add("found", { definition, base: merged });
  db.close();

  assert.deepEqual(restore(), { ...counts(repo, 0, 2, 1), inferredModelRuns: 1 });
  assert.deepEqual(row(broken), unresolved);
  assert.deepEqual(row(found), inferredAs("claude-fable-5-2"));
});

test("a home-pinned attempt is inferred from its pinned commit after the approved commit moved on", async () => {
  const { home, repo, env, database, restore, row, transcripts } = fixture("pinned");
  for (const path of transcripts) rmSync(path);
  rmSync(database);
  const projectHome = join(home, "factory-home");
  mkdirSync(projectHome);
  git(projectHome, "init", "-q", "-b", "main");
  const pin = commitFiles(projectHome, factoryFiles);
  const definition = await hashOf(commitSource(projectHome, pin));
  const approved = commitFiles(projectHome, { [reviewer]: worker("custom", "sonnet") });
  mkdirSync(env.CHURN_CONFIG_DIR, { recursive: true });
  writeFileSync(join(env.CHURN_CONFIG_DIR, "config.yaml"),
    `factories:\n  - path: ${repo}\n    home: { path: ${projectHome}, commit: "${approved}" }\n`);

  const db = openDb(database);
  const add = (slug: string, record: Past) => past(db, repo, join(home, "past"), slug, record);
  const pinned = add("pinned", { definition, base: "0".repeat(40), homeCommit: pin });
  // Its record names no commit, and its row does.
  const fromRow = add("from-row", { definition, base: "0".repeat(40) });
  db.prepare("UPDATE attempts SET home_commit = ? WHERE attempt_id = ?").run(pin, fromRow);
  // The pinned commit has another hash, and no other commit is searched.
  const elsewhere = add("elsewhere", { definition, base: "0".repeat(40), homeCommit: approved });
  db.close();

  assert.deepEqual(restore(), { ...counts(repo, 0, 3, 1), inferredModelRuns: 2 });
  assert.deepEqual(row(pinned), inferredAs("claude-opus-5-6"));
  assert.deepEqual(row(fromRow), inferredAs("claude-opus-5-6"));
  assert.deepEqual(row(elsewhere), unresolved);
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
