// Restore drill: back up a seeded factory, restore it at another path, and compare what `sf` reports.
// Run from the repository root: node spikes/project-home/restore-drill.ts [--keep] [--json]
// With `schema` as the first argument, it tries upgrades and rollback of the database schema instead.
// With `preflight`, it asks what the proposed backup refusals catch.
// With `admission`, it asks what the account rule admits, with synthetic accounts and paths, and signs a made-up release.
// Everything happens under one temporary directory. It touches no owner state, and no model can be called.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync,
  renameSync, rmSync, statSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { launchEnvironment } from "../../packages/agents/src/launch.ts";
import { checkAccount } from "../../packages/definition/src/account.ts";
import { loadUserConfig } from "../../packages/definition/src/user-config.ts";
import { writeFileAtomic } from "../../packages/journal/src/files.ts";
import { statePaths } from "../../packages/journal/src/paths.ts";
import { agentDir } from "../../packages/sf/src/pi.ts";
import {
  createOrder, type Db, dropRecords, heldForLead, migrations, openDb, openDbForReading, recordGateRun, SchemaMismatch,
  settleNotStarted, settleRejected, unfinishedAttempts,
} from "../../packages/sf/src/db.ts";

const script = fileURLToPath(import.meta.url);
const cli = fileURLToPath(new URL("../../packages/sf/src/main.ts", import.meta.url));
const starter = fileURLToPath(new URL("../../packages/sf/assets/starter-factory", import.meta.url));
const sha = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
const nap = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const put = (path: string, text: string) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};
const files = (dir: string): string[] =>
  existsSync(dir) ? readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile())
    .map((e) => relative(dir, join(e.parentPath, e.name))).sort() : [];
/** Claude Code's folder name for a worktree (packages/agents/src/claude-code.ts, `transcript`). */
const slugOf = (path: string) => path.replace(/[^a-zA-Z0-9]/g, "-");

// ---- The writer of the activity test: files first, then one transaction that names them. ----

function writer(dir: string): never {
  const db = new DatabaseSync(join(dir, "sf.sqlite"), { timeout: 5_000 });
  for (let n = 1; n <= 400; n++) {
    const log = join(dir, "logs", `${n}.log`);
    writeFileSync(`${log}.tmp`, `run ${n}\n`.repeat(200));
    renameSync(`${log}.tmp`, log);
    db.exec("BEGIN IMMEDIATE");
    recordGateRun(db, "t/w", `w${n}`, "c", new Date().toISOString());
    nap(3);
    db.prepare("INSERT INTO check_passes VALUES ('t/w', 'test', ?, 'true', 0, ?, ?, 'now')")
      .run(String(n), log, sha(readFileSync(log)));
    nap(3);
    db.prepare("INSERT INTO outbox (name, data, at) VALUES ('drill', ?, 'now')").run(JSON.stringify({ n }));
    db.exec("COMMIT");
    nap(2);
  }
  db.close();
  process.exit(0);
}
if (process.argv[2] === "--writer") writer(process.argv[3]!);

// ---- A place: one directory with a home, the factory's state and config, transcripts and a repository. ----

const keep = process.argv.includes("--keep");
const root = realpathSync(mkdtempSync(join(tmpdir(), "restore-drill-")));
const stubLog = join(root, "stub-calls.log");
const bin = join(root, "bin");
mkdirSync(bin);
symlinkSync(execFileSync("/bin/sh", ["-c", "command -v git"], { encoding: "utf8" }).trim(), join(bin, "git"));
for (const name of ["hc", "wt", "pi", "claude", "ai-memory"]) {
  writeFileSync(join(bin, name), `#!/bin/sh\necho "${name} $*" >> "${stubLog}"\nexit 97\n`);
  chmodSync(join(bin, name), 0o755);
}

const placeOf = (path: string) => ({
  path,
  repo: join(path, "repo"),
  state: join(path, "state"),
  config: join(path, "config"),
  claude: join(path, "home/.claude/projects"),
  db: join(path, "state/projects/t/sf.sqlite"),
});
type Place = ReturnType<typeof placeOf>;

/** Built from nothing, so no SF_WORKER, SF_* or GIT_* override of the caller reaches git or `sf`. */
const envOf = (place: Place) => ({
  PATH: bin,
  HOME: join(place.path, "home"),
  XDG_CONFIG_HOME: join(place.path, "home/.config"),
  SF_STATE_DIR: place.state,
  SF_CONFIG_DIR: place.config,
  HC_SESSION: "sf-restore-drill",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
});
const git = (place: Place, ...args: string[]) =>
  execFileSync("git", ["-C", place.repo, ...args], {
    encoding: "utf8", env: envOf(place), stdio: ["ignore", "pipe", "pipe"],
  }).trim();
const refs = (place: Place) => git(place, "for-each-ref", "--format=%(refname) %(objectname)");

const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 10, minute)).toISOString();

