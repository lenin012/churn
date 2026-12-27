import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createOrder, type Db, openDb, recordGateRun } from "../src/db.ts";

const cli = fileURLToPath(new URL("../src/main.ts", import.meta.url));
const root = realpathSync(mkdtempSync(join(tmpdir(), "sf-timing-")));
after(() => rmSync(root, { recursive: true, force: true }));
const repo = join(root, "repo");
const database = join(root, "state/projects/t/sf.sqlite");
const env = {
  PATH: process.env.PATH!,
  HOME: root,
  SF_STATE_DIR: join(root, "state"),
  SF_CONFIG_DIR: join(root, "config"),
  HC_SESSION: "sf-timing-test",
};

const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trim();
function commit(file: string, lines: number, message: string) {
  writeFileSync(join(repo, file), "line\n".repeat(lines));
  git("add", file);
  git("commit", "-q", "-m", message);
  return git("rev-parse", "HEAD");
}
const worked = (slug: string, attempt: string, file: string, lines: number) =>
  commit(file, lines, `change ${file}\n\nWork order ${slug}, attempt ${slug}/${attempt}.`);

mkdirSync(repo);
git("init", "-q", "-b", "main");
git("config", "user.name", "test");
git("config", "user.email", "test@example.invalid");
git("config", "commit.gpgsign", "false");
commit("base", 50, "base");
const one = worked("one", "implementer/1", "a", 3);
// A retry rewrites the same file: the landed diff counts its lines once.
const oneAgain = worked("one", "implementer/2", "a", 4);
const two = worked("two", "implementer/1", "b", 5);
const fix = worked("land", "tester-fixer/1", "c", 2);

const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 10, minute)).toISOString();

function attempt(db: Db, orderId: string, role: string, n: number, from: number, to: number | null, head?: string) {
  const id = `${orderId.slice(2)}/${role}/${n}`;
  const taskId = `${orderId}#${role}${n}`;
  const task = Number(db.prepare("SELECT COUNT(*) AS n FROM tasks WHERE order_id = ?").get(orderId)!.n) + 1;
  db.prepare(
    `INSERT INTO tasks (task_id, order_id, n, role, brief, state, checks, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'b', 'passed', '[]', ?, ?)`,
  ).run(taskId, orderId, task, role, at(from), at(from));
  db.prepare(
    `INSERT INTO attempts (attempt_id, order_id, task_id, starter_pid, run_dir, result, minutes, started_at, ended_at,
       base_commit, head_commit) VALUES (?, ?, ?, 1, '/nowhere', ?, 30, ?, ?, 'base', ?)`,
  ).run(id, orderId, taskId, to === null ? "running" : "reported", at(from), to === null ? null : at(to), head ?? null);
}

function order(db: Db, slug: string, created: number, merged?: [commit: string, minute: number]) {
  createOrder(db, { factory: "t", repo, slug, title: `The ${slug}`, goal: "g", direct: false, definitionHash: "" });
  db.prepare("UPDATE orders SET created_at = ?, updated_at = ? WHERE order_id = ?").run(at(created), at(created), `t/${slug}`);
  if (!merged) return;
  db.prepare("UPDATE orders SET state = 'merged', merged_commit = ? WHERE order_id = ?").run(merged[0], `t/${slug}`);
  db.prepare("INSERT INTO outbox (name, data, at) VALUES ('order.merged', ?, ?)")
    .run(JSON.stringify({ id: `t/${slug}` }), at(merged[1]));
}

const db = openDb(database);
db.prepare("INSERT INTO requests (request_id, repo, text, state, runner_pid, created_at, updated_at) VALUES ('req', ?, 't', 'handed_in', 1, ?, ?)")
  .run(repo, at(0), at(0));
order(db, "one", 0, [oneAgain, 12]);
order(db, "two", 0, [two, 14]);
order(db, "land", 0, [fix, 40]);
db.prepare(
  `INSERT INTO features (request_id, repo, title, target, brief, created_at, landing_order_id)
   VALUES ('req', ?, 'Both things', 'sf-feature/both', '{}', ?, 't/land')`,
).run(repo, at(0));
for (const slug of ["one", "two"]) {
  db.prepare("INSERT INTO feature_slices (order_id, feature_id, slice_id) VALUES (?, 'req', ?)").run(`t/${slug}`, slug);
}
// Two implementers overlap from minute 4 to 8. Nothing runs from 0 to 2, 10 to 20, 28 to 30 and 36 to 40.
attempt(db, "t/one", "implementer", 1, 2, 8, one);
attempt(db, "t/one", "implementer", 2, 8, 10, oneAgain);
attempt(db, "t/two", "implementer", 1, 4, 8, two);
attempt(db, "t/land", "tester-fixer", 1, 20, 28, fix);
recordGateRun(db, "t/land", "test", fix, at(30));
db.prepare("UPDATE gate_runs SET ended_at = ?").run(at(36));
// A standalone order that merged before gate runs were recorded, and one still at work.
order(db, "old", 50, [fix, 60]);
attempt(db, "t/old", "planner", 1, 51, 55);
order(db, "busy", 70);
attempt(db, "t/busy", "implementer", 1, 71, null);
db.close();

function sf(...args: string[]) {
  const result = spawnSync(process.execPath, [cli, "timing", ...args], { cwd: repo, env, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

const feature = {
  id: "req",
  kind: "feature",
  title: "Both things",
  orders: ["t/one", "t/two", "t/land"],
  state: "merged",
  floorMinutes: 40,
  roles: {
    implementer: { runs: 3, sessions: null, minutes: 12, running: 0, unmeasured: 0 },
    "tester-fixer": { runs: 1, sessions: null, minutes: 8, running: 0, unmeasured: 0 },
  },
  handoffMinutes: 18,
  gateMinutes: 6,
  peakWorkers: 2,
  changedLines: 11,
};

test("a feature counts its slices and landing order once, and any of them names it", () => {
  for (const id of ["req", "t/one", "t/land"]) assert.deepEqual(JSON.parse(sf(id, "--json")).timings, [feature]);
});

test("the text says what the JSON says", () => {
  assert.equal(sf("req"), `Both things  (feature req), merged
  floor time      40 min
  implementer     12 min in 3 runs
  tester-fixer    8 min in 1 run
  handoffs        18 min
  final gate      6 min
  peak workers    2
  changed lines   11
`);
});

test("without an id it lists the project, and tells missing data from none", () => {
  const { timings } = JSON.parse(sf("--json"));
  assert.deepEqual(timings.map((t: { id: string }) => t.id), ["req", "t/old", "t/busy"]);
  assert.deepEqual(timings[0], feature);
  const [, old, busy] = timings;
  assert.equal(old.gateMinutes, null);
  assert.equal(old.changedLines, null);
  assert.equal(busy.state, "open");
  assert.equal(busy.roles.implementer.running, 1);
  const printed = sf();
  assert.match(printed, /handoffs +6 min, final gate included\n +final gate +unavailable: not recorded/);
  assert.match(printed, /1 still running[\s\S]+final gate +none yet[\s\S]+changed lines +not landed/);
});

test("reading changes nothing", () => {
  const before = readFileSync(database);
  sf();
  sf("t/busy", "--json");
  assert.deepEqual(readFileSync(database), before);
});

test("an unknown id is refused", () => {
  const result = spawnSync(process.execPath, [cli, "timing", "t/none"], { cwd: repo, env, encoding: "utf8" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /no feature or work order t\/none/);
});
