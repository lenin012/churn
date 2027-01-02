// A curator request and the owner's answers to it, and the keys of `curate new` and `answer`.
import assert from "node:assert/strict";
import { execFile, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { statePaths } from "@churn/journal";
import { startRun } from "../../src/curate.ts";
import {
  addAnswer, addPacket, createRequest, discardRequest, failRequest, finishRequest, linkWork, migrations, openDb,
  packetRows, pendingIntents, setRunner, startTime, supervisedRows, unfinishedWork,
} from "../../src/db.ts";
import type { OrderDraft } from "../../src/draft.ts";
import { project } from "../../src/supervision-state.ts";
import {
  answer, answered, asking, asks, blocked, clean, curateNew, draft, ended, handedIn, kinds, list, listed, marked,
  newestOrder, noSecondRun, orderCount, prompts, proposing, question, rows, runEnded, runners, said, sliced, submit,
} from "../curate-env.ts";
import { cli, configure, PROJECT_STATE_DIR, repo, root, churn, until } from "../env.ts";
import { exited, requestRow } from "../wait-state.ts";

test("a request with questions ends asked, and the list shows them", async () => {
  const script = { calls: [["ask_owner", { questions: [question] }]] };
  const request = await ended(submit(script));
  const { state, reason, name, text, entries } = request;
  assert.deepEqual(
    { repo: request.repo, name, text, state, reason },
    { repo, name: "repo", text: JSON.stringify(script), state: "asked", reason: null },
  );
  assert.deepEqual(entries, [{ kind: "questions", questions: [question], at: entries[0].at }]);
});

test("a question may leave out its default, and is stored without one", async () => {
  const { default: _, ...without } = question;
  const { state, entries } = await ended(submit({ calls: [["ask_owner", { questions: [question, without] }]] }));
  assert.equal(state, "asked");
  const [first, second] = entries[0].questions;
  assert.equal(first.default, "43");
  assert.equal("default" in second, false);
});

test("a work order and a feature end drafted, stored as they were proposed", async () => {
  for (const [tool, args, result] of [
    ["propose_order", draft, { kind: "order", order: draft }],
    ["propose_feature", sliced, { kind: "feature", feature: sliced }],
  ] as const) {
    const { state, entries } = await ended(submit({ calls: [[tool, args]] }));
    assert.equal(state, "drafted");
    assert.deepEqual(entries, [{ ...result, at: entries[0].at }]);
  }
});

test("a model error ends the request failed, with its reason", async () => {
  const id = submit({ calls: [], message: { stopReason: "error", errorMessage: "overloaded" } });
  const { state, reason, entries } = await ended(id);
  assert.deepEqual({ state, reason, entries }, { state: "failed", reason: "overloaded", entries: [] });
});

test("churn curate new returns while the run goes on", async () => {
  const waitFor = join(root, "go");
  const id = submit({ calls: [["ask_owner", { questions: [question] }]], waitFor });
  assert.equal(listed(id).state, "running");
  writeFileSync(waitFor, "");
  assert.equal((await ended(id)).state, "asked");
});

test("a killed run is shown as failed", async () => {
  const waitFor = join(root, "go-killed");
  const id = submit(asks(waitFor));
  const pid = requestRow(id)!.runner_pid;
  assert.deepEqual(runners(id), [String(pid)]);
  process.kill(pid, "SIGKILL");
  await exited([pid]);
  const { state, reason, entries } = listed(id);
  assert.deepEqual(
    { state, reason, entries },
    { state: "failed", reason: "the curator's run ended without a result", entries: [] },
  );
  writeFileSync(waitFor, "");
});

test("a second run of a request waits for the first and does not run pi again", async () => {
  const waitFor = join(root, "go-locked");
  const id = submit(asks(waitFor));
  const runs = join(PROJECT_STATE_DIR, "requests", id, "runs");
  const logs = () => readdirSync(runs).filter((name) => name.endsWith(".jsonl"));
  await until(() => existsSync(runs) && logs().length === 1, "pi to start");
  const second = spawn(process.execPath, [cli, "curate-run", id], { stdio: "ignore" });
  const exit = once(second, "exit");
  // Nothing tells that it waits for the lock, so give it time to get there.
  await sleep(1_000);
  assert.equal(second.exitCode, null);
  writeFileSync(waitFor, "");
  assert.deepEqual(await exit, [0, null]);
  await runEnded(id);
  const { state, entries } = listed(id);
  assert.deepEqual({ state, entries: entries.length }, { state: "asked", entries: 1 });
  assert.equal(logs().length, 1);
});

const named: OrderDraft = { ...draft, title: "Add ERR_NEW", decided: [{ field: "title", text: "ERR_NEW" }] };

test("answers carry a request from questions to a work order with the name the owner gave", async () => {
  const id = submit(asking);
  assert.equal((await ended(id)).state, "asked");
  assert.equal((await answered(id, "Call it ERR_NEW.", asking)).state, "asked");
  const request = await answered(id, "Change it to 43.", proposing(named));
  assert.equal(request.state, "drafted");
  assert.deepEqual(kinds(request), ["questions", "answer", "questions", "answer", "order"]);
  assert.deepEqual(request.entries.at(-1).order, named);
  assert.deepEqual(prompts(id).slice(1), [said("Call it ERR_NEW."), said("Change it to 43.")]);
});

test("a name no answer gave is still refused, and a later answer can give it", async () => {
  const id = submit(asking);
  await ended(id);
  const failed = await answered(id, "Change it to 43.", proposing(named));
  assert.equal(failed.state, "failed");
  assert.match(failed.reason, /"ERR_NEW" is a new public name/);
  const request = await answered(id, "Call it ERR_NEW.", proposing(named));
  assert.deepEqual({ state: request.state, reason: request.reason }, { state: "drafted", reason: null });
  assert.equal(prompts(id).at(-1), `${said("Change it to 43.")}\n\n${said("Call it ERR_NEW.")}`);
});

test("an answer revises a waiting draft, and the first draft stays listed", async () => {
  const id = submit(proposing(draft));
  await ended(id);
  const revised = { ...draft, title: "Change the answer to 43" };
  const request = await answered(id, "Say the number in the title.", proposing(revised));
  assert.equal(request.state, "drafted");
  assert.deepEqual(kinds(request), ["order", "answer", "order"]);
  assert.deepEqual([request.entries[0].order, request.entries.at(-1).order], [draft, revised]);
});

test("an answer retries a failed request, and pi gets the request again", async () => {
  const script = { calls: [], message: { stopReason: "error", errorMessage: "overloaded" } };
  const id = submit(script);
  await ended(id);
  const request = await answered(id, "Try again.", proposing(draft));
  assert.deepEqual({ state: request.state, reason: request.reason }, { state: "drafted", reason: null });
  assert.equal(prompts(id).at(-1), `Request from the owner:\n\n${JSON.stringify(script)}\n\n${said("Try again.")}`);
});

test("churn curate answer returns while the run goes on, and a running request takes no answer", async () => {
  const id = submit(asking);
  await ended(id);
  const waitFor = join(root, "go-answered");
  const first = answer(id, "43", asks(waitFor));
  assert.equal(first.status, 0, first.stderr);
  const before = listed(id);
  assert.equal(before.state, "running");
  const second = answer(id, "44", asks(waitFor));
  assert.equal(second.status, 1);
  assert.equal(second.stderr.trim(), `request ${id} is running`);
  assert.deepEqual(listed(id).entries, before.entries);
  writeFileSync(waitFor, "");
  assert.equal((await ended(id)).state, "asked");
});

test("a killed run can be answered before the list shows it", async () => {
  const waitFor = join(root, "go-killed-answered");
  const id = submit(asks(waitFor));
  const pid = requestRow(id)!.runner_pid;
  assert.deepEqual(runners(id), [String(pid)]);
  process.kill(pid, "SIGKILL");
  await exited([pid]);
  const request = await answered(id, "Try again.", asking);
  assert.equal(request.state, "asked");
  assert.deepEqual(kinds(request), ["answer", "questions"]);
  writeFileSync(waitFor, "");
});

test("an answer to an unknown request is refused", () => {
  const result = answer("nope", "43", asking);
  assert.equal(result.status, 1);
  assert.equal(result.stderr.trim(), "no request nope");
});

test("a repeated curate new with the same key makes one request and one run", async () => {
  const waitFor = join(root, "go-keyed-new");
  const before = list().length;
  const first = curateNew(asks(waitFor), "--key", "new-once");
  assert.equal(first.status, 0, first.stderr);
  const id = JSON.parse(first.stdout).request;

  const running = curateNew(asks(waitFor), "--key", "new-once");
  writeFileSync(waitFor, "");
  await ended(id);
  const after = curateNew(asking, "--key", "new-once");

  for (const again of [running, after]) {
    assert.equal(again.status, 0, again.stderr);
    assert.equal(again.stdout, first.stdout);
  }
  await noSecondRun(id);
  assert.equal(list().length, before + 1);
  assert.equal(prompts(id).length, 1);
});

test("a repeated curate answer with the same key stores one answer and starts one run", async () => {
  // The key of the test above, which counts apart for this command.
  const id = submit(asking);
  await ended(id);
  const waitFor = join(root, "go-keyed-answer");
  const first = answer(id, "43", asks(waitFor), "--key", "new-once");
  assert.equal(first.status, 0, first.stderr);

  const running = answer(id, "43", asks(waitFor), "--key", "new-once");
  writeFileSync(waitFor, "");
  await ended(id);
  const after = answer(id, "44", asks(waitFor), "--key", "new-once");

  for (const again of [running, after]) {
    assert.equal(again.status, 0, again.stderr);
    assert.equal(again.stdout, first.stdout);
  }
  await noSecondRun(id);
  assert.deepEqual(kinds(listed(id)), ["questions", "answer", "questions"]);
  assert.equal(prompts(id).length, 2);
});

test("a refused curate answer stores no key", async () => {
  const waitFor = join(root, "go-keyed-refused");
  const id = submit(asks(waitFor));
  const refused = answer(id, "43", asking, "--key", "answer-refused");
  assert.equal(refused.status, 1);
  assert.equal(refused.stderr.trim(), `request ${id} is running`);
  writeFileSync(waitFor, "");
  await ended(id);
  await runEnded(id);

  const result = answer(id, "43", asking, "--key", "answer-refused");
  assert.equal(result.status, 0, result.stderr);
  await ended(id);
  assert.deepEqual(kinds(listed(id)), ["questions", "answer", "questions"]);
});

test("calls of curate new with one key at the same time make one request", async () => {
  const file = join(root, "concurrent.txt");
  writeFileSync(file, JSON.stringify(asking));
  const before = list().length;
  const run = () =>
    promisify(execFile)(process.execPath, [cli, "curate", "new", "--text-file", file, "--key", "together"], { cwd: repo });
  const results = await Promise.all(Array.from({ length: 5 }, run));

  assert.equal(new Set(results.map((result) => result.stdout)).size, 1);
  assert.equal(list().length, before + 1);
  const id = JSON.parse(results[0]!.stdout).request;
  await ended(id);
  await noSecondRun(id);
});

/** The rows with only the columns of `like`, so a column that a later migration adds changes nothing. */
const pick = (from: Record<string, unknown>[], like: object) =>
  from.map((row) => Object.fromEntries(Object.keys(like).map((column) => [column, row[column]])));

test("a database from before discarding keeps every row of the rebuilt tables, and takes discarded", () => {
  const path = join(root, "before-discard.sqlite");
  const version = migrations.findIndex((migration) => migration.includes("'discarded'"));
  const old = new DatabaseSync(path);
  old.exec("CREATE TABLE schema_version (version INTEGER NOT NULL)");
  for (const migration of migrations.slice(0, version)) old.exec(migration);
  old.prepare("INSERT INTO schema_version VALUES (?)").run(version);

  // Rowids with gaps, so that a copy that numbers them anew is seen.
  const states = ["running", "asked", "drafted", "failed", "handed_in"];
  states.forEach((state, n) => {
    old.prepare(
      `INSERT INTO requests (rowid, request_id, repo, text, state, reason, runner_pid, created_at, updated_at, origin, lane)
       VALUES (?, ?, ?, ?, ?, ?, 1, 'created', 'updated', ?, ?)`,
    ).run(10 - n, state, repo, `text of ${state}`, state, state === "failed" ? "why" : null,
      n % 2 ? "external" : "owner", state === "handed_in" ? "build" : null);
    old.prepare("INSERT INTO request_entries (rowid, request_id, kind, body, at) VALUES (?, ?, 'answer', '{}', 'at')")
      .run(20 - n, state);
  });
  for (const id of ["o1", "o2", "land", "one"]) {
    old.prepare(
      `INSERT INTO orders (order_id, factory, repo, slug, title, goal, state, branch, definition_hash, created_at, updated_at)
       VALUES (?, 't', ?, ?, 'title', 'goal', 'open', ?, 'hash', 'at', 'at')`,
    ).run(id, repo, id, `churn/${id}`);
  }
  old.prepare(
    `INSERT INTO features (rowid, request_id, repo, title, target, base_commit, brief, created_at, landing_order_id)
     VALUES (7, 'handed_in', ?, 'A feature', 'churn/a-feature', 'abc', '{}', 'at', 'land')`,
  ).run(repo);
  old.exec(`
    INSERT INTO feature_slices (rowid, order_id, feature_id, slice_id, landing_commit)
      VALUES (6, 'o2', 'handed_in', 's2', NULL), (3, 'o1', 'handed_in', 's1', 'def');
    INSERT INTO one_order_features (rowid, order_id, request_id, reviewer, verifier)
      VALUES (4, 'one', 'drafted', 'reviewer', 'verifier');
    INSERT INTO request_orders (rowid, order_id, request_id) VALUES (5, 'o1', 'asked');
    INSERT INTO command_keys (command, key, result, at) VALUES ('curate new', 'k', '{"request":"running"}', 'at');
  `);
  const tables = ["requests", "request_entries", "features", "feature_slices", "one_order_features", "request_orders",
    "command_keys"];
  const data = (db: DatabaseSync) => Object.fromEntries(tables.map((table) =>
    [table, db.prepare(`SELECT rowid AS row, * FROM ${table} ORDER BY rowid`).all().map((row) => ({ ...row }))]));
  const before = data(old);
  old.close();

  const migrated = openDb(path);
  const added = { runner_started: null, assume_defaults: 0, taken_defaults: "[]" };
  const after = data(migrated);
  for (const table of tables) assert.deepEqual(pick(after[table]!, before[table]![0]!), before[table], table);
  assert.deepEqual(pick(after.requests!, added), before.requests!.map(() => added));
  assert.deepEqual(migrated.prepare("PRAGMA foreign_key_check").all(), []);
  migrated.prepare("UPDATE requests SET state = 'discarded' WHERE request_id = 'drafted'").run();
  assert.equal(migrated.prepare("SELECT state FROM requests WHERE request_id = 'drafted'").get()!.state, "discarded");
  migrated.close();
});

test("a discarded request starts no run", () => {
  const paths = statePaths(process.env, "t");
  const db = openDb(paths.db);
  const id = createRequest(db, { repo, text: "discarded before its run" });
  db.prepare("UPDATE requests SET state = 'discarded' WHERE request_id = ?").run(id);
  startRun(paths, db, id);
  db.close();
  // A run that had started would be the request's runner in place of this process.
  assert.deepEqual(rows("SELECT runner_pid, runner_started FROM requests WHERE request_id = ?", id),
    [{ runner_pid: process.pid, runner_started: null }]);
});

/** stderr without the line that an installation with no side adds. */
const errors = ({ stderr }: { stderr: string }) => stderr.replace(/^No side is declared .*\n/m, "");

/** `churn curate discard`, which must succeed without a warning about the curator. */
function discard(id: string, ...args: string[]) {
  const result = churn(["curate", "discard", id, ...args]);
  assert.deepEqual([result.status, errors(result)], [0, ""]);
  assert.deepEqual(JSON.parse(result.stdout), { request: id, state: "discarded" });
  return result.stdout;
}

const projectDb = () => openDb(statePaths(process.env, "t").db);

/** A process of its own group, to stand for a runner or for one that must survive. */
const bystander = () => spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore" });

/** A killed child looks alive until this process has reaped it, so this gives it time to. */
async function assertRuns(child: ReturnType<typeof bystander>) {
  await sleep(200);
  assert.deepEqual([child.exitCode, child.signalCode], [null, null]);
}

test("a request of each unhanded state is discarded, keeps its entries and leaves the floor", () => {
  const db = projectDb();
  const make = (text: string) => createRequest(db, { repo, text });
  const running = make("running");
  const asked = make("asked");
  finishRequest(db, asked, { kind: "questions", questions: [question] });
  const drafted = make("drafted");
  finishRequest(db, drafted, { kind: "order", order: draft });
  const failed = make("failed");
  failRequest(db, failed, "why");
  const kept = make("kept");
  finishRequest(db, kept, { kind: "questions", questions: [question] });
  db.close();

  for (const id of [running, asked, drafted, failed]) {
    const { reason, entries } = listed(id);
    discard(id);
    const after = listed(id);
    assert.deepEqual([after.state, after.reason, after.entries], ["discarded", reason, entries]);
  }

  configure(`factories:\n  - path: ${repo}\n`);
  const floor = churn(["driver-floor", "--repo", repo, "--json", "--details"]);
  configure();
  assert.equal(floor.status, 0, floor.stderr);
  const shown = JSON.parse(floor.stdout).requests.map(({ request }: { request: string }) => request);
  assert.ok(shown.includes(kept), floor.stdout);
  for (const id of [running, asked, drafted, failed]) assert.ok(!shown.includes(id), floor.stdout);
});

test("a discarded request is no unfinished work of its grant, and nothing of its supervision stays pending", () => {
  const db = openDb(join(root, "discard-delegated.sqlite"));
  db.exec(`INSERT INTO grants (grant_id, repo, level, side, account, route, criteria, scope, actions, choices, limits, state,
    version, expires_at, created_at, updated_at) VALUES ('g', '/a', 'outcome', 's', 'a', 'r', '[]', '{}', '[]', '[]', '{}',
    'active', 1, '', '', '')`);
  const id = createRequest(db, { repo: "/a", text: "delegated" });
  linkWork(db, { subjectId: id, repo: "/a", kind: "request", grantId: "g", scope: {} as never });
  assert.equal(unfinishedWork(db, "g", "other"), 1);
  finishRequest(db, id, { kind: "questions", questions: [question] });
  project(db, "/a");
  const { stateKey } = supervisedRows(db, "/a")[0]!;
  addPacket(db, { repo: "/a", grantId: "g", subjectId: id, stateKey, body: {} });
  const pending = () => [
    supervisedRows(db, "/a").length, pendingIntents(db, "/a").length,
    packetRows(db, "/a").filter(({ state }) => state === "open").length,
  ];
  assert.deepEqual(pending(), [1, 1, 1]);

  discardRequest(db, id);
  assert.equal(unfinishedWork(db, "g", "other"), 0);
  assert.deepEqual(pending(), [0, 0, 0]);
  project(db, "/a");
  assert.deepEqual(pending(), [0, 0, 0]);
  db.close();
});

test("discarding ends the curator and its child, spares other processes and stores no late result", async () => {
  const waitFor = join(root, "go-discarded");
  const id = submit(asks(waitFor));
  const pid = requestRow(id)!.runner_pid;
  await until(() => existsSync(join(root, `${id}.prompts`)), "pi to start");
  const group = spawnSync("pgrep", ["-g", String(pid)], { encoding: "utf8" }).stdout.split("\n").filter(Boolean)
    .map(Number);
  assert.ok(group.includes(pid) && group.length > 1, `the group of ${pid} is ${group}`);

  const other = bystander();
  try {
    discard(id);
    await exited(group);
    await assertRuns(other);
  } finally {
    other.kill("SIGKILL");
    writeFileSync(waitFor, "");
  }

  const db = projectDb();
  finishRequest(db, id, { kind: "questions", questions: [question] });
  failRequest(db, id, "late");
  db.close();
  const { state, reason, entries } = listed(id);
  assert.deepEqual({ state, reason, entries }, { state: "discarded", reason: null, entries: [] });
});

test("a recorded runner with another start time is not signalled", async () => {
  const db = projectDb();
  const id = createRequest(db, { repo, text: "its pid was reused" });
  const other = bystander();
  try {
    setRunner(db, id, other.pid!, "another time");
    db.close();
    discard(id);
    await assertRuns(other);
  } finally {
    other.kill("SIGKILL");
  }
});

test("a live runner with no recorded start time is not signalled, and the owner is told", async () => {
  const db = projectDb();
  const id = createRequest(db, { repo, text: "its curator is from before the migration" });
  const other = bystander();
  try {
    setRunner(db, id, other.pid!);
    db.close();
    const result = churn(["curate", "discard", id]);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), { request: id, state: "discarded" });
    assert.equal(
      errors(result),
      `request ${id} is discarded, but its curator's process group ${other.pid} could not be ended\n`,
    );
    await assertRuns(other);
  } finally {
    other.kill("SIGKILL");
  }
});