/** The open connection that the backup is taken beside. */
function seed(a: Place): Db {
  mkdirSync(join(a.path, "home"), { recursive: true });
  mkdirSync(a.repo, { recursive: true });
  git(a, "init", "-q", "-b", "main");
  git(a, "config", "user.name", "drill");
  git(a, "config", "user.email", "drill@example.invalid");
  git(a, "config", "commit.gpgsign", "false");
  cpSync(starter, join(a.repo, ".factory"), { recursive: true });
  for (const file of files(join(a.repo, ".factory"))) {
    const path = join(a.repo, ".factory", file);
    writeFileSync(path, readFileSync(path, "utf8").replace(/\{\{(\w+)\}\}/g, (_, key) => (key === "target" ? "main" : "t")));
  }
  const commit = (file: string, lines: number, message: string) => {
    put(join(a.repo, file), "line\n".repeat(lines));
    git(a, "add", "-A");
    git(a, "commit", "-q", "-m", message);
    return git(a, "rev-parse", "HEAD");
  };
  const worked = (slug: string, attempt: string, file: string, lines: number) =>
    commit(file, lines, `change ${file}\n\nWork order ${slug}, attempt ${slug}/${attempt}.`);
  const base = commit("base", 50, "base");
  const heads = {
    one: worked("one", "implementer/1", "a", 3),
    oneAgain: worked("one", "implementer/2", "a", 4),
    two: worked("two", "implementer/1", "b", 5),
    fix: worked("land", "tester-fixer/1", "c", 2),
    solo: worked("solo", "implementer/1", "d", 7),
  };
  git(a, "checkout", "-q", "-b", "sf/blocked");
  const unmerged = worked("blocked", "implementer/1", "e", 6);
  git(a, "checkout", "-q", "main");
  git(a, "branch", "sf-feature/both", heads.two);

  put(join(a.config, "config.yaml"), `# drill\nmaxWorkers: 2\nfactories:\n  - path: ${a.repo}\n`);

  const db = openDb(a.db);
  db.exec("PRAGMA wal_autocheckpoint = 0");
  db.prepare(
    "INSERT INTO requests (request_id, repo, text, state, runner_pid, created_at, updated_at) VALUES (?, ?, 't', ?, 1, ?, ?)",
  ).run("req", a.repo, "handed_in", at(0), at(0));

  const order = (slug: string, created: number, state: string, merged?: [string, number]) => {
    createOrder(db, { factory: "t", repo: a.repo, slug, title: `The ${slug}`, goal: "g", direct: false, definitionHash: "" });
    db.prepare("UPDATE orders SET state = ?, merged_commit = ?, created_at = ?, updated_at = ? WHERE order_id = ?")
      .run(state, merged?.[0] ?? null, at(created), at(merged?.[1] ?? created + 3), `t/${slug}`);
    if (merged) {
      db.prepare("INSERT INTO outbox (name, data, at) VALUES ('order.merged', ?, ?)")
        .run(JSON.stringify({ repo: a.repo, id: `t/${slug}` }), at(merged[1]));
    }
  };

  const attempt = (slug: string, role: string, n: number, from: number, to: number, head: string, tokens: number[]) => {
    const id = `${slug}/${role}/${n}`;
    const orderId = `t/${slug}`;
    const taskId = `${orderId}#${role}${n}`;
    const task = Number(db.prepare("SELECT COUNT(*) AS n FROM tasks WHERE order_id = ?").get(orderId)!.n) + 1;
    const runDir = join(a.state, "projects/t/orders", slug, "attempts", `${role}-${n}`);
    const tree = join(a.path, "trees", slug);
    const session = `session-${slug}-${role}-${n}`;
    const transcriptPath = join(a.claude, slugOf(tree), `${session}.jsonl`);
    put(transcriptPath, `${JSON.stringify({ cwd: tree, sessionId: session })}\n`);
    put(join(runDir, "brief.md"), `# Attempt ${id}\nRead ${a.repo}.\n`);
    put(join(runDir, "attempt.json"), `${JSON.stringify({
      id: `t/${id}`, role, repo: a.repo, worktree: tree, branch: `sf/${slug}`, base, definition: "h",
      checks: [{ name: "test", run: "true" }], argv: ["claude", "--add-dir", runDir],
      env: { SF_STATE_DIR: a.state }, transcriptPath, startedAt: at(from),
    }, null, 2)}\n`);
    put(join(runDir, "attempt-result.json"), `${JSON.stringify({ result: "reported", outcome: "done" })}\n`);
    db.prepare(
      `INSERT INTO tasks (task_id, order_id, n, role, brief, state, checks, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'b', 'passed', '["test"]', ?, ?)`,
    ).run(taskId, orderId, task, role, at(from), at(to));
    db.prepare(
      `INSERT INTO attempts (attempt_id, order_id, task_id, starter_pid, run_dir, result, outcome, minutes, started_at,
         ended_at, base_commit, head_commit, session_id, resumed, input_tokens, cache_read_tokens, cache_creation_tokens,
         output_tokens, refused_calls) VALUES (?, ?, ?, 1, ?, 'reported', 'done', 30, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, 1)`,
    ).run(id, orderId, taskId, runDir, at(from), at(to), base, head, session, ...tokens);
    db.prepare("INSERT INTO events (event_id, order_id, kind, payload, created_at) VALUES (?, ?, 'attempt_ended', '{}', ?)")
      .run(`ended:${id}`, orderId, at(to));
    const logPath = join(runDir, "test.log");
    put(logPath, `ok ${id} in ${tree}\n`);
    const hash = sha(readFileSync(logPath));
    db.prepare("INSERT INTO proofs VALUES (?, 'test', ?, ?, ?, 'true', 0, 1, 0, ?, ?, ?)")
      .run(orderId, head, taskId, id, logPath, hash, at(to));
    db.prepare("INSERT INTO check_passes VALUES (?, 'test', ?, 'true', 0, ?, ?, ?)").run(orderId, head, logPath, hash, at(to));
    return logPath;
  };

  order("one", 0, "merged", [heads.oneAgain, 12]);
  // Everything from here on stays in the WAL, so that a copy of the main file alone has only this much.
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  order("two", 0, "merged", [heads.two, 14]);
  order("land", 0, "merged", [heads.fix, 40]);
  order("solo", 41, "merged", [heads.solo, 49]);
  order("blocked", 50, "blocked");
  order("cancelled", 52, "cancelled");
  order("open", 55, "open");
  db.prepare("INSERT INTO features (request_id, repo, title, target, brief, created_at, landing_order_id) VALUES ('req', ?, 'Both things', 'sf-feature/both', '{}', ?, 't/land')")
    .run(a.repo, at(0));
  for (const slug of ["one", "two"]) {
    db.prepare("INSERT INTO feature_slices (order_id, feature_id, slice_id, landing_commit) VALUES (?, 'req', ?, ?)")
      .run(`t/${slug}`, slug, slug === "one" ? heads.oneAgain : heads.two);
  }
  attempt("one", "implementer", 1, 2, 8, heads.one, [100, 800, 100, 50]);
  attempt("one", "implementer", 2, 8, 10, heads.oneAgain, [10, 900, 40, 20]);
  attempt("two", "implementer", 1, 4, 8, heads.two, [11, 901, 41, 21]);
  attempt("land", "tester-fixer", 1, 20, 28, heads.fix, [12, 902, 42, 22]);
  attempt("solo", "implementer", 1, 42, 47, heads.solo, [13, 903, 43, 23]);
  const failedLog = attempt("blocked", "implementer", 1, 51, 53, unmerged, [14, 904, 44, 24]);
  attempt("cancelled", "planner", 1, 53, 54, base, [15, 905, 45, 25]);
  attempt("open", "planner", 1, 56, 57, base, [16, 906, 46, 26]);
  db.prepare("UPDATE orders SET reason = 'the test check failed' WHERE order_id = 't/blocked'").run();
  db.prepare("INSERT INTO events (event_id, order_id, kind, payload, created_at) VALUES ('merge:1', 't/blocked', 'merge_failed', ?, ?)")
    .run(JSON.stringify({ cause: "check", checks: [{ name: "test", logPath: failedLog }] }), at(53));
  for (const [slug, start] of [["land", 30], ["solo", 48]] as const) {
    recordGateRun(db, `t/${slug}`, "test", slug === "land" ? heads.fix : heads.solo, at(start));
    db.prepare("UPDATE gate_runs SET ended_at = ? WHERE order_id = ?").run(at(start + 1), `t/${slug}`);
  }
  db.prepare("UPDATE events SET settled_at = created_at").run();
  return db;
}

