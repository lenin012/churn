import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { readCodexSettlement } from "@churn/agents";
import { addPiRun, createOrder, type Db, openDb, recordGateRun, recordResult, setDefaultLanding } from "../../src/db.ts";

const cli = fileURLToPath(new URL("../../src/main.ts", import.meta.url));
const root = realpathSync(mkdtempSync(join(tmpdir(), "churn-timing-")));
after(() => rmSync(root, { recursive: true, force: true }));
const repo = join(root, "repo");
const database = join(root, "state/projects/t/churn.sqlite");
const env = {
  PATH: process.env.PATH!,
  HOME: root,
  CHURN_STATE_DIR: join(root, "state"),
  CHURN_CONFIG_DIR: join(root, "config"),
  HC_SESSION: "churn-timing-test",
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

/** resumed, fresh input, cache read, cache creation, output, refused calls. */
type Recorded = (number | null)[];

function attempt(db: Db, orderId: string, role: string, n: number, from: number, to: number | null, head?: string,
  recorded: Recorded = [null, null, null, null, null, null]) {
  const id = `${orderId.slice(2)}/${role}/${n}`;
  const taskId = `${orderId}#${role}${n}`;
  const task = Number(db.prepare("SELECT COUNT(*) AS n FROM tasks WHERE order_id = ?").get(orderId)!.n) + 1;
  db.prepare(
    `INSERT INTO tasks (task_id, order_id, n, role, brief, state, checks, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'b', 'passed', '[]', ?, ?)`,
  ).run(taskId, orderId, task, role, at(from), at(from));
  db.prepare(
    `INSERT INTO attempts (attempt_id, order_id, task_id, starter_pid, run_dir, result, minutes, started_at, ended_at,
       base_commit, head_commit, resumed, input_tokens, cache_read_tokens, cache_creation_tokens, output_tokens,
       refused_calls) VALUES (?, ?, ?, 1, '/nowhere', ?, 30, ?, ?, 'base', ?, ?, ?, ?, ?, ?, ?)`,
  ).run(id, orderId, taskId, to === null ? "running" : "reported", at(from), to === null ? null : at(to), head ?? null,
    ...recorded);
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
setDefaultLanding(db, "t/land", {
  attemptId: "a", target: "main", commit: fix, homeCommit: null, changedLines: 11, firstPass: true,
});
db.prepare(
  `INSERT INTO features (request_id, repo, title, target, brief, created_at, landing_order_id)
   VALUES ('req', ?, 'Both things', 'churn-feature/both', '{}', ?, 't/land')`,
).run(repo, at(0));
for (const slug of ["one", "two"]) {
  db.prepare("INSERT INTO feature_slices (order_id, feature_id, slice_id) VALUES (?, 'req', ?)").run(`t/${slug}`, slug);
}
// Two implementers overlap from minute 4 to 8. Nothing runs from 0 to 2, 10 to 20, 28 to 30 and 36 to 40.
attempt(db, "t/one", "implementer", 1, 2, 8, one, [0, 100, 800, 100, 50, 2]);
attempt(db, "t/one", "implementer", 2, 8, 10, oneAgain, [1, 10, 900, 40, 20, 0]);
attempt(db, "t/two", "implementer", 1, 4, 8, two);
attempt(db, "t/land", "tester-fixer", 1, 20, 28, fix, [1, null, null, null, null, 0]);
recordGateRun(db, "t/land", "test", fix, at(30));
db.prepare("UPDATE gate_runs SET ended_at = ?").run(at(36));
// A standalone order that merged before gate runs were recorded, and one still at work.
order(db, "old", 50, [fix, 60]);
attempt(db, "t/old", "planner", 1, 51, 55, undefined, [0, 0, 0, 0, 5, 0]);
order(db, "busy", 70);
attempt(db, "t/busy", "implementer", 1, 71, null);
// One lifetime measured as zero, and then lifetimes that were not recorded.
order(db, "split", 80);
attempt(db, "t/split", "planner", 1, 81, 82, undefined, [0, 1, 2, 30, 4, 0]);
attempt(db, "t/split", "reviewer", 1, 83, 84, undefined, [0, 5, 6, 70, 8, 0]);
db.exec(`UPDATE attempts SET cache_creation_5m_tokens = 30, cache_creation_1h_tokens = 0
  WHERE attempt_id = 'split/planner/1'`);
db.exec(`UPDATE attempts SET model = 'claude-sonnet-5-6' WHERE order_id = 't/one';
  UPDATE attempts SET cache_creation_5m_tokens = 60, cache_creation_1h_tokens = 40
    WHERE attempt_id = 'one/implementer/1'`);
db.exec(`UPDATE attempts SET prompt_cache_ttl = '5m' WHERE order_id = 't/one' OR attempt_id = 'split/planner/1'`);
const times = { startedAt: at(0), endedAt: at(1) };
addPiRun(db, {
  runId: "curator", kind: "curator", requestId: "req", model: "claude-sonnet-5-6",
  tokens: { input: 1000, cacheRead: 0, cacheCreation: 0, output: 100 }, ...times,
});
addPiRun(db, {
  runId: "foreman", kind: "foreman", orderId: "t/land", model: "unlisted-model",
  tokens: { input: 5, cacheRead: 0, cacheCreation: 0, output: 5 }, ...times,
});
db.close();

function churn(...args: string[]) {
  const result = spawnSync(process.execPath, [cli, "timing", ...args], { cwd: repo, env, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

const tokens = (input: number, cacheRead: number, cacheCreation: number, output: number) =>
  ({ input, cacheRead, cacheCreation, output });
const usage = (counted: ReturnType<typeof tokens> | null, refusedCalls: number | null, missingTokenRuns = 0,
  missingRefusalRuns = 0) => ({ tokens: counted, refusedCalls, missingTokenRuns, missingRefusalRuns });
const implementerTokens = tokens(110, 1700, 140, 70);

const feature = {
  id: "req",
  kind: "feature",
  title: "Both things",
  orders: ["t/one", "t/two", "t/land"],
  state: "merged",
  floorMinutes: 40,
  roles: {
    implementer: {
      runs: 3, sessions: null, minutes: 12, running: 0, unmeasured: 0,
      usage: usage(implementerTokens, 2, 1, 1),
      wrongLifetimeRuns: 1, wrongLifetimeTokens: 40,
      cold: { runs: 1, minutes: 6, usage: usage(tokens(100, 800, 100, 50), 2) },
      resumed: { runs: 1, minutes: 2, usage: usage(tokens(10, 900, 40, 20), 0) },
    },
    "tester-fixer": {
      runs: 1, sessions: null, minutes: 8, running: 0, unmeasured: 0, usage: usage(null, 0, 1),
      wrongLifetimeRuns: 0, wrongLifetimeTokens: 0,
    },
  },
  handoffMinutes: 18,
  gateMinutes: 6,
  peakWorkers: 2,
  changedLines: 11,
  firstPass: true,
  usage: { ...usage(implementerTokens, 2, 2, 1), cacheReadShare: 0.872 },
  lifetime: {
    runs: 6,
    tokens: tokens(1115, 1700, 140, 175),
    listPriceUsd: 0.0045,
    listPriceUsdByKind: tokens(0.00222, 0.00017, 0.00041, 0.0017),
    partial: true,
    unpricedRuns: 3,
    missingTokenRuns: 2,
    lowerBoundRuns: 0,
    missingModelRuns: 2,
    fiveMinuteRateRuns: 1,
    oneHourRateRuns: 0,
    recordedModelRuns: 3,
    restoredModelRuns: 0,
    inferredModelRuns: 0,
    missingPriceModels: ["unlisted-model"],
  },
};

/** The timings of the JSON output, with dollars to nine places: they are not rounded there. */
const timingsOf = (output: string) =>
  JSON.parse(output, (_, value) => (typeof value === "number" && !Number.isInteger(value) ? Number(value.toFixed(9)) : value))
    .timings;

const recorded = (input: number, cacheRead: number, cacheCreation: number, cacheCreation5m: number | null,
  cacheCreation1h: number | null, output: number) =>
  ({ input, cacheRead, cacheCreation, cacheCreation5m, cacheCreation1h, output });
const attempts = [
  { id: "one/implementer/1", role: "implementer", tokens: recorded(100, 800, 100, 60, 40, 50) },
  { id: "one/implementer/2", role: "implementer", tokens: recorded(10, 900, 40, null, null, 20) },
  { id: "two/implementer/1", role: "implementer", tokens: null },
  { id: "land/tester-fixer/1", role: "tester-fixer", tokens: null },
];

test("a feature counts its slices, landing order and curator once, and any of them names it", () => {
  for (const id of ["req", "t/one", "t/two", "t/land"]) {
    assert.deepEqual(timingsOf(churn(id, "--json")), [{ ...feature, attempts }]);
  }
});

test("a named order lists each attempt, and tells a zero lifetime from one not recorded", () => {
  assert.deepEqual(timingsOf(churn("t/split", "--json"))[0].attempts, [
    { id: "split/planner/1", role: "planner", tokens: recorded(1, 2, 30, 30, 0, 4) },
    { id: "split/reviewer/1", role: "reviewer", tokens: recorded(5, 6, 70, null, null, 8) },
  ]);
  const { planner } = timingsOf(churn("t/split", "--json"))[0].roles;
  assert.deepEqual([planner.wrongLifetimeRuns, planner.wrongLifetimeTokens], [0, 0]);
  const printed = churn("t/split");
  assert.ok(printed.endsWith(`
  attempts
    split/planner/1  planner; 1 fresh input + 2 cache read + 30 cache creation + 4 output tokens; cache creation: 30 for 5 minutes, 0 for 1 hour; reasoning output not recorded
    split/reviewer/1  reviewer; 5 fresh input + 6 cache read + 70 cache creation + 8 output tokens; cache creation: not recorded for 5 minutes, not recorded for 1 hour; reasoning output not recorded
`), printed);
});

test("the text says what the JSON says", () => {
  assert.equal(churn("req"), `Both things  (feature req), merged
  floor time      40 min
  implementer     12 min in 3 runs
    usage         110 fresh input + 1700 cache read + 140 cache creation + 70 output tokens (partial: 1 run without data); 2 refused calls (partial: 1 run without data)
    cache writes  1 run with 40 tokens at the wrong lifetime
    cold          6 min in 1 run; 100 fresh input + 800 cache read + 100 cache creation + 50 output tokens; 2 refused calls
    resumed       2 min in 1 run; 10 fresh input + 900 cache read + 40 cache creation + 20 output tokens; 0 refused calls
    unclassified  1 run, cold or resumed not recorded
  tester-fixer    8 min in 1 run
    usage         tokens unavailable; 0 refused calls
    cache writes  0 runs with 0 tokens at the wrong lifetime
  handoffs        18 min
  final gate      6 min
  peak workers    2
  changed lines   11
  first pass      yes
  usage           110 fresh input + 1700 cache read + 140 cache creation + 70 output tokens (partial: 2 runs without data); 2 refused calls (partial: 1 run without data)
  cache reads     87.2 % of input tokens
  lifetime        6 runs with intake and foreman; 1115 fresh input + 1700 cache read + 140 cache creation + 175 output tokens (partial: 2 runs without data)
  list price      $0.0045 (partial: 3 runs without a price); no price for unlisted-model; models: 3 recorded, 0 restored, 0 inferred; 1 run with cache creation priced at the 5-minute rate; API list-price equivalent, not a bill
  attempts
    one/implementer/1  implementer; 100 fresh input + 800 cache read + 100 cache creation + 50 output tokens; cache creation: 60 for 5 minutes, 40 for 1 hour; reasoning output not recorded
    one/implementer/2  implementer; 10 fresh input + 900 cache read + 40 cache creation + 20 output tokens; cache creation: not recorded for 5 minutes, not recorded for 1 hour; reasoning output not recorded
    two/implementer/1  implementer; tokens not recorded
    land/tester-fixer/1  tester-fixer; tokens not recorded
`);
});

test("without an id it lists the project, and tells missing data from none", () => {
  const timings = timingsOf(churn("--json"));
  assert.deepEqual(timings.map((t: { id: string }) => t.id), ["req", "t/old", "t/busy", "t/split"]);
  assert.deepEqual(timings[0], feature);
  assert.ok(timings.every((t: object) => !("attempts" in t)));
  const [, old, busy] = timings;
  assert.equal(old.gateMinutes, null);
  assert.deepEqual([old.changedLines, old.firstPass], [null, null]);
  assert.equal(busy.state, "open");
  assert.equal(busy.roles.implementer.running, 1);
  assert.deepEqual(old.usage, { ...usage(tokens(0, 0, 0, 5), 0), cacheReadShare: null });
  assert.deepEqual(busy.usage, { ...usage(null, null, 1, 1), cacheReadShare: null });
  assert.deepEqual([old.lifetime.tokens, old.lifetime.listPriceUsd, old.lifetime.partial], [tokens(0, 0, 0, 5), null, false]);
  assert.equal(busy.lifetime.tokens, null);
  const printed = churn();
  assert.doesNotMatch(printed, /^ +attempts$/m);
  assert.match(printed, /list price +not recorded; API list-price equivalent, not a bill/);
  assert.match(printed, /5 output tokens; 0 refused calls\n +cache reads +share unavailable/);
  assert.match(printed, /cold +no runs\n +resumed +no runs\n +unclassified +1 run/);
  assert.match(printed, /usage +tokens unavailable; refused calls unavailable\n +cache reads +share unavailable/);
  assert.match(printed, /handoffs +6 min, final gate included\n +final gate +unavailable: not recorded/);
  assert.match(printed, /1 still running[\s\S]+final gate +none yet[\s\S]+changed lines +not landed\n +first pass +not landed/);
});

test("the card that the config names changes the price, and a bad one fails by name", (t) => {
  const card = join(root, "card.json");
  const config = join(env.CHURN_CONFIG_DIR, "config.yaml");
  mkdirSync(env.CHURN_CONFIG_DIR, { recursive: true });
  writeFileSync(config, `reporting: { priceCardPath: ${JSON.stringify(card)} }\n`);
  t.after(() => rmSync(config));
  const rate = (input: unknown) => ({
    input_cost_per_token: input, output_cost_per_token: 0, cache_read_input_token_cost: 0,
    cache_creation_input_token_cost: 0, cache_creation_input_token_cost_above_1hr: 0,
  });
  writeFileSync(card, JSON.stringify({ "claude-sonnet-5-6": rate(1) }));
  assert.equal(timingsOf(churn("req", "--json"))[0].lifetime.listPriceUsd, 1110);
  assert.match(churn("req"), /list price +\$1110\.00 /);

  writeFileSync(card, JSON.stringify({ "claude-sonnet-5-6": rate("free") }));
  const result = spawnSync(process.execPath, [cli, "timing", "req"], { cwd: repo, env, encoding: "utf8" });
  assert.equal(result.status, 1);
  assert.ok(result.stderr.includes(`${card}: claude-sonnet-5-6 input_cost_per_token is not a price`), result.stderr);
});

test("reading changes nothing", () => {
  const before = readFileSync(database);
  churn();
  churn("t/busy", "--json");
  assert.deepEqual(readFileSync(database), before);
});

test("a split attempt is priced by its parts, in timing as in the report", (t) => {
  const card = join(root, "parts-card.json");
  const config = join(env.CHURN_CONFIG_DIR, "config.yaml");
  mkdirSync(env.CHURN_CONFIG_DIR, { recursive: true });
  writeFileSync(config, `reporting: { priceCardPath: ${JSON.stringify(card)} }\n`);
  t.after(() => rmSync(config));
  writeFileSync(card, JSON.stringify({ main: { input_cost_per_token: 2 }, helper: { input_cost_per_token: 1 } }));

  const db = openDb(database);
  order(db, "parts", 90, [two, 95]);
  attempt(db, "t/parts", "implementer", 1, 91, 92, undefined, [0, 3, 0, 0, 0, 0]);
  attempt(db, "t/parts", "reviewer", 1, 92, 93, undefined, [0, 1, 0, 0, 0, 0]);
  const part = (model: string, input: number) =>
    ({ model, tokens: { input, cacheRead: 0, cacheCreation: 0, output: 0 } });
  db.prepare("UPDATE attempts SET model = 'main', tokens_lower_bound = 0, model_parts = ? WHERE attempt_id = ?")
    .run(JSON.stringify([part("main", 2), part("helper", 1)]), "parts/implementer/1");
  db.exec("UPDATE attempts SET model = 'main', tokens_lower_bound = 1 WHERE attempt_id = 'parts/reviewer/1'");
  db.close();

  const [{ lifetime, title: timed }] = timingsOf(churn("t/parts", "--json"));
  assert.deepEqual([lifetime.listPriceUsd, lifetime.partial, lifetime.lowerBoundRuns], [7, false, 1]);
  assert.match(churn("t/parts"), /^ +lifetime .* output tokens; 1 run with lower-bound tokens$/m);
  const report = spawnSync(process.execPath, [cli, "report", "--days", "100000", "--json"],
    { cwd: repo, env, encoding: "utf8" });
  assert.equal(report.status, 0, report.stderr);
  const { id, title, orderId, landed, changedLines, ...summary } = JSON.parse(report.stdout).usage.settledOrders.orders
    .find((found: { id: string }) => found.id === "t/parts");
  assert.deepEqual(summary, lifetime);
  assert.deepEqual([title, orderId], [timed, "t/parts"]);
});

test("restored and inferred models and the 1-hour rate are said, in timing as in the report", () => {
  const db = openDb(database);
  order(db, "restored", 96, [two, 99]);
  attempt(db, "t/restored", "implementer", 1, 96, 97, undefined, [0, 0, 0, 1_000_000, 0, 0]);
  attempt(db, "t/restored", "reviewer", 1, 97, 98, undefined, [0, 0, 0, 1_000_000, 0, 0]);
  db.exec(`UPDATE attempts SET model = 'claude-sonnet-5-6', harness = 'claude-code', model_source = 'restored'
    WHERE order_id = 't/restored';
    UPDATE attempts SET model_source = 'inferred' WHERE attempt_id = 'restored/reviewer/1'`);
  db.close();

  const [{ lifetime }] = timingsOf(churn("t/restored", "--json"));
  assert.deepEqual(
    [lifetime.listPriceUsd, lifetime.recordedModelRuns, lifetime.restoredModelRuns, lifetime.inferredModelRuns,
      lifetime.oneHourRateRuns, lifetime.fiveMinuteRateRuns],
    [8, 0, 1, 1, 2, 0],
  );
  assert.match(churn("t/restored"),
    /^  list price +\$8\.00; models: 0 recorded, 1 restored, 1 inferred; 2 runs with cache creation priced at the 1-hour rate; API/m);
});

test("false and 0 are values of a landing, apart from unknown", () => {
  for (const [lines, pass, printed] of [[0, 0, ["0", "no"]], [null, null, ["unavailable", "unavailable"]]] as const) {
    const db = openDb(database);
    db.prepare("UPDATE default_landings SET changed_lines = ?, first_pass = ? WHERE order_id = 't/land'").run(lines, pass);
    db.close();
    const [timing] = timingsOf(churn("req", "--json"));
    assert.deepEqual([timing.changedLines, timing.firstPass], [lines, pass === null ? null : false]);
    assert.match(churn("req"), new RegExp(`changed lines +${printed[0]}\n +first pass +${printed[1]}\n`));
  }
});

test("an unknown id is refused", () => {
  const result = spawnSync(process.execPath, [cli, "timing", "t/none"], { cwd: repo, env, encoding: "utf8" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /no feature or work order t\/none/);
});

function report(...args: string[]) {
  const result = spawnSync(process.execPath, [cli, "report", "--days", "100000", ...args],
    { cwd: repo, env, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

// Last, so that the orders that it adds are in no earlier listing.
test("with a Codex attempt, timing and the report split the runs by their recorded harness", () => {
  const before = JSON.parse(report("--json")).usage.window;
  assert.ok(before.byHarness.unclassified);

  const db = openDb(database);
  order(db, "harness", 100, [two, 111]);
  attempt(db, "t/harness", "implementer", 1, 100, 102, undefined, [0, 10, 20, 30, 40, 0]);
  attempt(db, "t/harness", "implementer", 2, 102, 105, undefined, [1, 1, 2, 0, 4, 0]);
  attempt(db, "t/harness", "reviewer", 1, 105, 106);
  attempt(db, "t/harness", "tester-fixer", 1, 106, 110, undefined, [0, 5, 0, 0, 5, 0]);
  order(db, "bare", 112);
  attempt(db, "t/bare", "reviewer", 1, 112, 113);
  db.exec(`UPDATE attempts SET harness = 'claude-code' WHERE attempt_id = 'harness/implementer/1';
    UPDATE attempts SET harness = 'codex' WHERE attempt_id IN
      ('harness/implementer/2', 'harness/reviewer/1', 'bare/reviewer/1')`);
  db.close();
  const bytes = readFileSync(database);

  const [{ harnesses, usage: total }] = timingsOf(churn("t/harness", "--json"));
  assert.deepEqual(Object.keys(harnesses), ["claude-code", "codex", "unclassified"]);
  const none = { runs: 0, minutes: 0, usage: usage(null, null) };
  assert.deepEqual(harnesses.codex, {
    runs: 2, minutes: 4, usage: usage(tokens(1, 2, 0, 4), 0, 1, 1), running: 0, unmeasured: 0,
    cold: none, resumed: { runs: 1, minutes: 3, usage: usage(tokens(1, 2, 0, 4), 0) }, unclassifiedRuns: 1,
  });
  assert.deepEqual([harnesses["claude-code"].cold.runs, harnesses.unclassified.cold.runs], [1, 1]);
  assert.equal(Object.values<any>(harnesses).reduce((sum, harness) => sum + harness.runs, 0), 4);
  assert.deepEqual([total.tokens, total.missingTokenRuns], [tokens(16, 22, 30, 49), 1]);
  const printed = churn("t/harness");
  assert.match(printed, /\n  on codex +4 min in 2 runs\n    usage +1 fresh input .*\n    cold +no runs\n    resumed +3 min in 1 run;.*\n    unclassified +1 run,/);
  assert.match(printed, /\n  on claude-code +2 min in 1 run\n/);
  assert.match(printed, /\n  on unclassified +4 min in 1 run\n/);
  assert.equal(timingsOf(churn("t/bare", "--json"))[0].harnesses.codex.usage.tokens, null);
  assert.match(churn("t/bare"), /\n  on codex +1 min in 1 run\n    usage +tokens unavailable/);
  assert.ok(!("harnesses" in timingsOf(churn("t/split", "--json"))[0]));

  const { byHarness, byRole, runs } = JSON.parse(report("--json")).usage.window;
  assert.equal(runs, before.runs + 5);
  // The curator and foreman runs are no attempts.
  assert.equal(Object.values<any>(byHarness).reduce((sum, harness) => sum + (harness.runs ?? 0), 0),
    runs - byRole.curator.runs - byRole.foreman.runs);
  const { codex } = byHarness;
  assert.deepEqual(
    [codex.runs, codex.minutes, codex.coldRuns, codex.resumedRuns, codex.unclassifiedRuns, codex.missingTokenRuns],
    [3, 5, 0, 1, 2, 2],
  );
  assert.deepEqual(codex.tokens, tokens(1, 2, 0, 4));
  assert.match(report(), /\n +byHarness:\n[\s\S]+\n +codex:\n +runs: 3\n/);
  assert.deepEqual(readFileSync(database), bytes);
});

test("recorded Codex reasoning is an output subset in timing and report", async (t) => {
  const fixture = fileURLToPath(new URL("../../../agents/test/fixtures/codex/live-sessions.jsonl", import.meta.url));
  const records = readFileSync(fixture, "utf8").trim().split("\n")
    .map((line) => JSON.parse(line) as { prompt: number; record: object });
  const transcript = join(root, "reasoning.jsonl");
  writeFileSync(transcript, records.filter((line) => line.prompt === 1).map((line) => JSON.stringify(line.record)).join("\n") + "\n");
  const reading = await readCodexSettlement(transcript);
  assert.ok(reading?.tokens);
  assert.equal(reading.reasoningOutputTokens, 35);
  const card = join(root, "reasoning-card.json");
  const config = join(env.CHURN_CONFIG_DIR, "config.yaml");
  mkdirSync(env.CHURN_CONFIG_DIR, { recursive: true });
  writeFileSync(card, JSON.stringify({ "gpt-6.2-sol": {
    input_cost_per_token: 0.001, cache_read_input_token_cost: 0.001, output_cost_per_token: 0.01,
  } }));
  writeFileSync(config, `reporting: { priceCardPath: ${JSON.stringify(card)} }\n`);
  t.after(() => rmSync(config));
  const db = openDb(database);
  order(db, "reasoning", 120, [two, 123]);
  attempt(db, "t/reasoning", "implementer", 1, 120, 121);
  db.prepare("UPDATE attempts SET harness = 'codex' WHERE attempt_id = 'reasoning/implementer/1'").run();
  const save = (reasoningOutputTokens: number | undefined) => {
    assert.equal(recordResult(db, "reasoning/implementer/1", {
      result: "reported", changedLines: 0, endedAt: at(121), usage: { ...reading, reasoningOutputTokens },
    }), true);
  };
  let baseline: { output: number; price: number } | undefined;
  for (const value of [undefined, 0, 35]) {
    save(value);
    const bytes = readFileSync(database);
    const [timing] = timingsOf(churn("t/reasoning", "--json"));
    const window = JSON.parse(report("--json")).usage.window;
    const landing = JSON.parse(report("--json")).usage.settledOrders.orders
      .find((entry: { id: string }) => entry.id === "t/reasoning");
    const expected: { input: number; cacheRead: number; cacheCreation: number; output: number; reasoningOutput?: number } =
      { ...reading.tokens, ...(value !== undefined && { reasoningOutput: value }) };
    assert.deepEqual(timing.attempts[0].tokens.reasoningOutput, value);
    assert.deepEqual(timing.usage.tokens, expected);
    assert.deepEqual(timing.lifetime.tokens, expected);
    assert.deepEqual(landing.tokens, expected);
    assert.equal(window.byModel["gpt-6.2-sol"].tokens.reasoningOutput, value);
    assert.equal(window.byRole.implementer.tokens.reasoningOutput, value);
    baseline ??= { output: timing.lifetime.tokens.output, price: timing.lifetime.listPriceUsd };
    assert.deepEqual({ output: landing.tokens.output, price: landing.listPriceUsd }, baseline);
    const printed = churn("t/reasoning");
    assert.match(printed, /282 output tokens/);
    assert.ok(printed.includes(value === undefined ? "reasoning output not recorded" : `${value} recorded reasoning output`));
    assert.match(printed, /list price +\$42\.07/);
    assert.match(report(), /Reasoning output is included in output and sums recorded counters only/);
    assert.deepEqual(readFileSync(database), bytes);
  }
  const parts = [
    { model: "gpt-6.2-sol", tokens: { input: 1, cacheRead: 0, cacheCreation: 0, output: 1 } },
    { model: "helper", tokens: { input: 1, cacheRead: 0, cacheCreation: 0, output: 1 } },
  ];
  db.prepare("UPDATE attempts SET model_parts = ? WHERE attempt_id = 'reasoning/implementer/1'").run(JSON.stringify(parts));
  const split = JSON.parse(report("--json")).usage.window.byModel;
  assert.equal(split["gpt-6.2-sol"].tokens.reasoningOutput, undefined);
  assert.equal(split.helper.tokens.reasoningOutput, undefined);
  db.close();
});