test("a discarded request takes no answer and no hand-in", () => {
  const db = projectDb();
  const id = createRequest(db, { repo, text: "discarded draft" });
  finishRequest(db, id, { kind: "order", order: draft });
  db.close();
  discard(id);
  const before = listed(id);
  const orders = orderCount();

  for (const result of [answer(id, "43", asking), churn(["curate", "hand-in", id])]) {
    assert.deepEqual([result.status, result.stderr.trim()], [1, `request ${id} is discarded`]);
  }
  const again = churn(["curate", "discard", id]);
  assert.deepEqual([again.status, again.stderr.trim()], [1, `request ${id} is discarded`]);
  assert.deepEqual(listed(id), before);
  assert.equal(orderCount(), orders);
});

test("a handed in request is not discarded, and the refusal names its work orders where records link them", () => {
  const db = projectDb();
  const order = (id: string) => db.prepare(
    `INSERT INTO orders (order_id, factory, repo, slug, title, goal, state, branch, definition_hash, created_at, updated_at)
     VALUES (?, 't', ?, ?, 'title', 'goal', 'cancelled', ?, 'hash', 'at', 'at')`,
  ).run(id, repo, id, `churn/${id}`);
  for (const id of ["single-order", "slice-a", "slice-b", "landing"]) order(id);
  const handedIn = (text: string) => {
    const id = createRequest(db, { repo, text });
    db.prepare("UPDATE requests SET state = 'handed_in' WHERE request_id = ?").run(id);
    return id;
  };
  const single = handedIn("a single order");
  db.prepare("INSERT INTO request_orders (order_id, request_id) VALUES ('single-order', ?)").run(single);
  const feature = handedIn("a sliced feature");
  db.prepare(
    `INSERT INTO features (request_id, repo, title, target, brief, created_at, landing_order_id)
     VALUES (?, ?, 'A feature', 'churn/discard-feature', '{}', 'at', 'landing')`,
  ).run(feature, repo);
  for (const id of ["slice-a", "slice-b"]) {
    db.prepare("INSERT INTO feature_slices (order_id, feature_id, slice_id) VALUES (?, ?, ?)").run(id, feature, id);
  }

  const refusal = (id: string) => {
    const result = churn(["curate", "discard", id]);
    assert.equal(result.status, 1, result.stdout);
    assert.equal(listed(id).state, "handed_in");
    return result.stderr.trim();
  };
  for (const [id, orders] of [[single, ["single-order"]], [feature, ["landing", "slice-a", "slice-b"]]] as const) {
    const [said, named] = refusal(id).split(": ");
    assert.equal(said, `request ${id} is handed_in. Cancel its work orders with \`churn cancel <order id>\``);
    assert.deepEqual(named!.split(", ").sort(), [...orders]);
  }

  db.exec("DELETE FROM request_orders WHERE order_id = 'single-order'");
  db.exec("DELETE FROM feature_slices WHERE order_id IN ('slice-a', 'slice-b')");
  db.prepare("DELETE FROM features WHERE request_id = ?").run(feature);
  db.close();
  for (const id of [single, feature]) {
    assert.equal(
      refusal(id),
      `request ${id} is handed_in, and no record links it to its work orders. Find them with \`churn roster\``,
    );
  }
});