/** `sf roster` reconciles, which may wake a worker. Nothing here may give it a reason to. */
function assertIdle(db: Db) {
  const count = (sql: string) => Number(db.prepare(sql).get()!.n);
  assert.equal(count(`SELECT COUNT(*) AS n FROM events JOIN orders USING (order_id)
    WHERE state = 'open' AND settled_at IS NULL`), 0, "unsettled events on open orders");
  for (const table of ["queued_starts", "merges", "test_line", "foreman_runs"]) {
    assert.equal(count(`SELECT COUNT(*) AS n FROM ${table}`), 0, table);
  }
  assert.equal(count("SELECT COUNT(*) AS n FROM attempts WHERE result = 'running'"), 0, "running attempts");
  assert.equal(count("SELECT COUNT(*) AS n FROM requests WHERE state = 'running'"), 0, "running requests");
  assert.deepEqual(unfinishedAttempts(db), []);
  assert.deepEqual(blockers(db), []);
}

function sf(place: Place, ...args: string[]) {
  const result = spawnSync(process.execPath, [cli, ...args], { cwd: place.repo, env: envOf(place), encoding: "utf8" });
  assert.equal(result.status, 0, `sf ${args.join(" ")}: ${result.stderr}`);
  return JSON.parse(result.stdout);
}
const capture = (place: Place) => {
  const json = { roster: sf(place, "roster", "--json"), timing: sf(place, "timing", "--json") };
  return JSON.parse(JSON.stringify(json).replaceAll(place.path, "$ROOT")) as typeof json;
};

// ---- Backup and restore. ----

/** The database first, the files second: see the activity test for what that relies on. */
async function takeBackup(source: Db, a: Place, dest: string) {
  mkdirSync(join(dest, "db"), { recursive: true });
  await backup(source, join(dest, "db/sf.sqlite"), { rate: 1_000_000 });
  const filter = (path: string) => !/sf\.sqlite(-wal|-shm)?$|\.lock$|\.tmp$/.test(path);
  cpSync(a.state, join(dest, "state"), { recursive: true, filter });
  cpSync(a.config, join(dest, "config"), { recursive: true, filter });
  cpSync(a.claude, join(dest, "transcripts"), { recursive: true });
  git(a, "bundle", "create", "-q", join(dest, "repo.bundle"), "--all");
  writeFileSync(join(dest, "manifest.json"), JSON.stringify({ root: a.path }));
}

/** Every stored field that holds a path of the place. Anything else that names the old root fails the drill. */
const relocated = {
  columns: ["orders.repo", "requests.repo", "features.repo", "test_line.repo", "attempts.run_dir", "proofs.log_path",
    "check_passes.log_path", "events.payload", "outbox.data"],
  files: [/(^|\/)attempt\.json$/, /^config\/config\.yaml$/],
  // History, which is left as written: what a worker was told, what it did, and what a check printed.
  history: [/(^|\/)brief\.md$/, /\.log$/, /^transcripts\//],
};

const textColumns = (db: DatabaseSync) =>
  db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all()
    .flatMap((table) => db.prepare(`PRAGMA table_info(${table.name})`).all()
      .filter((column) => column.type === "TEXT")
      .map((column) => ({ table: table.name as string, column: column.name as string })));

/** The columns and files that name `path`. */
function naming(dbPath: string, dirs: Record<string, string>, path: string) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  const columns = textColumns(db).filter(({ table, column }) =>
    db.prepare(`SELECT 1 FROM ${table} WHERE instr(${column}, ?) > 0 LIMIT 1`).get(path),
  ).map(({ table, column }) => `${table}.${column}`);
  db.close();
  const found = Object.entries(dirs).flatMap(([label, dir]) =>
    files(dir).filter((file) => !/sf\.sqlite|\.lock$/.test(file))
      .filter((file) => readFileSync(join(dir, file), "utf8").includes(path)).map((file) => `${label}/${file}`));
  return { columns, files: found };
}

function restore(from: string, b: Place, dbFile = join(from, "db/sf.sqlite")) {
  const { root: old } = JSON.parse(readFileSync(join(from, "manifest.json"), "utf8")) as { root: string };
  mkdirSync(join(b.path, "home"), { recursive: true });
  cpSync(join(from, "state"), b.state, { recursive: true });
  cpSync(join(from, "config"), b.config, { recursive: true });
  cpSync(join(from, "transcripts"), b.claude, { recursive: true });
  // The folder's name encodes the worktree's path, so it moves with the place.
  for (const folder of readdirSync(b.claude)) {
    if (folder.startsWith(slugOf(old))) renameSync(join(b.claude, folder), join(b.claude, folder.replace(slugOf(old), slugOf(b.path))));
  }
  mkdirSync(b.repo, { recursive: true });
  git(b, "init", "-q", "-b", "main");
  git(b, "fetch", "-q", "--update-head-ok", join(from, "repo.bundle"), "+refs/*:refs/*");
  git(b, "reset", "-q", "--hard", "main");

  mkdirSync(dirname(b.db), { recursive: true });
  copyFileSync(dbFile, b.db);
  const move = (text: string) => text.replaceAll(old, b.path).replaceAll(slugOf(old), slugOf(b.path));
  const db = openDb(b.db);
  for (const name of relocated.columns) {
    const [table, column] = name.split(".") as [string, string];
    for (const row of db.prepare(`SELECT rowid AS id, ${column} AS value FROM ${table}`).all()) {
      db.prepare(`UPDATE ${table} SET ${column} = ? WHERE rowid = ?`).run(move(row.value as string), row.id!);
    }
  }
  db.close();
  for (const [label, dir] of [["state", b.state], ["config", b.config]] as const) {
    for (const file of files(dir)) {
      if (!relocated.files.some((pattern) => pattern.test(`${label}/${file}`))) continue;
      writeFileSync(join(dir, file), move(readFileSync(join(dir, file), "utf8")));
    }
  }
}

// ---- Verification. ----

/** What differs. `elapsed` is the most that the time-dependent fields of unfinished work may have grown, in minutes. */
function differences(before: ReturnType<typeof capture>, after: ReturnType<typeof capture>, elapsed: number): string[] {
  const found: string[] = [];
  const timeDependent = new Set(["floorMinutes", "handoffMinutes"]);
  const walk = (x: any, y: any, where: string, unfinished: boolean) => {
    if (x && y && typeof x === "object" && typeof y === "object") {
      if (typeof x.state === "string" && "floorMinutes" in x) unfinished = !["merged", "cancelled"].includes(x.state);
      for (const key of new Set([...Object.keys(x), ...Object.keys(y)])) {
        if (unfinished && timeDependent.has(key)) {
          // Both are rounded to 0.1 min.
          const grown = y[key] - x[key];
          if (!(grown >= 0 && grown <= elapsed + 0.1)) found.push(`${where}.${key} grew by ${grown}`);
        } else walk(x[key], y[key], `${where}.${key}`, unfinished);
      }
    } else if (x !== y) found.push(`${where}: ${JSON.stringify(x)} != ${JSON.stringify(y)}`);
  };
  walk(before, after, "$", false);
  return found;
}

