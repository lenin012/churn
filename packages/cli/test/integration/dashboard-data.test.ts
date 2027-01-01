import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, test } from "node:test";
import { statePaths } from "@churn/journal";
import { findProjects, ownRepo, readFloor, repoFile } from "../../src/dashboard-data.ts";
import {
  anchorOf, lineOf, type LineMember, type LineOrder, type LineRepo, type LineRequest, needsOf,
} from "../../src/dashboard-line.ts";
import {
  addRuntimeWait, addTask, claimTask, createOrder, type Db, dropRuntimeWait, migrations, openDb, recordGateRun,
  runtimeWait, setDefaultLanding, setRestoredMetric, setRuntimeWaitLanded, setWorkerHarness,
} from "../../src/db.ts";
import { show } from "../dashboard-dom.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "churn-dashboard-data-")));
after(() => rmSync(root, { recursive: true, force: true }));
process.env.HOME = root;
process.env.HC_SESSION = "churn-dashboard-data-test";

function write(path: string, text: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

/** State and config directories of its own for one test, with these registered checkouts. */
function isolate(factories: string[] = []) {
  const dir = join(root, randomUUID());
  process.env.CHURN_STATE_DIR = join(dir, "state");
  process.env.CHURN_CONFIG_DIR = join(dir, "config");
  write(
    join(dir, "config", "config.yaml"),
    `accounts:\n  personal: {}\n  work: {}\n  idle: {}\nfactories:${factories.length ? "" : " []"}\n` +
      factories.map((path) => `  - path: ${JSON.stringify(path)}\n`).join(""),
  );
}

const database = (name = "t") => statePaths(process.env, name).db;

/** A directory that stands for a checkout, with these files. */
function checkout(files: Record<string, string> = {}) {
  const repo = join(root, randomUUID());
  mkdirSync(repo);
  for (const [name, text] of Object.entries(files)) write(join(repo, name), text);
  return repo;
}

function seed(db: Db, repo: string, slug: string, merged?: number | "unknown") {
  const { orderId } = createOrder(db, {
    factory: "t", repo, slug, title: `The ${slug}`, goal: "g", direct: false, definitionHash: "",
  });
  db.prepare("UPDATE orders SET created_at = ?, updated_at = ? WHERE order_id = ?").run(at(0), at(0), orderId);
  if (merged === undefined) return orderId;
  db.prepare("UPDATE orders SET state = 'merged', merged_commit = ? WHERE order_id = ?").run(`commit-${slug}`, orderId);
  if (merged !== "unknown") {
    db.prepare("INSERT INTO outbox (name, data, at) VALUES ('order.merged', ?, ?)")
      .run(JSON.stringify({ id: orderId }), at(merged));
  }
  return orderId;
}

function seedRequest(db: Db, repo: string, id: string) {
  db.prepare("INSERT INTO requests (request_id, repo, text, state, runner_pid, created_at, updated_at) VALUES (?, ?, 't', 'handed_in', 1, ?, ?)")
    .run(id, repo, at(0), at(0));
}

test("the ten newest landings are listed, of orders and of both kinds of feature", async () => {
  isolate();
  const repo = "/nowhere/landed";
  const db = openDb(database());
  for (let n = 1; n <= 10; n++) seed(db, repo, `o${n}`, n);
  seedRequest(db, repo, "whole");
  db.prepare("INSERT INTO one_order_features (order_id, request_id, reviewer, verifier) VALUES (?, 'whole', 'r', 'v')")
    .run(seed(db, repo, "one-feature", 20));
  seedRequest(db, repo, "sliced");
  db.prepare(
    `INSERT INTO features (request_id, repo, title, target, brief, created_at, landing_order_id)
     VALUES ('sliced', ?, 'Sliced', 'churn-feature/sliced', '{}', ?, ?)`,
  ).run(repo, at(0), seed(db, repo, "land", 30));
  for (const slug of ["s1", "s2"]) {
    db.prepare("INSERT INTO feature_slices (order_id, feature_id, slice_id) VALUES (?, 'sliced', ?)")
      .run(seed(db, repo, slug, 15), slug);
  }
  db.close();

  const { landed } = await readFloor();

  assert.deepEqual(landed.map((landing) => landing.id),
    ["sliced", "whole", "t/o10", "t/o9", "t/o8", "t/o7", "t/o6", "t/o5", "t/o4", "t/o3"]);
  assert.deepEqual(
    [landed[0]!.title, landed[0]!.project, landed[0]!.at, landed[0]!.floorMinutes, landed[0]!.commit],
    ["Sliced", "landed", at(30), 30, "commit-"],
  );
});

test("a landed runtime wait is first under Needs you, and ends with its row", async () => {
  const broken = () => checkout({ ".factory/factory.yaml": "nonsense: secret" });
  const [waits, unaffected, pending] = [broken(), broken(), broken()];
  isolate([waits, unaffected, pending]);
  const db = openDb(database());
  const commit = "0123456789".repeat(4);
  const wait = (repo: string, slug: string) =>
    addRuntimeWait(db, { repo, orderId: seed(db, repo, slug, 1), target: "main", commit, reason: "it cannot" });
  wait(waits, "waits");
  setRuntimeWaitLanded(db, waits, commit);
  wait(pending, "pending");
  seed(db, unaffected, "unaffected", 1);
  const unloadable = (warnings: string[]) => warnings.filter((warning) => warning.endsWith("does not load.")).sort();
  const warningsOf = (...repos: string[]) => repos.map((repo) => `The factory of ${basename(repo)} does not load.`).sort();

  const snapshot = await readFloor();

  assert.deepEqual(snapshot.runtimeUpdates,
    [{ repo: waits, project: basename(waits), commit, reason: "it cannot", nextStep: "churn update" }]);
  assert.deepEqual(unloadable(snapshot.warnings), warningsOf(unaffected, pending));
  assert.deepEqual(snapshot.needs, []);
  const { floor } = await show(snapshot, Date.parse(snapshot.at));
  const entry = floor.tags("article").find((node) => node.textContent.includes("waits for a newer Churn release"))!;
  for (const text of [basename(waits), commit.slice(0, 7), "it cannot"]) assert.ok(entry.textContent.includes(text), text);
  assert.deepEqual(entry.tags("code").map((code) => code.textContent), [commit.slice(0, 7), "churn update"]);
  assert.deepEqual([...entry.tags("button"), ...entry.tags("a")], []);
  assert.ok(floor.tags("h2").some((heading) => heading.textContent === "Needs you"));

  // The dashboard only reads.
  assert.ok(runtimeWait(db, waits));
  dropRuntimeWait(db, waits, commit);
  const after = await readFloor();
  assert.deepEqual(after.runtimeUpdates, []);
  assert.deepEqual(unloadable(after.warnings), warningsOf(waits, unaffected, pending));
  db.close();
});

test("an unknown landing time and missing measures are null", async () => {
  isolate();
  const db = openDb(database());
  seed(db, "/nowhere/unknown", "early", "unknown");
  seed(db, "/nowhere/unknown", "known", 5);
  db.close();

  const { landed } = await readFloor();

  assert.deepEqual(landed.map((landing) => landing.id), ["t/known", "t/early"]);
  const { at: mergedAt, floorMinutes, gateMinutes, changedLines, tokens, missingTokenRuns, runs } = landed[1]!;
  assert.deepEqual({ mergedAt, floorMinutes, gateMinutes, changedLines, tokens, missingTokenRuns, runs },
    { mergedAt: null, floorMinutes: null, gateMinutes: null, changedLines: null, tokens: null, missingTokenRuns: 0, runs: null });
});

test("a value restored between two reads shows", async () => {
  isolate();
  const db = openDb(database());
  const orderId = seed(db, "/nowhere/restored", "restored", 5);
  assert.equal((await readFloor()).landed[0]!.changedLines, null);
  assert.ok(setRestoredMetric(db, orderId, {
    commit: "commit-restored", metric: "changed_lines", value: 0, source: "trailers", base: null, target: null,
  }));
  db.close();
  assert.equal((await readFloor()).landed[0]!.changedLines, 0);
});

test("a landing has the measures that were recorded", async () => {
  isolate();
  const repo = "/nowhere/measured";
  const [base, head] = ["base", "commit-measured"];

  const db = openDb(database());
  const orderId = seed(db, repo, "measured", 40);
  setDefaultLanding(db, orderId, {
    attemptId: "a", target: "main", commit: head!, homeCommit: null, changedLines: 3, firstPass: true,
  });
  // resumed, fresh input, cache read, cache creation, output. Two are cold, and the second has no token data.
  const recorded = [[0, 100, 800, 100, 50], [0, null, null, null, null], [1, 10, 900, 40, 20]];
  for (const [i, usage] of recorded.entries()) {
    const n = i + 1;
    db.prepare(
      `INSERT INTO tasks (task_id, order_id, n, role, brief, state, checks, created_at, updated_at)
       VALUES (?, ?, ?, 'implementer', 'b', 'passed', '[]', ?, ?)`,
    ).run(`measured#${n}`, orderId, n, at(n), at(n));
    db.prepare(
      `INSERT INTO attempts (attempt_id, order_id, task_id, starter_pid, run_dir, result, minutes, started_at, ended_at,
         base_commit, head_commit, resumed, input_tokens, cache_read_tokens, cache_creation_tokens, output_tokens)
       VALUES (?, ?, ?, 1, '/nowhere', 'reported', 30, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(`measured/implementer/${n}`, orderId, `measured#${n}`, at(n), at(n + 1), base, n === 1 ? head : null, ...usage);
  }
  recordGateRun(db, orderId, "test", head, at(30));
  db.prepare("UPDATE gate_runs SET ended_at = ?").run(at(36));
  db.close();

  const { landed } = await readFloor();

  const { floorMinutes, gateMinutes, changedLines, tokens, missingTokenRuns, runs } = landed[0]!;
  assert.deepEqual({ floorMinutes, gateMinutes, changedLines, tokens, missingTokenRuns, runs }, {
    floorMinutes: 40,
    gateMinutes: 6,
    changedLines: 3,
    tokens: { input: 110, cacheRead: 1700, cacheCreation: 140, output: 70 },
    missingTokenRuns: 1,
    runs: { cold: 2, resumed: 1 },
  });
});

const worker = (role: string, model?: string) => `---
description: The ${role} of the test factory.
workerRole: ${role}
${model ? `harness:\n  type: claude-code\n  model: ${model}\n` : ""}---
Do what the brief says.
`;

/** A checkout whose factory runs its planner on opus and its implementer on sonnet, or both on `only`. */
const factory = (account: string, only?: string) => checkout({
  ".factory/factory.yaml": `schemaVersion: "0.2.0"
name: test
description: A factory for tests.
codeForges: [github]
repositories:
  - owner: example
    name: test
workerDefaults:
  harness:
    type: stub
    model: none
x-churn:
  id: t
  account: ${account}
  merge:
    target: main
  limits:
    attempts: 2
  checks:
    fixed: { run: "true" }
blueprint:
  worker: foreman
  start:
    to: plan
  stages:
    plan:
      worker: planner
      prompt: Plan.
      to: work
    work:
      worker: implementer
      prompt: Do the work.
      x-churn: { checks: [fixed] }
      to: end
`,
  ".factory/workers/foreman/worker.md": worker("foreman").replace("---\nDo", "harness:\n  type: pi\n  model: fake/fake\n---\nDo"),
  ".factory/workers/planner/worker.md": worker("spec", only ?? "opus"),
  ".factory/workers/implementer/worker.md": worker("custom", only ?? "sonnet"),
});

test("the allowance of each account shows its windows and verdicts, and is not changed", async () => {
  const personal = factory("personal");
  const work = factory("work", "sonnet");
  const idle = factory("idle");
  const broken = checkout({ ".factory/factory.yaml": "nonsense: secret" });
  isolate([personal, work, idle, broken]);

  const now = new Date(Date.UTC(2026, 0, 1, 12));
  const readAt = new Date(now.getTime() - 60_000).toISOString();
  const later = new Date(now.getTime() + 3_600_000).toISOString();
  const window = (kind: string, model: string | null, usedPercent: number, resetsAt = later) =>
    ({ window: kind, model, usedPercent, resetsAt });
  const entry = (windows: object[]) => ({ probe: { startedAt: readAt, endedAt: readAt }, reading: { readAt, windows }, holds: [] });
  const file = join(process.env.CHURN_STATE_DIR!, "allowance.json");
  write(file, JSON.stringify({
    version: 1,
    claude: {
      personal: entry([
        window("session", null, 10), window("weekly_all", null, 10), window("weekly_scoped", "Opus", 96),
        window("weekly_scoped", "Haiku", 50, readAt),
      ]),
      work: entry([window("session", null, 10), window("weekly_all", null, 85)]),
    },
  }));
  const before = readFileSync(file, "utf8");

  const { allowance, warnings } = await readFloor(now);

  assert.deepEqual(allowance.map((account) => account.account), ["personal", "work"]);
  assert.deepEqual(allowance[0]!.windows.map((row) => row.usedPercent), [10, 10, 96, null]);
  assert.equal(allowance[0]!.readAt, readAt);
  assert.deepEqual(
    allowance.flatMap(({ account, verdicts }) => verdicts.map(({ model, level }) => [account, model, level])).sort(),
    [["personal", "opus", "hold"], ["personal", "sonnet", "open"], ["work", "sonnet", "slow"]],
  );
  assert.deepEqual(
    allowance.flatMap(({ verdicts }) => verdicts.filter((verdict) => verdict.window)
      .map(({ model, window, windowModel }) => [model, window, windowModel])),
    [["opus", "weekly_scoped", "Opus"], ["sonnet", "weekly_all", null]],
  );
  const others = warnings.filter((warning) => !warning.startsWith("No side is declared"));
  assert.equal(others.length, 1);
  assert.match(others[0]!, /does not load/);
  assert.doesNotMatch(others[0]!, /secret/);
  assert.equal(readFileSync(file, "utf8"), before);
});

test("a configured work account is labelled as a gateway, whatever the cache holds", async () => {
  isolate();
  const pi = checkout({
    "models.json": JSON.stringify({ providers: { anthropic: { baseUrl: "https://gateway.example.invalid" } } }),
  });
  write(
    join(process.env.CHURN_CONFIG_DIR!, "config.yaml"),
    `side: work\naccounts:\n  work: { piSignInDir: ${JSON.stringify(pi)}, piModels: { default: anthropic/example-model }, ` +
      'env: { ANTHROPIC_BASE_URL: "https://gateway.example.invalid" }, secretEnv: { ANTHROPIC_AUTH_TOKEN: G } }\n' +
      "  personal: {}\nsecrets: { G: { env: UNSET } }\n",
  );
  const now = new Date(Date.UTC(2026, 0, 1, 12));
  const readAt = new Date(now.getTime() - 60_000).toISOString();
  const resetsAt = new Date(now.getTime() + 3_600_000).toISOString();
  const windows = [{ window: "session", model: null, usedPercent: 99, resetsAt }];
  const holds = [{ window: "session", model: null, since: readAt, until: resetsAt }];
  write(join(process.env.CHURN_STATE_DIR!, "allowance.json"), JSON.stringify({
    version: 1,
    claude: { work: { probe: { startedAt: readAt, endedAt: readAt }, reading: { readAt, windows }, holds } },
  }));

  const { allowance, warnings } = await readFloor(now);

  assert.deepEqual(allowance, [{ account: "work", gateway: true, readAt: null, windows: [], verdicts: [] }]);
  assert.equal(warnings.filter((warning) => warning.startsWith('account "personal"')).length, 1, warnings.join("\n"));
  assert.ok(!warnings.some((warning) => warning.startsWith('account "work"')), warnings.join("\n"));
});

test("an old reading gives a slow verdict that names no window", async () => {
  isolate([factory("personal", "sonnet")]);
  const now = new Date(Date.UTC(2026, 0, 1, 12));
  const readAt = new Date(now.getTime() - 6 * 60_000).toISOString();
  const resetsAt = new Date(now.getTime() + 3_600_000).toISOString();
  const windows = ["session", "weekly_all"].map((window) => ({ window, model: null, usedPercent: 10, resetsAt }));
  write(join(process.env.CHURN_STATE_DIR!, "allowance.json"), JSON.stringify({
    version: 1,
    claude: { personal: { probe: { startedAt: readAt, endedAt: readAt }, reading: { readAt, windows }, holds: [] } },
  }));

  const { allowance } = await readFloor(now);

  assert.equal(allowance[0]!.readAt, readAt);
  assert.deepEqual(allowance[0]!.verdicts, [{ level: "slow", windowModel: null, model: "sonnet" }]);
});

/** `claude` and `codex` programs that only log their calls, first on `PATH` until the test ends. */
function stubProviders(t: { after: (fn: () => void) => void }) {
  const bin = join(root, randomUUID());
  const log = join(bin, "calls");
  write(log, "");
  for (const name of ["claude", "codex"]) {
    writeFileSync(join(bin, name), `#!/bin/sh\necho ${name} >> ${JSON.stringify(log)}\n`, { mode: 0o755 });
  }
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path}`;
  t.after(() => void (process.env.PATH = path));
  return () => readFileSync(log, "utf8");
}

/** An order whose one task of `role` runs, or waits with `workers` 0. */
function claimed(db: Db, repo: string, slug: string, role: string, workers: number) {
  const { orderId, eventId } = createOrder(db, {
    factory: "t", repo, slug, title: `The ${slug}`, goal: "g", direct: true, definitionHash: "",
  });
  addTask(db, orderId, { role, brief: "b", checks: [] });
  claimTask(db, {
    orderId, n: 1, eventId, starterPid: process.pid, attempts: 1, workers,
    minutes: { [role]: 1 }, lastRunDir: () => 0, runDir: (id) => join(root, id),
  });
  return orderId;
}

const cardTexts = (floor: Awaited<ReturnType<typeof show>>["floor"]) =>
  floor.tags("article").map((node) => node.textContent);

test("a mixed project shows each task's harness and the Codex meter, and calls no provider", async (t) => {
  const repo = factory("personal");
  const alternate = "x-churn:\n  alternateHarness: { type: codex, model: gpt-6.1-terra }\n";
  write(
    join(repo, ".factory/workers/implementer/worker.md"),
    worker("implement", "sonnet").replace("---\nDo", `${alternate}---\nDo`),
  );
  isolate([repo]);
  const calls = stubProviders(t);
  const db = openDb(database());
  const running = claimed(db, repo, "planned", "planner", 100);
  db.prepare("UPDATE attempts SET harness = 'claude-code' WHERE order_id = ?").run(running);
  claimed(db, repo, "built", "implementer", 0);
  // The planner declares no alternate.
  claimed(db, repo, "unable", "planner", 0);
  setWorkerHarness(db, repo, "codex");
  db.close();

  const now = new Date();
  const fromNow = (ms: number) => new Date(now.getTime() + ms).toISOString();
  const meter = join(process.env.CHURN_STATE_DIR!, "codex-meter.json");
  const hour = 3_600_000;
  const record = (usedPercent: number, reset: number, observed: number) => {
    const row = {
      window: "primary", usedPercent, windowMinutes: 300, resetsAt: fromNow(reset), observedAt: fromNow(observed),
    };
    write(meter, JSON.stringify({ version: 1, codex: { personal: [row] } }));
    return row;
  };
  const read = async () => {
    const before = [meter, database()].map((path) => existsSync(path) && readFileSync(path, "base64"));
    const snapshot = await readFloor(now);
    assert.deepEqual([meter, database()].map((path) => existsSync(path) && readFileSync(path, "base64")), before);
    const card = snapshot.allowance.find((found) => found.provider === "codex")!;
    const { floor } = await show(snapshot, now.getTime());
    const shown = cardTexts(floor).find((text) => text.startsWith("personal (Codex)"))!;
    return { snapshot, card, floor, shown };
  };

  const missing = await read();
  assert.deepEqual(missing.card,
    { account: "personal", provider: "codex", readAt: null, windows: [], verdicts: [{ level: "slow" }] });
  assert.match(missing.shown, /reading not recorded.*no fresh, complete reading/);
  assert.doesNotMatch(missing.shown, /%/);
  const harnesses = missing.snapshot.line.flatMap((row) => row.harnesses ?? [])
    .toSorted((a, b) => a.role.localeCompare(b.role) || a.state.localeCompare(b.state));
  const wait = harnesses[2]?.wait;
  assert.match(wait ?? "", /"planner" there: it declares no alternateHarness/);
  assert.deepEqual(harnesses, [
    { role: "implementer", state: "waiting", harness: "codex" },
    { role: "planner", state: "running", harness: "claude-code" },
    { role: "planner", state: "waiting", harness: "claude-code", wait },
  ]);
  const rows = cardTexts(missing.floor);
  assert.ok(rows.some((text) => text.includes(`plannerqueuedclaude-codewaits: ${wait}`)), rows.join("\n"));
  assert.ok(rows.some((text) => text.includes("plannerrunningclaude-code")), rows.join("\n"));
  assert.ok(rows.some((text) => text.includes("implementerqueuedcodex")), rows.join("\n"));

  const fresh = record(10, hour, -60_000);
  const { card, shown } = await read();
  assert.deepEqual(card, {
    account: "personal", provider: "codex", readAt: fresh.observedAt,
    windows: [{ window: "primary", windowMinutes: 300, model: null, resetsAt: fresh.resetsAt, usedPercent: 10 }],
    verdicts: [{ level: "open" }],
  });
  assert.match(shown, /300-minute10 % used/);

  record(10, hour, -hour);
  const boundary = await read();
  assert.equal(boundary.card.windows[0]!.usedPercent, 10);
  assert.deepEqual(boundary.card.verdicts, [{ level: "open" }]);
  assert.match(boundary.shown, /300-minute10 % used/);

  for (const [percent, reset, observed, level] of [
    [10, hour, -hour - 1, "slow"],
    [10, -1000, -60_000, "slow"],
    [96, hour, -hour - 1, "hold"],
  ] as const) {
    const row = record(percent, reset, observed);
    const { card, shown } = await read();
    assert.equal(card.windows[0]!.usedPercent, null);
    assert.deepEqual(card.verdicts,
      [level === "hold" ? { level, windowMinutes: 300, until: row.resetsAt } : { level }]);
    assert.match(shown, /300-minuteusage unavailable/);
    assert.doesNotMatch(shown, /%/);
    if (level === "hold") assert.match(shown, /Codex workershold300-minute window, until /);
  }

  // As a dashboard that was started before this script serves it.
  const { snapshot } = await read();
  const old = {
    ...snapshot,
    line: snapshot.line.map(({ harnesses, ...row }) => row),
    allowance: snapshot.allowance.map(({ provider, ...found }) => (
      { ...found, windows: found.windows.map(({ windowMinutes, ...window }) => window) })),
  };
  assert.ok(cardTexts((await show(old, now.getTime())).floor).some((text) => text.includes("The built")));
  assert.equal(calls(), "");
});

test("a Claude-only project has no Codex card and no harnesses", async () => {
  const repo = factory("personal");
  isolate([repo]);
  const db = openDb(database());
  claimed(db, repo, "one", "implementer", 100);
  db.close();

  const { allowance, line } = await readFloor();

  assert.ok(!allowance.some((card) => card.provider === "codex"));
  assert.equal(line.length, 1);
  assert.ok(!("harnesses" in line[0]!));

  // A recorded reading alone makes the account's Codex meter relevant.
  const row = { window: "primary", usedPercent: 5, windowMinutes: 300, resetsAt: at(0), observedAt: at(0) };
  write(join(process.env.CHURN_STATE_DIR!, "codex-meter.json"), JSON.stringify({ version: 1, codex: { personal: [row] } }));
  assert.deepEqual((await readFloor()).allowance.map((card) => card.provider), ["codex"]);
});

test("each project's roadmap gives what runs and what is next", async () => {
  const roadmap = (items: object[]) => checkout({ "docs/roadmap/roadmap.json": JSON.stringify({ items }) });
  const item = (id: string, stage: string, more: object = {}) => ({ id, title: `The ${id}`, stage, ...more });
  const first = roadmap([
    item("n1", "next"), item("d", "done"), item("r1", "running", { progress: { done: 1, of: 2 } }),
    item("l", "later"), item("e", "evaluate"), item("r2", "running", { needsOwner: true }),
  ]);
  const second = roadmap([item("n2", "next")]);
  const empty = roadmap([item("d2", "done")]);
  const bad = checkout({ "docs/roadmap/roadmap.json": "{" });
  isolate([first, second, empty, bad]);

  const { next, warnings } = await readFloor();

  assert.deepEqual(next.map((project) => [project.items.map((i) => i.id), project.later, project.evaluate]), [
    [["r1", "r2", "n1"], 1, 1],
    [["n2"], 0, 0],
  ]);
  assert.deepEqual(next[0]!.items[0]!.progress, { done: 1, of: 2 });
  assert.equal(next[0]!.items[1]!.needsOwner, true);
  assert.equal(next[0]!.link, `/projects/${next[0]!.key}/roadmap/`);
  assert.ok(warnings.some((warning) => /roadmap .* does not parse/.test(warning)));
});

test("a checkout that is registered and recorded appears once", async () => {
  const repo = checkout();
  const link = join(root, randomUUID());
  symlinkSync(repo, link);
  isolate([link, ownRepo]);
  const db = openDb(database());
  seed(db, repo, "one");
  db.close();

  const { projects, warnings } = await findProjects();

  assert.deepEqual(warnings, []);
  assert.deepEqual(projects.map((project) => project.repo), [repo, ownRepo]);
  assert.match(projects[0]!.key, /-[0-9a-f]{8}$/);
  assert.equal(projects[1]!.key, "churn");
});

test("only regular files under docs and spikes are served", () => {
  const repo = checkout({ "docs/a.md": "a", "spikes/b.md": "b", "secret": "s" });
  symlinkSync(join(repo, "secret"), join(repo, "docs/link"));
  assert.equal(String(repoFile(repo, "docs/a.md")), "a");
  assert.equal(String(repoFile(repo, "spikes/b.md")), "b");
  for (const path of ["secret", "docs/../secret", "docs/link", "docs", "docs/none", "docs/\0"]) {
    assert.equal(repoFile(repo, path), undefined, path);
  }
});

test("an older database is named beside the healthy data, and no database changes", async () => {
  isolate();
  const healthy = openDb(database());
  seed(healthy, "/nowhere/healthy", "open");
  healthy.close();
  openDb(database("older")).close();
  const older = new DatabaseSync(database("older"));
  older.prepare("UPDATE schema_version SET version = ?").run(migrations.length - 1);
  older.close();
  const before = [database(), database("older")].map((path) => readFileSync(path));

  const { warnings, line } = await readFloor();

  assert.equal(line.length, 1);
  const others = warnings.filter((warning) => !warning.startsWith("No side is declared"));
  assert.equal(others.length, 1);
  assert.match(others[0]!, /churn reconcile/);
  assert.deepEqual([database(), database("older")].map((path) => readFileSync(path)), before);
});

const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 10, minute)).toISOString();

type Task = LineOrder["tasks"][number];
const task = (role: string, state: Task["state"], ...attempts: [result: string, minute: number][]): Task => (
  { role, state, attempts: attempts.map(([result, minute]) => ({ result, startedAt: at(minute) })) }
);

const order = (id: string, fields: Partial<LineOrder> = {}): LineOrder => ({
  order: id, slug: id, title: `The ${id}`, state: "open", reason: null, ownerAction: null, hold: null, mergeable: false,
  merge: null, mergeFailure: null, foreman: null, tasks: [], ...fields,
});

const repo = (...orders: LineOrder[]): LineRepo[] => [{ repo: "/r", name: "r", orders }];

const request = (id: string, fields: Partial<LineRequest> = {}): LineRequest => ({
  request: id, repo: "/r", name: "r", text: `Words of ${id}\nmore`, state: "running", updatedAt: at(9), entries: [], ...fields,
});

const member = (orderId: string, featureId: string | null = null, landing = 0): LineMember => (
  { orderId, repo: "/r", featureId, featureTitle: featureId && `Feature ${featureId}`, landing }
);

const line = (orders: LineOrder[], groups = orders.map((o) => [member(o.order)])) => lineOf(repo(...orders), [], groups);
const stations = (fields: Partial<LineOrder>) => line([order("a", fields)])[0]!.stations;

test("blocked orders come before ready ones, and each has its command", () => {
  const blocked = (id: string, kind: "merge" | "reply" | "fix", reason = "why") =>
    order(id, { state: "blocked", ownerAction: { kind }, reason });
  const needs = needsOf(repo(
    order("ready", { mergeable: true }),
    blocked("merge", "merge"),
    blocked("reply", "reply"),
    blocked("fix", "fix", "Run `churn say x --text-file <file>`, then `churn merge fix`, not `ls`."),
    blocked("bare", "fix", "broken"),
  ), []);
  assert.deepEqual(needs.map((need) => [need.id, need.ask, need.command]), [
    ["merge", "Merge", "churn merge merge"],
    ["reply", "Reply", "churn say reply --text-file <file>"],
    ["fix", "Fix", "churn merge fix"],
    ["bare", "Fix", "churn say bare --text-file <file>"],
    ["ready", "Merge", "churn merge ready"],
  ]);
});

test("asked and drafted requests need the owner", () => {
  const needs = needsOf([], [
    request("q", { state: "asked", entries: [{ kind: "questions", questions: [{ question: "Which?" }, { question: "Why?" }] }] }),
    request("d", { state: "drafted", entries: [{ kind: "feature", feature: { title: "The draft" } }] }),
    request("running"),
    request("done", { state: "handed_in" }),
  ]);
  assert.deepEqual(needs.map(({ id, title, reason, command }) => [id, title, reason, command]), [
    ["q", "Words of q", "1. Which?\n2. Why?", "churn curate answer q --text-file <file>"],
    ["d", "The draft", "Words of d", "churn curate hand-in d"],
  ]);
});

test("held, merging, deciding and unfixed orders are not ready", () => {
  const needs = needsOf(repo(
    order("held", { mergeable: true, hold: {} }),
    order("held-block", { state: "blocked", hold: {} }),
    order("merging", { mergeable: true, merge: { doing: "waiting" } }),
    order("merging-block", { state: "blocked", merge: { doing: "checking" } }),
    order("deciding", { mergeable: true, foreman: {} }),
    order("unfixed", {
      mergeable: true,
      mergeFailure: { at: at(5) },
      tasks: [task("implementer", "passed", ["reported", 1], ["not_started", 6])],
    }),
    order("fixed", {
      mergeable: true,
      mergeFailure: { at: at(5) },
      tasks: [task("implementer", "passed", ["reported", 6])],
    }),
  ), []);
  assert.deepEqual(needs.map((need) => need.id), ["fixed"]);
});

test("roles map to stations, and any other role builds", () => {
  const found = stations({
    tasks: [task("spiker", "passed"), task("designer", "running"), task("reviewer", "passed"), task("tester-fixer", "waiting")],
  });
  assert.deepEqual(found, {
    request: { state: "done" },
    plan: { state: "done" },
    build: { state: "running", done: 0, of: 1 },
    review: { state: "done" },
    test: { state: "pending" },
    gate: { state: "pending" },
  });
});

test("a later success clears a failure, and a waiting step keeps a station open", () => {
  assert.deepEqual(stations({ tasks: [task("implementer", "failed"), task("implementer", "passed")] }).build,
    { state: "done", done: 1, of: 2 });
  assert.deepEqual(stations({ tasks: [task("implementer", "passed"), task("implementer", "failed")] }).build,
    { state: "failed", done: 1, of: 2 });
  assert.deepEqual(
    stations({ tasks: [task("implementer", "failed"), task("implementer", "passed"), task("implementer", "waiting")] }).build,
    { state: "pending", done: 1, of: 3 },
  );
  assert.equal(stations({ tasks: [task("planner", "failed"), task("spiker", "passed")] }).plan.state, "failed");
});

test("the gate shows the merge, or a failure that no worker has followed", () => {
  const failure = { mergeFailure: { at: at(5) } };
  assert.equal(stations({ merge: { doing: "checking" } }).gate.state, "running");
  assert.equal(stations({ merge: { doing: "waiting" } }).gate.state, "waiting");
  assert.equal(stations(failure).gate.state, "failed");
  assert.equal(stations({ ...failure, tasks: [task("implementer", "running", ["running", 6])] }).gate.state, "pending");
  assert.equal(stations({}).gate.state, "pending");
});

test("a one-order feature is one row", () => {
  const rows = line([order("a", { tasks: [task("implementer", "passed")] })], [[member("a", "f", 1)]]);
  assert.deepEqual(rows.map((row) => [row.id, row.kind, row.title, row.stations.build.state]),
    [["f", "feature", "Feature f", "done"]]);
});

test("slices share a row with their landing order, without the cancelled ones", () => {
  const group = [member("s1", "f"), member("s2", "f"), member("s3", "f"), member("land", "f", 1)];
  const passed = [task("implementer", "passed"), task("reviewer", "passed")];
  const orders = [
    order("s1", { state: "merged", tasks: passed }),
    order("s2"),
    order("s3", { state: "cancelled", tasks: [task("implementer", "failed")] }),
    order("land"),
  ];
  const [row, ...rest] = line(orders, [group]);
  assert.deepEqual(rest, []);
  assert.deepEqual(row!.stations.build, { state: "pending", done: 1, of: 1 });
  assert.equal(row!.stations.review.state, "pending");

  orders[1] = order("s2", { tasks: passed });
  const [done] = line(orders, [group]);
  assert.equal(done!.stations.build.state, "done");
  assert.equal(done!.stations.review.state, "done");
});

test("an order of a feature resolves to the feature's row, by its repository and slug", () => {
  const sliced = line(
    [order("s1", { state: "merged" }), order("s2"), order("land")],
    [[member("s1", "f"), member("s2", "f"), member("land", "f", 1)]],
  );
  const whole = line([order("one")], [[member("one", "g", 1)]]);
  const rows = [...sliced, ...whole];

  assert.match(sliced[0]!.anchor, /^line-[0-9a-f]{8}$/);
  for (const slug of ["s1", "s2", "land"]) assert.equal(anchorOf(rows, "/r", slug), sliced[0]!.anchor, slug);
  assert.equal(anchorOf(rows, "/r", "one"), whole[0]!.anchor);

  const elsewhere = lineOf([{ repo: "/other", name: "other", orders: [order("one")] }], [], []);
  assert.notEqual(anchorOf(elsewhere, "/other", "one"), whole[0]!.anchor);
  assert.equal(anchorOf(rows, "/r", "nothing"), null);
  assert.equal(anchorOf(rows, "/other", "one"), null);
  assert.equal(anchorOf(line([order("gone", { state: "merged" })]), "/r", "gone"), null);
});

test("rows are sorted by tone, and a running request is on the line", () => {
  const orders = [
    order("waiting"),
    order("held", { hold: {} }),
    order("running", { tasks: [task("implementer", "running", ["not_started", 1], ["running", 3])] }),
    order("needed", { state: "blocked" }),
    order("merged", { state: "merged" }),
  ];
  const rows = lineOf(repo(...orders), [request("q")], orders.map((o) => [member(o.order)]));
  assert.deepEqual(rows.map((row) => [row.id, row.tone, row.since]), [
    ["needed", "attention", null],
    ["running", "running", at(3)],
    ["q", "running", at(9)],
    ["held", "held", null],
    ["waiting", "waiting", null],
  ]);
  assert.equal(rows[2]!.stations.request.state, "running");
});