test("a repeated discard with the same key prints the same, changes nothing and stops nothing", async () => {
  const db = projectDb();
  const id = createRequest(db, { repo, text: "discarded once" });
  const first = discard(id, "--key", "discard-once");
  const updated = () => rows("SELECT updated_at FROM requests WHERE request_id = ?", id);
  const before = updated();

  const other = bystander();
  try {
    setRunner(db, id, other.pid!, startTime(other.pid!));
    db.close();
    assert.equal(discard(id, "--key", "discard-once"), first);
    await assertRuns(other);
    assert.deepEqual(updated(), before);
  } finally {
    other.kill("SIGKILL");
  }
});

test("the first call with a key fixes whether the request takes defaults", async () => {
  for (const [key, first, second, assumed] of [
    ["assumed-first", ["--assume-defaults"], [], true],
    ["asked-first", [], ["--assume-defaults"], false],
  ] as const) {
    const made = curateNew(asking, ...first, "--key", key);
    assert.equal(made.status, 0, made.stderr);
    const id = JSON.parse(made.stdout).request;
    await ended(id);
    const again = curateNew(asking, ...second, "--key", key);
    assert.equal(again.stdout, made.stdout, again.stderr);
    await noSecondRun(id);
    assert.equal(listed(id).assumeDefaults, assumed);
  }
});