function dump(path: string, place: string) {
  const db = new DatabaseSync(path, { readOnly: true });
  const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all();
  const rows = Object.fromEntries(tables.map((t) => [t.name, db.prepare(`SELECT rowid AS _rowid, * FROM ${t.name} ORDER BY rowid`).all()]));
  db.close();
  return JSON.parse(JSON.stringify(rows).replaceAll(place, "$ROOT").replaceAll(slugOf(place), "$SLUG")) as Record<string, unknown[]>;
}

function healthy(path: string) {
  const db = new DatabaseSync(path, { readOnly: true });
  assert.deepEqual(db.prepare("PRAGMA integrity_check").all().map((r) => r.integrity_check), ["ok"]);
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  db.close();
}

/** Every file of the backup is at the restored place: history byte for byte, the rest apart from the root path. */
function sameFiles(from: string, b: Place, old: string): number {
  let count = 0;
  for (const [saved, restored] of [["state", b.state], ["config", b.config], ["transcripts", b.claude]] as const) {
    const read = (dir: string, place: string) => new Map(files(dir).filter((f) => !/sf\.sqlite|\.lock$/.test(f)).map((f) => {
      const text = readFileSync(join(dir, f), "utf8");
      const history = relocated.history.some((pattern) => pattern.test(`${saved}/${f}`));
      return [f.replaceAll(slugOf(place), "$SLUG"),
        sha(history ? text : text.replaceAll(place, "$ROOT").replaceAll(slugOf(place), "$SLUG"))];
    }));
    const expected = read(join(from, saved), old);
    assert.deepEqual(read(restored, b.path), expected, `files of ${saved}`);
    count += expected.size;
  }
  return count;
}

// ---- Activity during a backup. ----

/** What is wrong with a snapshot and the files copied for it. */
function torn(dbPath: string, logs: string, original: string) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  const numbers = (sql: string) => db.prepare(sql).all().map((r) => Number(r.n)).sort((x, y) => x - y).join();
  const sets = [
    numbers("SELECT substr(name, 2) AS n FROM gate_runs"),
    numbers("SELECT tree_sha AS n FROM check_passes"),
    numbers("SELECT json_extract(data, '$.n') AS n FROM outbox WHERE name = 'drill'"),
  ];
  const rows = db.prepare("SELECT log_path, output_sha256 FROM check_passes").all();
  db.close();
  const missing = rows.filter((row) => {
    const copy = join(logs, relative(original, row.log_path as string));
    return !existsSync(copy) || sha(readFileSync(copy)) !== row.output_sha256;
  }).length;
  return { halves: new Set(sets).size > 1, commits: rows.length, missing };
}

async function activity() {
  const dir = join(root, "activity");
  const logs = join(dir, "logs");
  mkdirSync(logs, { recursive: true });
  const source = openDb(join(dir, "sf.sqlite"));
  createOrder(source, { factory: "t", repo: dir, slug: "w", title: "w", goal: "g", direct: false, definitionHash: "" });
  const child = spawn(process.execPath, [script, "--writer", dir], { stdio: "inherit" });
  const exited = new Promise((resolve) => child.once("exit", resolve));
  const commits = () => Number(source.prepare("SELECT COUNT(*) AS n FROM check_passes").get()!.n);
  const copyLogs = (to: string) => cpSync(logs, to, { recursive: true, filter: (p) => !p.endsWith(".tmp") });
  try {
    while (commits() < 20) await sleep(5);
    const results = [];
    for (let i = 0; i < 20; i++) {
      const snapshot = join(dir, `snap-${i}.sqlite`);
      const method = i % 2 ? "backup()" : "VACUUM INTO";
      if (i % 2) await backup(source, snapshot, { rate: 1_000_000 });
      else source.prepare("VACUUM INTO ?").run(snapshot);
      copyLogs(join(dir, `logs-${i}`));
      healthy(snapshot);
      results.push({ method, ...torn(snapshot, join(dir, `logs-${i}`), logs) });
      await sleep(20);
    }
    // Control: the files first and the database second.
    copyLogs(join(dir, "logs-reversed"));
    const stale = commits();
    while (commits() < stale + 10 && child.exitCode === null) await sleep(5);
    source.prepare("VACUUM INTO ?").run(join(dir, "reversed.sqlite"));
    const reversed = torn(join(dir, "reversed.sqlite"), join(dir, "logs-reversed"), logs);
    // Control: a snapshot with half a transaction is seen as one.
    const half = join(dir, "half.sqlite");
    copyFileSync(join(dir, "snap-0.sqlite"), half);
    const broken = new DatabaseSync(half);
    broken.exec("DELETE FROM gate_runs WHERE name = 'w1'");
    broken.close();
    assert.ok(torn(half, join(dir, "logs-0"), logs).halves, "half a transaction was not detected");
    for (const r of results) assert.ok(!r.halves && r.missing === 0, JSON.stringify(r));
    assert.ok(results.at(-1)!.commits > results[0]!.commits, "no commit happened between the first and last snapshot");
    assert.ok(reversed.missing > 0, "files-first copy lost nothing");
    console.log(`activity: ${results.length} snapshots (${results[0]!.commits} to ${results.at(-1)!.commits} commits), ` +
      "0 half transactions, 0 missing or changed referenced files");
    console.log(`control, files first then database: ${reversed.missing} of ${reversed.commits} referenced files missing`);
    console.log("control, one row of a transaction deleted: detected");
  } finally {
    child.kill();
    await exited;
    source.close();
  }
}

