import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { statePaths } from "@churn/journal";
import { isKilled, requestList } from "../../src/curate.ts";
import {
  claimAttempt, createOrder, createRequest, type Db, finishRequest, migrations, openDb, openDbForReading, readSnapshot,
  recordRepos, requestRows, rosterRows, timingRecords,
} from "../../src/db.ts";
import { rosterOf } from "../../src/roster.ts";
import { readDbs } from "../../src/state.ts";
import { measure, timingGroups } from "../../src/timing.ts";

const cli = fileURLToPath(new URL("../../src/main.ts", import.meta.url));
const root = realpathSync(mkdtempSync(join(tmpdir(), "churn-dashboard-read-")));
after(() => rmSync(root, { recursive: true, force: true }));
process.env.HOME = root;
process.env.CHURN_CONFIG_DIR = join(root, "config");
process.env.HC_SESSION = "churn-dashboard-read-test";

const repo = join(root, "repo");
mkdirSync(repo);
execFileSync("git", ["-C", repo, "init", "-q", "-b", "main"]);

/** A state directory of its own for one test, which does not exist yet. */
function freshState() {
  process.env.CHURN_STATE_DIR = join(root, randomUUID());
  return process.env.CHURN_STATE_DIR;
}

const project = (name: string) => statePaths(process.env, name).db;

function order(db: Db, slug: string) {
  return createOrder(db, { factory: "t", repo, slug, title: `The ${slug}`, goal: "g", direct: false, definitionHash: "" });
}

function cliJson(args: string[]) {
  const result = spawnSync(process.execPath, [cli, ...args], { cwd: repo, env: process.env, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

/** A request whose runner is gone. */
function killedRequest(db: Db) {
  const requestId = createRequest(db, { repo, text: "killed" });
  // A process that has ended.
  const { pid } = spawnSync(process.execPath, ["-e", ""]);
  db.prepare("UPDATE requests SET runner_pid = ? WHERE request_id = ?").run(pid!, requestId);
  return requestId;
}

test("the roster of a read equals that of a writer connection", async () => {
  const state = freshState();
  const db = openDb(project("t"));
  order(db, "one");
  claimAttempt(db, {
    factory: "t", repo, slug: "two", title: "The two", goal: "g", definitionHash: "", role: "implementer", checks: [],
    minutes: 30, lastRunDir: 0, runDir: (id) => `/nowhere/${id}`,
  });
  const written = await rosterOf(rosterRows(db), state);
  db.close();

  const { found, unread } = readDbs(rosterRows);
  assert.deepEqual(unread, []);
  assert.deepEqual(await rosterOf(found.flat(), state), written);
  assert.equal(written.repos[0]!.orders.length, 2);
  assert.deepEqual(readDbs(recordRepos).found, [[repo]]);
});

test("the request list and the measured groups equal what the commands print", () => {
  freshState();
  const db = openDb(project("t"));
  const requestId = createRequest(db, { repo, text: "rough words" });
  finishRequest(db, requestId, { kind: "questions", questions: [{ question: "which?" }] } as never);
  createRequest(db, { repo, text: "still running" });
  const { orderId } = order(db, "one");
  db.prepare("UPDATE orders SET state = 'merged', updated_at = ? WHERE order_id = ?").run(new Date().toISOString(), orderId);
  db.close();

  assert.deepEqual(requestList(readDbs(requestRows).found.flat()), cliJson(["curate", "list", "--json"]).requests);
  const timings = readDbs(timingRecords).found.flatMap((records) =>
    [...timingGroups(records.orders).values()].map((group) => measure(group, records, Date.now())));
  assert.equal(timings.length, 1);
  assert.deepEqual(timings, cliJson(["timing", "--json"]).timings);
});

test("a read changes no byte, and leaves a killed request running", async () => {
  const state = freshState();
  const path = project("t");
  const db = openDb(path);
  order(db, "one");
  const requestId = killedRequest(db);
  db.close();
  const before = readFileSync(path);

  await rosterOf(readDbs(rosterRows).found.flat(), state);
  readDbs(timingRecords);
  readDbs(recordRepos);
  const [row] = readDbs(requestRows).found.flat();

  assert.equal(row!.requestId, requestId);
  assert.equal(row!.state, "running");
  assert.equal(isKilled(row!), true);
  assert.deepEqual(readFileSync(path), before);
});

test("a read does not wait for a writer, and sees only what is committed", () => {
  freshState();
  const writer = openDb(project("t"));
  writer.exec("BEGIN IMMEDIATE");
  createRequest(writer, { repo, text: "uncommitted" });

  const started = Date.now();
  const during = readDbs(requestRows);
  // Less than the busy timeout of a connection.
  assert.ok(Date.now() - started < 4_000);
  assert.deepEqual(during, { found: [[]], unread: [] });

  writer.exec("COMMIT");
  assert.equal(readDbs(requestRows).found.flat().length, 1);
  writer.close();
});

test("the reads of one snapshot agree although a writer committed between them", () => {
  freshState();
  const writer = openDb(project("t"));
  createRequest(writer, { repo, text: "first" });
  const reader = openDbForReading(project("t"));

  const counts = readSnapshot(reader, () => {
    const first = requestRows(reader).length;
    createRequest(writer, { repo, text: "second" });
    return [first, requestRows(reader).length];
  });

  assert.deepEqual(counts, [1, 1]);
  assert.equal(reader.isTransaction, false);
  assert.equal(requestRows(reader).length, 2);
  reader.close();
  writer.close();
});

test("a database that cannot be read is named, and the others are read", () => {
  freshState();
  const setVersion = (path: string, version: number) => {
    openDb(path).close();
    const db = new DatabaseSync(path);
    db.prepare("UPDATE schema_version SET version = ?").run(version);
    db.close();
  };
  const healthy = openDb(statePaths(process.env).db);
  order(healthy, "one");
  healthy.close();
  setVersion(project("older"), migrations.length - 1);
  setVersion(project("newer"), migrations.length + 1);
  mkdirSync(dirname(project("garbage")), { recursive: true });
  writeFileSync(project("garbage"), "not a database\n".repeat(100));

  const { found, unread } = readDbs(rosterRows);

  assert.equal(found.flat().length, 1);
  assert.deepEqual(
    Object.fromEntries(unread.map(({ path, kind }) => [path, kind])),
    { [project("older")]: "older", [project("newer")]: "newer", [project("garbage")]: "unreadable" },
  );
  const older = new DatabaseSync(project("older"), { readOnly: true });
  assert.equal(older.prepare("SELECT version FROM schema_version").get()!.version, migrations.length - 1);
  older.close();
});

test("with no state directory, a read finds nothing and creates nothing", () => {
  const state = freshState();
  assert.deepEqual(readDbs(rosterRows), { found: [], unread: [] });
  assert.equal(existsSync(state), false);
});