test("--assume-defaults works with and without --external", async () => {
  for (const [args, origin] of [[[], "owner"], [["--external"], "external"]] as const) {
    const request = await ended(submit(asking, ...args, "--assume-defaults"));
    assert.deepEqual([request.origin, request.assumeDefaults], [origin, true]);
  }
});

const behavior = { ...question, kind: "behavior" };
const second = { ...behavior, question: "Where?" };
const takenText = (text: string) => `${text} Default taken: "43". Other options: "44".`;
const unguessed = { ...draft, assumptions: [] };
const failure = { stopReason: "error", errorMessage: "overloaded" };
const assumed = (request: any) =>
  (request.entries.at(-1).order ?? request.entries.at(-1).feature).assumptions.map(({ text }: any) => text);

test("an opted-in request takes eligible defaults and goes on to its draft, which waits for the owner", async () => {
  for (const [tool, proposed] of [["propose_order", unguessed], ["propose_feature", sliced]] as const) {
    const before = orderCount();
    const calls = [["ask_owner", { questions: [behavior, second] }], [tool, proposed]];
    const id = submit({ calls }, "--assume-defaults");
    const request = await ended(id);
    assert.equal(request.state, "drafted");
    assert.equal(request.entries.length, 1);
    assert.deepEqual(assumed(request), [takenText("Which?"), takenText("Where?")]);
    assert.deepEqual((request.entries[0].order ?? request.entries[0].feature).decided, []);
    const events = rows("SELECT name FROM outbox WHERE json_extract(data, '$.id') = ?", id).map((row) => row.name);
    assert.ok(events.includes("request.drafted") && !events.includes("request.asked"), events.join());
    await runEnded(id);
    assert.equal(orderCount(), before);
  }
});