/** The proposed guard: one connection holds the write lock while another copies, so that no row changes meanwhile. */
async function quietWindow() {
  const dir = join(root, "quiet");
  const path = join(dir, "sf.sqlite");
  const holder = openDb(path);
  createOrder(holder, { factory: "t", repo: dir, slug: "w", title: "w", goal: "g", direct: false, definitionHash: "" });
  holder.exec("BEGIN IMMEDIATE");
  const reader = new DatabaseSync(path, { readOnly: true });
  await backup(reader, join(dir, "copy.sqlite"), { rate: 1_000_000 });
  reader.close();
  const busy = (error: any) => error.errcode === 5;
  const writer = new DatabaseSync(path, { timeout: 100 });
  assert.throws(() => writer.exec("INSERT INTO outbox (name, data, at) VALUES ('x', '{}', 'now')"), busy);
  // Every `sf` command opens its database this way, after its 5 s busy timeout.
  assert.throws(() => openDb(path), busy);
  holder.exec("ROLLBACK");
  writer.exec("INSERT INTO outbox (name, data, at) VALUES ('x', '{}', 'now')");
  writer.close();
  holder.close();
  healthy(join(dir, "copy.sqlite"));
  console.log("quiet window: backup() under a held write lock ok; a write and openDb got SQLITE_BUSY until release");
}

/** Whether `VACUUM INTO` keeps the rowids that the factory orders by, when there are gaps. */
function rowids() {
  const db = new DatabaseSync(join(root, "rowids.sqlite"));
  db.exec("CREATE TABLE t (x TEXT); INSERT INTO t VALUES ('a'), ('b'), ('c'); DELETE FROM t WHERE x = 'a'");
  db.prepare("VACUUM INTO ?").run(join(root, "rowids-copy.sqlite"));
  const read = (path: string) => {
    const copy = new DatabaseSync(path);
    const ids = copy.prepare("SELECT rowid AS id FROM t ORDER BY rowid").all().map((r) => r.id).join();
    copy.close();
    return ids;
  };
  db.close();
  console.log(`rowids with a gap: source ${read(join(root, "rowids.sqlite"))}, after VACUUM INTO ${read(join(root, "rowids-copy.sqlite"))}`);
}

// ---- Schema upgrades and rollback. "Older" and "newer" code is this code with its exported list of migrations cut or grown. ----

/** A database as an sf with the first `version` migrations left it, holding one order. */
function atVersion(path: string, version: number) {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL; CREATE TABLE schema_version (version INTEGER NOT NULL)");
  for (const migration of migrations.slice(0, version)) db.exec(migration);
  db.prepare("INSERT INTO schema_version VALUES (?)").run(version);
  db.prepare(`INSERT INTO orders (order_id, factory, repo, slug, title, goal, state, branch, definition_hash, created_at,
    updated_at) VALUES ('t/kept', 't', '/r', 'kept', 'Kept', 'g', 'open', 'sf/kept', 'h', 'now', 'now')`).run();
  db.close();
}

/** Version, tables and every row. */
function contents(path: string) {
  const db = new DatabaseSync(path, { readOnly: true });
  const version = Number(db.prepare("SELECT version FROM schema_version").get()!.version);
  const sql = db.prepare("SELECT name, sql FROM sqlite_schema ORDER BY name").all();
  db.close();
  return { version, sql: JSON.stringify(sql), rows: dump(path, root) };
}

/** Runs `run` as an sf that has these further migrations, or with -n, lacks the last n. */
function withMigrations<T>(change: string[] | number, run: () => T): T {
  const saved = [...migrations];
  if (typeof change === "number") migrations.splice(change);
  else migrations.push(...change);
  try {
    return run();
  } finally {
    migrations.splice(0, migrations.length, ...saved);
  }
}

const refusal = (run: () => Db) => {
  let message = "";
  assert.throws(() => run().close(), (error: Error) => Boolean((message = error.message.replaceAll(root, "$ROOT"))));
  return message;
};

async function schema() {
  const latest = migrations.length;
  console.log(`node ${process.version}; schema version of this code: ${latest}`);

  for (let version = 1; version < latest; version++) {
    const path = join(root, `v${version}.sqlite`);
    atVersion(path, version);
    const before = contents(path);
    assert.throws(() => openDbForReading(path), SchemaMismatch);
    assert.deepEqual(contents(path), before, `read-only open changed version ${version}`);
    const db = openDb(path);
    db.prepare("UPDATE orders SET title = 'Written' WHERE order_id = 't/kept'").run();
    db.close();
    openDbForReading(path).close();
    const after = contents(path);
    assert.equal(after.version, latest);
    assert.deepEqual(after.rows.orders!.map((row: any) => [row.order_id, row.title]), [["t/kept", "Written"]]);
  }
  console.log(`older, each of versions 1 to ${latest - 1}: read-only refused and left it as it was; ` +
    "writable upgraded it, kept the order and took a write");

  const newer = join(root, "newer.sqlite");
  atVersion(newer, latest);
  const raw = new DatabaseSync(newer);
  raw.prepare("UPDATE schema_version SET version = ?").run(latest + 1);
  raw.close();
  const stored = contents(newer);
  console.log(`newer (simulated: stored version set to ${latest + 1}):`);
  console.log(`  openDb: ${refusal(() => openDb(newer))}`);
  console.log(`  openDbForReading: ${refusal(() => openDbForReading(newer))}`);
  assert.deepEqual(contents(newer), stored);

  const failing = join(root, "failing.sqlite");
  atVersion(failing, latest - 2);
  const start = contents(failing);
  const bad = "CREATE TABLE drill_extra (x); DELETE FROM orders; SELECT * FROM no_such_table";
  const message = withMigrations([bad], () => refusal(() => openDb(failing)));
  assert.deepEqual(contents(failing), start);
  console.log(`failed migration (two real ones pending, then a bad one): ${message}; version still ${latest - 2}, ` +
    "schema and rows unchanged");

  // A connection that was opened before an upgrade, and the same code opening again after it.
  const shared = join(root, "shared.sqlite");
  const held = openDb(shared);
  const add = "ALTER TABLE orders ADD COLUMN drill_extra TEXT";
  withMigrations([add], () => openDb(shared).close());
  createOrder(held, { factory: "t", repo: "/r", slug: "late", title: "Late", goal: "g", direct: false, definitionHash: "" });
  held.close();
  console.log(`older connection held across a simulated upgrade: its write was ACCEPTED at stored version ${contents(shared).version}`);
  console.log(`the same code opening again: ${refusal(() => openDb(shared))}`);

  // Rollback.
  const live = join(root, "live.sqlite");
  const point = join(root, "recovery-point.sqlite");
  const order = (db: Db, slug: string) => {
    createOrder(db, { factory: "t", repo: "/r", slug, title: slug, goal: "g", direct: false, definitionHash: "" });
    db.prepare("INSERT INTO outbox (name, data, at) VALUES ('drill', ?, 'now')").run(slug);
  };
  const source = openDb(live);
  order(source, "before-snapshot");
  await backup(source, point, { rate: 1_000_000 });
  source.close();
  const snapshot = contents(point);
  withMigrations([add], () => {
    const db = openDb(live);
    order(db, "after-upgrade");
    db.close();
  });
  console.log(`rollback after new writes (upgrade simulated): older code on the live file: ${refusal(() => openDb(live))}`);
  const restored = join(root, "restored.sqlite");
  copyFileSync(point, restored);
  openDb(restored).close();
  const back = contents(restored);
  assert.deepEqual(back, snapshot);
  const now = contents(live);
  const lost = Object.entries(now.rows).flatMap(([table, rows]) => {
    // The added column is null in every row written before the upgrade.
    const kept = new Set(back.rows[table]!.map((row) => JSON.stringify(row)));
    return rows.map((row: any) => {
      const { drill_extra: _, ...old } = row;
      return JSON.stringify(old);
    }).filter((row) => !kept.delete(row)).map((row) => ({ table, row: JSON.parse(row) }));
  }).filter(({ table }) => table !== "schema_version");
  for (const { table, row } of lost) assert.ok(JSON.stringify(row).includes("after-upgrade"), `${table} lost an older row`);
  const count = (tables: typeof now.rows) => Object.values(tables).flat().length;
  assert.equal(count(now.rows) - count(back.rows), lost.length);
  console.log(`restoring the recovery point: older code opens it; equal to the snapshot; rows lost: ${lost.length} ` +
    `(${lost.map(({ table }) => table).join(", ")}), all written after it`);
}

// ---- What a backup must refuse, whether or not a process is alive. ----

/** The proposed refusals on stored rows. Merges, the test line, foreman runs and locks are not here. */
const rowBlockers = (db: Db): string[] => db.prepare(
  `SELECT 'request ' || request_id AS what FROM requests WHERE state = 'running'
   UNION ALL SELECT 'lead run holds ' || order_id FROM orders WHERE lead_pid IS NOT NULL
   UNION ALL SELECT 'attempt ' || attempt_id FROM attempts WHERE
     (result NOT IN ('not_started', 'stopped')
       AND NOT EXISTS (SELECT 1 FROM events WHERE event_id = 'ended:' || attempts.attempt_id))
     OR (result = 'stopped' AND ended_at IS NULL)`,
).all().map((row) => row.what as string);

/**
 * The proposed refusal for a settled attempt whose result file is not there. `sf` commits the row first and writes the
 * file afterwards, by a rename, so a file that is there is complete.
 */
const resultBlockers = (db: Db): string[] => db.prepare(
  `SELECT attempt_id, run_dir FROM attempts
   WHERE allowance IS NOT NULL OR result NOT IN ('running', 'lost', 'stopped') ORDER BY rowid`,
).all().filter((row) => !existsSync(join(row.run_dir as string, "attempt-result.json")))
  .map((row) => `no result file for ${row.attempt_id}`);

const blockers = (db: Db): string[] => [...rowBlockers(db), ...resultBlockers(db)];

/** Settles attempts with `sf`'s own functions and asks in between that commit and the write of the result file. */
async function unwritten() {
  const dir = join(root, "unwritten");
  const db = openDb(join(dir, "sf.sqlite"));
  const rejection = { window: "five_hour", resetsAt: at(300) };
  const rejected = (result: "no_report" | "lost") => (id: string) =>
    settleRejected(db, id, { result, endedAt: at(1), rejection });
  const cases = [
    ["never-started", (id: string) => settleNotStarted(db, id, "no turn began")],
    ["rejected-by-wrapper", rejected("no_report")],
    ["rejected-by-reconcile", rejected("lost")],
  ] as const;
  for (const [slug, settle] of cases) {
    const id = `${slug}/implementer/1`;
    const runDir = join(dir, slug);
    mkdirSync(runDir, { recursive: true });
    createOrder(db, { factory: "t", repo: dir, slug, title: slug, goal: "g", direct: false, definitionHash: "" });
    db.prepare(
      `INSERT INTO tasks (task_id, order_id, n, role, brief, state, checks, created_at, updated_at)
       VALUES (?, ?, 1, 'implementer', 'b', 'running', '[]', 'now', 'now')`,
    ).run(`t/${slug}#1`, `t/${slug}`);
    db.prepare(
      `INSERT INTO attempts (attempt_id, order_id, task_id, starter_pid, run_dir, result, minutes, started_at)
       VALUES (?, ?, ?, 1, ?, 'running', 30, 'now')`,
    ).run(id, `t/${slug}`, `t/${slug}#1`, runDir);
    assert.ok(settle(id), `${slug} was not settled`);
    const file = join(runDir, "attempt-result.json");
    assert.deepEqual(unfinishedAttempts(db), []);
    assert.deepEqual(rowBlockers(db), []);
    const missing = [`no result file for ${id}`];
    assert.deepEqual(blockers(db), missing);
    // What a writer killed in the middle of `writeFileAtomic` leaves.
    writeFileSync(`${file}.partial.tmp`, '{"result":');
    assert.deepEqual(blockers(db), missing);
    await writeFileAtomic(file, `${JSON.stringify({ result: "synthetic" })}\n`);
    assert.deepEqual(blockers(db), []);
    const row = db.prepare("SELECT result FROM attempts WHERE attempt_id = ?").get(id)!;
    console.log(`${slug} (${row.result}), settled and not yet written: rows alone pass; refused without the file and ` +
      "with a partial one; passes with the whole file");
  }
  db.close();
}

async function preflight() {
  const dir = join(root, "preflight");
  const db = openDb(join(dir, "sf.sqlite"));
  const dead = spawnSync(process.execPath, ["-e", ""], { env: {} }).pid;
  createOrder(db, { factory: "t", repo: dir, slug: "w", title: "w", goal: "g", direct: false, definitionHash: "" });
  db.prepare(
    "INSERT INTO requests (request_id, repo, text, state, runner_pid, created_at, updated_at) VALUES ('req', ?, 't', 'running', ?, 'now', 'now')",
  ).run(dir, dead);
  db.prepare("UPDATE orders SET lead_pid = ?").run(dead);
  // A wake that was killed after hc made the terminal: the row has none, and its event is not settled.
  db.prepare("INSERT INTO events (event_id, order_id, kind, payload, created_at) VALUES ('e', 't/w', 'input', '{}', 'now')").run();
  db.prepare(
    `INSERT INTO tasks (task_id, order_id, n, role, brief, state, checks, created_at, updated_at)
     VALUES ('t/w#1', 't/w', 1, 'implementer', 'b', 'running', '[]', 'now', 'now')`,
  ).run();
  db.prepare(
    `INSERT INTO attempts (attempt_id, order_id, task_id, event_id, starter_pid, run_dir, result, minutes, started_at)
     VALUES ('w/implementer/1', 't/w', 't/w#1', 'e', ?, ?, 'running', 30, 'now')`,
  ).run(dead, dir);
  assert.deepEqual(unfinishedAttempts(db), []);
  assert.ok(heldForLead(db, "t/w"));
  const found = blockers(db);
  assert.deepEqual(found, ["request req", "lead run holds t/w", "attempt w/implementer/1"]);
  console.log("dead runner, dead lead, claimed attempt with no terminal and an unsettled event:");
  console.log(`  unfinishedAttempts: ${unfinishedAttempts(db).length} rows`);
  console.log(`  the proposed queries refuse: ${found.join("; ")}`);
  db.close();
  await unwritten();
}