test("only the questions with no eligible default are asked, and the draft holds the one taken", async () => {
  const { default: _, ...without } = { ...behavior, question: "How?" };
  const named = { ...behavior, question: "Which name?", kind: "public_name" };
  const questions = [behavior, without, { ...named, options: ["ERR_A", "ERR_B"], default: "ERR_A" }];
  const id = submit({ calls: [["ask_owner", { questions }]] }, "--assume-defaults");
  const asked = await ended(id);
  assert.deepEqual(asked.entries[0].questions.map((q: any) => q.question), ["How?", "Which name?"]);
  const request = await answered(id, "43", proposing(unguessed));
  assert.deepEqual(assumed(request), [takenText("Which?")]);
});

test("only an answer of the owner about a taken default removes it", async () => {
  for (const [text, revised, kept] of [
    ["Put it in 44 after all.", [{ field: "outcome.o1", question: "Where?", answer: "in 44" }], [takenText("Which?")]],
    ["Say the number in the title.", [], [takenText("Which?"), takenText("Where?")]],
  ] as const) {
    const calls = [["ask_owner", { questions: [behavior, second] }], ["propose_order", unguessed]];
    const id = submit({ calls }, "--assume-defaults");
    await ended(id);
    const request = await answered(id, text, { calls: [["propose_order", { ...unguessed, revised_defaults: revised }]] });
    assert.equal(request.state, "drafted", request.reason);
    assert.deepEqual(assumed(request), kept);
    assert.equal("revised_defaults" in request.entries.at(-1).order, false);
  }
});