// ---- The drill. ----

async function drill() {
  const a = placeOf(join(root, "place-a"));
  const b = placeOf(join(root, "place-b"));
  const saved = join(root, "backup");
  console.log(`node ${process.version}`);
  const source = seed(a);
  assertIdle(source);
  const started = Date.now();
  const before = capture(a);
  const expected = dump(a.db, a.path);
  const beforeRefs = refs(a);

  const wal = statSync(`${a.db}-wal`).size;
  assert.ok(wal > 0, "the WAL is empty");
  console.log(`backup with an open connection, WAL ${wal} bytes, main file ${statSync(a.db).size} bytes`);
  const mainOnly = join(root, "main-only.sqlite");
  copyFileSync(a.db, mainOnly);
  await takeBackup(source, a, saved);
  source.close();

  renameSync(a.path, `${a.path}.gone`);
  assert.ok(!existsSync(a.path));
  const inBackup = naming(join(saved, "db/sf.sqlite"), {
    state: join(saved, "state"), config: join(saved, "config"), transcripts: join(saved, "transcripts"),
  }, a.path);
  console.log(`columns naming the old root in the backup: ${inBackup.columns.join(" ")}`);
  assert.deepEqual(inBackup.columns.filter((c) => !relocated.columns.includes(c)), [], "undocumented columns");
  const known = [...relocated.files, ...relocated.history];
  assert.deepEqual(inBackup.files.filter((f) => !known.some((p) => p.test(f))), [], "undocumented files");

  restore(saved, b);
  const after = capture(b);
  const elapsed = () => (Date.now() - started) / 60_000;
  assert.deepEqual(differences(before, after, elapsed()), []);
  assert.deepEqual(dump(b.db, b.path), expected, "database rows");
  assert.equal(refs(b), beforeRefs, "refs");
  assert.equal(git(b, "status", "--porcelain"), "");
  healthy(b.db);
  const count = sameFiles(saved, b, a.path);
  const left = naming(b.db, { state: b.state, config: b.config, transcripts: b.claude }, a.path);
  assert.deepEqual(left.columns, [], "columns still naming the old root");
  assert.deepEqual(left.files.filter((f) => !relocated.history.some((p) => p.test(f))), [], "files still naming the old root");
  console.log(`restore: roster and timing equal, ${Object.values(expected).flat().length} rows equal, ` +
    `${beforeRefs.split("\n").length} refs equal, ${count} files equal, integrity_check ok, foreign_key_check empty`);
  console.log(`history files that still name the old root: ${left.files.length}`);
  for (const t of after.timing.timings) {
    console.log(`  ${t.id} ${t.state} floor ${t.floorMinutes} handoff ${t.handoffMinutes} changedLines ${t.changedLines}`);
  }

  const bare = placeOf(join(root, "no-transcripts"));
  restore(saved, bare);
  rmSync(bare.claude, { recursive: true });
  assert.deepEqual(differences(before, capture(bare), elapsed()), []);
  console.log("restore without transcripts: roster and timing equal");

  const grown = structuredClone(after);
  grown.timing.timings.find((t: any) => t.state === "blocked").floorMinutes += 10;
  assert.ok(differences(before, grown, elapsed()).length, "a floor time grown by 10 min was accepted");
  console.log("control, 10 minutes added to a blocked order's floor time: detected");

  // Controls: each damages its own restore of the same backup.
  const damaged = (name: string, damage: (place: Place) => void, dbFile?: string) => {
    const place = placeOf(join(root, name));
    restore(saved, place, dbFile);
    damage(place);
    const found = differences(before, capture(place), elapsed());
    assert.ok(found.length, `${name} was not detected`);
    console.log(`control, ${name}: ${found.length} differences, first: ${found[0]}`);
    return place;
  };
  const sql = (statement: (db: Db) => void) => (place: Place) => {
    const db = openDb(place.db);
    statement(db);
    db.close();
  };
  damaged("deleted-gate-run", sql((db) => db.exec("DELETE FROM gate_runs WHERE order_id = 't/land'")));
  damaged("deleted-order", sql((db) => dropRecords(db, ["t/solo"])));
  damaged("changed-token-count", sql((db) => db.exec("UPDATE attempts SET output_tokens = output_tokens + 1 WHERE attempt_id = 'solo/implementer/1'")));
  damaged("missing-landed-commits", (place) => {
    git(place, "checkout", "-q", "-B", "main", git(place, "rev-list", "--max-parents=0", "main"));
    for (const ref of refs(place).split("\n").map((line) => line.split(" ")[0]!)) {
      if (ref !== "refs/heads/main") git(place, "update-ref", "-d", ref);
    }
    rmSync(join(place.repo, ".git/FETCH_HEAD"), { force: true });
    rmSync(join(place.repo, ".git/ORIG_HEAD"), { force: true });
    git(place, "reflog", "expire", "--expire=now", "--all");
    git(place, "gc", "-q", "--prune=now");
  });
  const short = damaged("main-file-only-copy", () => {}, mainOnly);
  const lost = dump(short.db, short.path);
  console.log("  main-file-only copy, rows kept of rows in the source:", Object.entries(expected)
    .filter(([table, rows]) => lost[table]!.length !== rows.length)
    .map(([table, rows]) => `${table} ${lost[table]!.length}/${rows.length}`).join(", "));
  healthy(short.db);
  console.log("  its integrity_check is ok all the same");

  rowids();
  await activity();
  await quietWindow();
  const calls = existsSync(stubLog) ? readFileSync(stubLog, "utf8") : "";
  assert.equal(calls, "", `stubs were called:\n${calls}`);
  console.log("stub calls (hc, wt, pi, claude, ai-memory): 0");
  if (process.argv.includes("--json")) {
    for (const [name, json] of [["before", before], ["after", after]] as const) {
      console.log(`${name} roster ${JSON.stringify(json.roster)}`);
      console.log(`${name} timing ${JSON.stringify(json.timing)}`);
    }
  }
}

// ---- `admission`: what keeps a work repository and a personal account apart today (Answer 5, work and personal). ----