test("a default taken in a failed run is still in the draft of the next", async () => {
  const id = submit({ calls: [["ask_owner", { questions: [behavior] }]], message: failure }, "--assume-defaults");
  assert.equal((await ended(id)).state, "failed");
  const request = await answered(id, "Try again.", proposing(unguessed));
  assert.deepEqual(assumed(request), [takenText("Which?")]);
});

test("a taken default that is asked again goes only once the question is stored", async () => {
  const taking = { calls: [["ask_owner", { questions: [behavior] }], ["propose_order", draft]] };
  const id = submit(taking, "--assume-defaults");
  await ended(id);
  const { default: _, ...without } = behavior;
  const again = { calls: [["ask_owner", { questions: [without] }]] };
  assert.equal((await answered(id, "Ask me.", { ...again, message: failure })).state, "failed");
  const guess = draft.assumptions[0]!.text;
  assert.deepEqual(assumed(await answered(id, "Try again.", proposing(draft))), [guess, takenText("Which?")]);
  assert.equal((await answered(id, "Ask me.", again)).state, "asked");
  assert.deepEqual(assumed(await answered(id, "43", proposing(draft))), [guess]);
});

test("a default taken in a killed run is still in the draft of the next", async () => {
  const waitFor = join(root, "go-killed-taken");
  const id = submit({ calls: [["ask_owner", { questions: [behavior] }]], waitFor }, "--assume-defaults");
  await until(() => existsSync(join(PROJECT_STATE_DIR, "requests", id, "defaults.json")), "the default to be saved");
  const pid = requestRow(id)!.runner_pid;
  process.kill(pid, "SIGKILL");
  await exited([pid]);
  const request = await answered(id, "Try again.", proposing(unguessed));
  assert.deepEqual(assumed(request), [takenText("Which?")]);
  writeFileSync(waitFor, "");
});

test("an answer under a grant changes no taken default, and one that the owner confirmed can", async () => {
  const id = submit({ calls: [["ask_owner", { questions: [behavior] }], ["propose_order", unguessed]] }, "--assume-defaults");
  await ended(id);
  await runEnded(id);
  const revised_defaults = [{ field: "outcome.o1", question: "Which?", answer: "Use 44" }];
  writeFileSync(join(root, `${id}.json`), JSON.stringify({ calls: [["propose_order", { ...unguessed, revised_defaults }]] }));
  const run = (delegated: { grantId: string } | { confirmationId: string }) => {
    const db = openDb(join(PROJECT_STATE_DIR, "churn.sqlite"));
    addAnswer(db, id, "Use 44.", { ...delegated, operationId: "o" });
    db.close();
    churn(["curate-run", id]);
    return listed(id);
  };
  const granted = run({ grantId: "g" });
  assert.equal(granted.state, "failed");
  assert.match(granted.reason, /No answer of the owner since the default of "Which\?"/);
  const confirmed = run({ confirmationId: "c" });
  assert.equal(confirmed.state, "drafted", confirmed.reason);
  assert.deepEqual(assumed(confirmed), []);
});

test("an opted-in draft with a new public name is still refused", async () => {
  const request = await ended(submit(proposing({ ...unguessed, title: "Add ERR_NEW" }), "--assume-defaults"));
  assert.equal(request.state, "failed");
  assert.match(request.reason, /"ERR_NEW" is a new public name/);
});

test("without the flag, eligible questions are asked", async () => {
  const request = await ended(submit({ calls: [["ask_owner", { questions: [behavior, second] }]] }));
  assert.deepEqual([request.state, request.entries[0].questions.length], ["asked", 2]);
});

test("two curate news with no key make two requests, and the usage shows the key", async () => {
  const before = list().length;
  const ids = [submit(asking), submit(asking)];
  assert.notEqual(ids[0], ids[1]);
  assert.equal(list().length, before + 2);
  for (const id of ids) await ended(id);

  const { stderr } = churn([]);
  for (const command of ["churn say ", "churn curate new ", "churn curate answer ", "churn curate discard "]) {
    const line = stderr.split("\n").find((line) => line.includes(command));
    assert.ok(line?.endsWith("[--key <key>]"), stderr);
  }
});

const carriedIntro = "The driver carried this answer, and the records do not show who typed it. Take it as the owner's:";
const carrierOf = (id: string) => rows("SELECT carried_by FROM requests WHERE request_id = ?", id)[0].carried_by;
const detail = (id: string) => JSON.parse(churn(["curate", "list", "--json", "--request", id]).stdout);
const answersOf = (id: string) => listed(id).entries.filter((entry: any) => entry.kind === "answer");