async function admission() {
  const home = join(root, "home");
  const at = (...parts: string[]) => join(root, ...parts);
  for (const dir of ["home", "work/repo", "work/repo.sf-order", "personal/repo", "elsewhere/repo", "work/copy-of-personal"]) {
    mkdirSync(at(dir), { recursive: true });
  }
  symlinkSync(at("personal/repo"), at("work/link-to-personal"));
  const load = async (name: string, config: object) => {
    put(at(name, "config.yaml"), JSON.stringify(config));
    return loadUserConfig(at(name));
  };
  const accounts = { "acme-work": { env: { CLAUDE_CONFIG_DIR: at("signin-a") } }, "me-personal": {} };
  const work = { "acme-work": accounts["acme-work"] };
  const ask = (config: Awaited<ReturnType<typeof load>>, account: string, dir: string) => {
    const problem = checkAccount(config, account, at(dir));
    console.log(`  ${account.padEnd(12)} ${dir.padEnd(24)} ${problem ? `refused: ${problem.message.replaceAll(root, "$ROOT")}` : "ADMITTED"}`);
    return !problem;
  };

  console.log("two trees, two accounts (one config for both sides):");
  const trees = await load("trees", {
    accounts, trees: [{ path: at("work"), accounts: ["acme-work"] }, { path: at("personal"), accounts: ["me-personal"] }],
  });
  assert.equal(ask(trees, "acme-work", "work/repo"), true);
  assert.equal(ask(trees, "me-personal", "work/repo"), false);
  assert.equal(ask(trees, "acme-work", "personal/repo"), false);
  assert.equal(ask(trees, "me-personal", "work/link-to-personal"), true);
  assert.equal(ask(trees, "me-personal", "elsewhere/repo"), true);
  assert.equal(ask(trees, "acme-work", "elsewhere/repo"), true);

  console.log("work installation: only the work account, no trees:");
  const only = await load("only", { accounts: work });
  assert.equal(ask(only, "me-personal", "personal/repo"), false);
  assert.equal(ask(only, "acme-work", "personal/repo"), true);

  console.log("work installation with a tree / that allows nothing, and the work tree:");
  const closed = await load("closed", {
    accounts: work, trees: [{ path: "/", accounts: [] }, { path: at("work"), accounts: ["acme-work"] }],
  });
  assert.equal(ask(closed, "acme-work", "work/repo"), true);
  assert.equal(ask(closed, "acme-work", "work/repo.sf-order"), true);
  assert.equal(ask(closed, "acme-work", "personal/repo"), false);
  assert.equal(ask(closed, "acme-work", "elsewhere/repo"), false);
  assert.equal(ask(closed, "acme-work", "work/link-to-personal"), false);
  assert.equal(ask(closed, "acme-work", "work/copy-of-personal"), true);

  console.log("the same, with the tree set to the repository instead of its parent:");
  const narrow = await load("narrow", {
    accounts: work, trees: [{ path: "/", accounts: [] }, { path: at("work/repo"), accounts: ["acme-work"] }],
  });
  assert.equal(ask(narrow, "acme-work", "work/repo"), true);
  assert.equal(ask(narrow, "acme-work", "work/repo.sf-order"), false);

  console.log("an account is a name: the work account pointed at the personal sign-in folder:");
  const relabelled = await load("relabelled", {
    accounts: { "acme-work": { env: { CLAUDE_CONFIG_DIR: at("signin-personal") } } },
    trees: [{ path: "/", accounts: [] }, { path: at("work"), accounts: ["acme-work"] }],
  });
  assert.equal(ask(relabelled, "acme-work", "work/repo"), true);

  console.log("launchEnvironment, which every attempt calls again:");
  const inherited = Object.fromEntries(["ANTHROPIC_API_KEY", "CLAUDE_CONFIG_DIR", "PI_CODING_AGENT_DIR", "HC_SESSION",
    "GH_TOKEN", "SSH_AUTH_SOCK"].map((name) => [name, "synthetic-personal"]));
  assert.throws(() => launchEnvironment(closed, { account: "acme-work", secrets: [] }, inherited, { dir: at("personal/repo") }));
  console.log("  in personal/repo: throws");
  const env = launchEnvironment(closed, { account: "acme-work", secrets: [] }, inherited, { dir: at("work/repo") });
  console.log(`  in work/repo, still the inherited value: ${Object.keys(inherited).filter((k) => env[k] === inherited[k]).join(", ")}`);
  console.log(`  CLAUDE_CONFIG_DIR: ${env.CLAUDE_CONFIG_DIR!.replace(root, "$ROOT")}`);

  console.log("where pi's sign-in and the default state come from:");
  process.env.HOME = home;
  const link = readlinkSync(join(agentDir(at("state")), "auth.json"));
  console.log(`  agentDir(state) links auth.json to ${link.replace(root, "$ROOT")}; it takes no account`);
  console.log(`  statePaths({ HOME }).top = ${statePaths({ HOME: home }).top.replace(root, "$ROOT")}`);
  assert.equal(link, join(home, ".pi/agent/auth.json"));

  console.log("a detached signature over a made-up release file, with throwaway keys:");
  const keygen = (args: string[], input?: string) =>
    spawnSync("/usr/bin/ssh-keygen", args, { cwd: home, env: { HOME: home }, input, encoding: "utf8" });
  for (const key of ["publisher", "other"]) assert.equal(keygen(["-q", "-t", "ed25519", "-N", "", "-f", at(key)]).status, 0);
  put(at("allowed"), `publisher ${readFileSync(at("publisher.pub"), "utf8")}`);
  put(at("release.tar"), "made-up release\n");
  const sign = (key: string) => {
    rmSync(at("release.tar.sig"), { force: true });
    assert.equal(keygen(["-Y", "sign", "-f", at(key), "-n", "sf-release", at("release.tar")]).status, 0);
  };
  const verify = (data: string) =>
    keygen(["-Y", "verify", "-f", at("allowed"), "-I", "publisher", "-n", "sf-release", "-s", at("release.tar.sig")], data).status;
  sign("publisher");
  const results = { good: verify("made-up release\n"), changedFile: verify("made-up release!\n"), otherKey: 0 };
  sign("other");
  results.otherKey = verify("made-up release\n")!;
  console.log(`  exit status: ${JSON.stringify(results)}`);
  assert.equal(results.good, 0);
  assert.notEqual(results.changedFile, 0);
  assert.notEqual(results.otherKey, 0);
}

try {
  await (process.argv[2] === "schema" ? schema() : process.argv[2] === "admission" ? admission()
    : process.argv[2] === "preflight" ? preflight() : drill());
  console.log("PASS");
} catch (error) {
  console.error(error);
  console.log("FAIL");
  process.exitCode = 1;
} finally {
  if (keep) console.log(`kept ${root}`);
  else rmSync(root, { recursive: true, force: true });
}