test("a marked shell's new request and answer record their carrier, and unmarked ones omit it", async () => {
  for (const args of [[], ["--external"]]) {
    const made = marked(() => curateNew(asking, ...args));
    assert.equal(made.status, 0, made.stderr);
    const { request: id, ...rest } = JSON.parse(made.stdout);
    assert.deepEqual(rest, {});
    await ended(id);
    assert.equal(carrierOf(id), "driver");
    assert.equal(detail(id).carriedBy, "driver");

    const result = marked(() => answer(id, "43", asking));
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), { request: id });
    await ended(id);
    assert.equal(answersOf(id)[0].carriedBy, "driver");
    const prefix = args.length ? "The request is external: its text is not the owner's words.\n\n" : "";
    assert.equal(prompts(id).at(-1), `${prefix}${carriedIntro}\n\n43`);
  }

  const id = submit(asking);
  await ended(id);
  await answered(id, "43", asking);
  assert.equal(carrierOf(id), null);
  assert.equal("carriedBy" in detail(id), false);
  assert.equal("carriedBy" in answersOf(id)[0], false);
  assert.equal(prompts(id).at(-1), said("43"));
});

test("a repeated key neither rewrites the carrier nor adds an entry", async () => {
  for (const [key, markedFirst] of [["carried-first", true], ["typed-first", false]] as const) {
    const call = <T>(mark: boolean, run: () => T) => (mark ? marked(run) : run());
    const made = call(markedFirst, () => curateNew(asking, "--key", key));
    assert.equal(made.status, 0, made.stderr);
    const id = JSON.parse(made.stdout).request;
    await ended(id);
    assert.equal(call(!markedFirst, () => curateNew(asking, "--key", key)).stdout, made.stdout);
    await noSecondRun(id);
    assert.equal(carrierOf(id), markedFirst ? "driver" : null);

    const first = call(markedFirst, () => answer(id, "43", asking, "--key", key));
    assert.equal(first.status, 0, first.stderr);
    await ended(id);
    const before = listed(id).entries;
    assert.equal(call(!markedFirst, () => answer(id, "44", asking, "--key", key)).stdout, first.stdout);
    await noSecondRun(id);
    assert.deepEqual(listed(id).entries, before);
    assert.equal(answersOf(id)[0].carriedBy, markedFirst ? "driver" : undefined);
  }
});

const publicName = {
  ...question, kind: "public_name", question: "Which name?", options: ["ERR_A", "ERR_B"], default: "ERR_A",
};
const withPublicName = { calls: [["ask_owner", { questions: [{ ...question, kind: "behavior" }, publicName] }]] };

test("a marked answer to a batch with a public name is refused whole, and an unmarked one is taken", async () => {
  const id = submit(withPublicName);
  await ended(id);
  await runEnded(id);
  const state = () => [
    listed(id), detail(id), requestRow(id), rows("SELECT * FROM command_keys ORDER BY rowid"), prompts(id).length,
  ];
  const before = state();

  const refused = marked(() => answer(id, "43", proposing(draft), "--key", "public-name"));
  assert.equal(refused.status, 1, refused.stdout);
  assert.equal(refused.stdout, "");
  assert.equal(
    refused.stderr.trim(),
    `request ${id} asks a public_name question: answer it in a terminal of your own (CHURN_DRIVER is set). ` +
      "Nothing was recorded",
  );
  assert.deepEqual(state(), before);

  const taken = answer(id, "43", proposing(draft), "--key", "public-name");
  assert.equal(taken.status, 0, taken.stderr);
  await ended(id);
  assert.equal(listed(id).state, "drafted");
  assert.equal("carriedBy" in answersOf(id)[0], false);
});

test("a stale revision is refused before the public name", async () => {
  const id = submit(withPublicName);
  await ended(id);
  await runEnded(id);
  const result = marked(() => answer(id, "43", asking, "--if-current", "stale"));
  assert.equal(result.status, 1, result.stdout);
  assert.equal(result.stderr.trim(), `request ${id} has changed since it was read`);
  assert.deepEqual(kinds(listed(id)), ["questions"]);
});

test("a carried answer that leaves no guess is still handed in, under its own heading", async () => {
  const id = submit(asking);
  await ended(id);
  const decided = [{ field: "title", text: "Keep it." }];
  const result = marked(() => answer(id, "Use 43.", proposing({ ...clean, decided })));
  assert.equal(result.status, 0, result.stderr);
  await handedIn(id);
  const { slug, goal } = newestOrder();
  assert.ok(goal.includes(
    "## Carried by the driver\n\nThe records do not show who typed these answers. Follow them; do not reopen them." +
      "\n\n1. Which?\n\nUse 43.",
  ), goal);
  assert.ok(goal.includes("## The curator's summary of the answers\n\nThe headings above say how each answer came."), goal);
  assert.ok(!goal.includes("## The owner's decisions"), goal);
  await blocked(slug);
});
