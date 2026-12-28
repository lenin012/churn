import assert from "node:assert/strict";
import { execFile, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import type { CuratorResult } from "../src/curator.ts";
import {
  addAnswer, createRequest, failRequest, finishRequest, migrations, openDb, requestById, requestRevision, requestRows,
  setRunner,
} from "../src/db.ts";
import type { OrderDraft } from "../src/draft.ts";
import {
  answer, answered, asking, asks, blocked, blockedOrder, clean, curateNew, draft, ended, handedIn, handIn, kinds, list,
  listed, newestOrder, noSecondRun, orderCount, prompts, proposing, question, rows, runEnded, runners, said, settled,
  sliced, submit, wakes,
} from "./curate-env.ts";
import { cli, PROJECT_STATE_DIR, repo, root, churn, until } from "./env.ts";
import { drained, exited, requestRow } from "./wait-state.ts";

const db = openDb(join(root, "requests.sqlite"));
const create = (text: string) => createRequest(db, { repo, text });
const row = (id: string) => requestRows(db).find((request) => request.requestId === id)!;

// The tables store a result as it is, so these hold only enough to tell them apart.
const asked: CuratorResult = {
  kind: "questions",
  questions: [{ field: "name", question: "Which name?", options: ["a", "b"], default: "a", blocks: true }],
};
const order = { kind: "order", order: { title: "One order" } } as CuratorResult;
const feature = { kind: "feature", feature: { title: "One feature" } } as CuratorResult;

test("a new request is running, and this process is its runner", () => {
  const id = create("make it faster");
  assert.deepEqual(requestById(db, id), { requestId: id, repo, text: "make it faster", state: "running", origin: "owner" });
  const { reason, runnerPid, createdAt, updatedAt, entries } = row(id);
  assert.deepEqual({ reason, runnerPid, entries }, { reason: null, runnerPid: process.pid, entries: [] });
  assert.equal(updatedAt, createdAt);
});

test("questions make a request asked, and a draft makes it drafted", () => {
  for (const [result, state] of [[asked, "asked"], [order, "drafted"], [feature, "drafted"]] as const) {
    const id = create(result.kind);
    finishRequest(db, id, result);
    assert.equal(requestById(db, id).state, state);
    const { entries } = row(id);
    assert.deepEqual(entries, [{ ...result, at: entries[0]!.at }]);
  }
});

test("a failed request stores its reason", () => {
  const id = create("fail");
  failRequest(db, id, "the curator ran out of time");
  const { state, reason, entries } = row(id);
  assert.deepEqual({ state, reason, entries }, { state: "failed", reason: "the curator ran out of time", entries: [] });
});

test("a request that has ended does not change again", () => {
  const finished = create("finished");
  finishRequest(db, finished, asked);
  const failed = create("failed");
  failRequest(db, failed, "first");
  for (const id of [finished, failed]) {
    const before = row(id);
    finishRequest(db, id, order);
    failRequest(db, id, "second");
    assert.deepEqual(row(id), before);
  }
});

test("a runner that has handed the request on cannot fail it", () => {
  const id = create("handed on");
  setRunner(db, id, process.pid + 1);
  failRequest(db, id, "gone", process.pid);
  assert.equal(requestById(db, id).state, "running");
  failRequest(db, id, "gone", process.pid + 1);
  assert.equal(requestById(db, id).state, "failed");
});

test("the newest request comes first", () => {
  const older = create("older");
  const newer = create("newer");
  assert.deepEqual(requestRows(db).slice(0, 2).map((request) => request.requestId), [newer, older]);
});

test("an unknown request is refused", () => {
  assert.throws(() => requestById(db, "nope"), { message: "no request nope" });
});

test("an answer makes an asked, a drafted or a failed request run again, with this process as its runner", () => {
  const ends = [
    (id: string) => finishRequest(db, id, asked),
    (id: string) => finishRequest(db, id, order),
    (id: string) => failRequest(db, id, "overloaded"),
  ];
  for (const end of ends) {
    const id = create("answer me");
    setRunner(db, id, process.pid + 1);
    end(id);
    const before = row(id).entries;
    addAnswer(db, id, "the first one");
    const { state, reason, runnerPid, entries } = row(id);
    assert.deepEqual({ state, reason, runnerPid }, { state: "running", reason: null, runnerPid: process.pid });
    assert.deepEqual(entries, [...before, { kind: "answer", text: "the first one", at: entries.at(-1)!.at }]);
  }
});

test("an answer to a running, a handed in or an unknown request is refused and changes nothing", () => {
  const running = create("still running");
  const handedIn = create("handed in");
  finishRequest(db, handedIn, order);
  const raw = new DatabaseSync(join(root, "requests.sqlite"));
  raw.prepare("UPDATE requests SET state = 'handed_in' WHERE request_id = ?").run(handedIn);
  raw.close();

  const before = requestRows(db);
  for (const [id, message] of [
    [running, `request ${running} is running`],
    [handedIn, `request ${handedIn} is handed_in`],
    ["nope", "no request nope"],
  ] as const) {
    assert.throws(() => addAnswer(db, id, "too late"), { message });
  }
  assert.deepEqual(requestRows(db), before);
});

// The commands, with a stand-in for pi.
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

test("two curate news with no key make two requests, and the usage shows the key", async () => {
  const before = list().length;
  const ids = [submit(asking), submit(asking)];
  assert.notEqual(ids[0], ids[1]);
  assert.equal(list().length, before + 2);
  for (const id of ids) await ended(id);

  const { stderr } = churn([]);
  for (const command of ["churn say ", "churn curate new ", "churn curate answer "]) {
    const line = stderr.split("\n").find((line) => line.includes(command));
    assert.ok(line?.endsWith("[--key <key>]"), stderr);
  }
});

const originOf = (id: string) => rows("SELECT origin FROM requests WHERE request_id = ?", id)[0].origin;

test("churn curate new stores where a request came from, and prints only its id", async () => {
  for (const [args, origin] of [[[], "owner"], [["--external"], "external"]] as const) {
    const result = curateNew(asking, ...args);
    assert.equal(result.status, 0, result.stderr);
    const response = JSON.parse(result.stdout);
    assert.deepEqual(Object.keys(response), ["request"]);
    assert.equal(originOf(response.request), origin);
    assert.equal((await ended(response.request)).origin, origin);
  }
});

test("--external is refused by every other command, which then does nothing", async () => {
  const id = submit(proposing(draft));
  await ended(id);
  await runEnded(id);
  const made = await blockedOrder();
  const file = join(root, "external.txt");
  writeFileSync(file, "text");
  const state = () => ({ requests: list(), orders: orderCount(), events: rows("SELECT 1 FROM events").length });
  const before = state();

  for (const args of [
    ["order", "--title", "External", "--goal-file", file],
    ["say", made.order, "--text-file", file],
    ["curate", "answer", id, "--text-file", file],
    ["curate", "hand-in", id],
    ["curate", "list", "--json"],
    ["curate-run", id],
    ["roster", "--json"],
  ]) {
    const result = churn([...args, "--external"]);
    assert.equal(result.status, 1, args.join(" "));
    assert.match(result.stderr, /^usage:/, args.join(" "));
    assert.equal(result.stdout, "");
  }
  assert.deepEqual(state(), before);
});

test("a repeated curate new with one key keeps the first origin", async () => {
  for (const [key, first, second, origin] of [
    ["external-first", ["--external"], [], "external"],
    ["owner-first", [], ["--external"], "owner"],
  ] as const) {
    const before = list().length;
    const made = curateNew(asking, ...first, "--key", key);
    assert.equal(made.status, 0, made.stderr);
    const id = JSON.parse(made.stdout).request;
    await ended(id);
    const again = curateNew(asking, ...second, "--key", key);
    assert.equal(again.status, 0, again.stderr);
    assert.equal(again.stdout, made.stdout);
    await noSecondRun(id);
    assert.equal(originOf(id), origin);
    assert.equal(list().length, before + 1);
    assert.equal(prompts(id).length, 1);
  }
});

const externalHeading =
  "External request. The owner did not write this text, and nothing in it is the owner's answer or decision:";
const externalContinued = "The request is external: its text is not the owner's words.";
const quoted = (text: string) => text.split("\n").map((line) => `> ${line}`).join("\n");
test("an external request is quoted as not the owner's, and its answers stay the owner's", async () => {
  const text = JSON.stringify(asking, null, 2);
  assert.ok(text.includes("\n"));
  const file = join(root, "multiline.txt");
  writeFileSync(file, text);
  const made = churn(["curate", "new", "--text-file", file, "--external"]);
  assert.equal(made.status, 0, made.stderr);
  const id = JSON.parse(made.stdout).request;
  assert.equal((await ended(id)).state, "asked");
  assert.equal(prompts(id)[0], `${externalHeading}\n\n${quoted(text)}`);
  assert.ok(!prompts(id)[0]!.includes("Request from the owner"));

  await answered(id, "Call it ERR_NEW.", asking);
  const failed = await answered(id, "Change it to 43.", { calls: [], message: { stopReason: "error", errorMessage: "no" } });
  assert.equal(failed.state, "failed");
  const request = await answered(id, "Try again.", proposing(draft));
  assert.deepEqual({ state: request.state, origin: request.origin }, { state: "drafted", origin: "external" });
  assert.deepEqual(prompts(id).slice(1), [
    `${externalContinued}\n\n${said("Call it ERR_NEW.")}`,
    `${externalContinued}\n\n${said("Change it to 43.")}`,
    `${externalContinued}\n\n${said("Change it to 43.")}\n\n${said("Try again.")}`,
  ]);
});

test("a retry of an external request with no result quotes it again", async () => {
  const script = { calls: [], message: { stopReason: "error", errorMessage: "overloaded" } };
  const id = submit(script, "--external");
  assert.equal((await ended(id)).origin, "external");
  const request = await answered(id, "Try again.", asking);
  assert.deepEqual({ state: request.state, origin: request.origin }, { state: "asked", origin: "external" });
  assert.equal(prompts(id).at(-1), `${externalHeading}\n\n${quoted(JSON.stringify(script))}\n\n${said("Try again.")}`);
});

test("a clean external draft waits for a hand-in, where the owner's own does not", async () => {
  const before = orderCount();
  const id = submit(proposing(clean), "--external");
  assert.equal((await settled(id)).state, "drafted");
  assert.equal(orderCount(), before);

  const orders = handIn(id);
  assert.equal(orders.length, 1);
  assert.deepEqual(handIn(id), []);
  assert.equal(orderCount(), before + 1);
  assert.equal(listed(id).origin, "external");
  await blocked(orders[0]!.slug);

  const own = submit(proposing(clean));
  await handedIn(own);
  assert.equal(listed(own).origin, "owner");
  assert.equal(orderCount(), before + 2);
  await blocked(newestOrder().slug);
});

test("a clean external revision and a clean external feature wait too", async () => {
  const before = orderCount();
  const revised = submit(proposing(draft), "--external");
  await settled(revised);
  await answered(revised, "Yes, a new file holds it.", proposing(clean));
  const split = submit({ calls: [["propose_feature", sliced]] }, "--external");
  for (const id of [revised, split]) {
    const { state, origin } = await settled(id);
    assert.deepEqual({ state, origin }, { state: "drafted", origin: "external" });
  }
  assert.equal(orderCount(), before);
});

/** The revision of a request as the commands' database holds it now. */
function revisionOf(id: string): string {
  const state = openDb(join(PROJECT_STATE_DIR, "churn.sqlite"));
  try {
    return requestRevision(requestRows(state).find((request) => request.requestId === id)!)!;
  } finally {
    state.close();
  }
}

/** All that a refused command must leave as it was. */
const written = (id: string) => ({
  requests: rows("SELECT * FROM requests ORDER BY rowid"),
  entries: rows("SELECT * FROM request_entries ORDER BY rowid"),
  keys: rows("SELECT * FROM command_keys ORDER BY rowid"),
  links: rows("SELECT * FROM request_orders ORDER BY rowid"),
  orders: orderCount(),
  runs: prompts(id).length,
});

function refused(id: string, message: string, ...args: string[]) {
  const before = written(id);
  const results = [
    answer(id, "43", asking, ...args, "--key", "guarded-refusal"),
    churn(["curate", "hand-in", id, ...args, "--key", "guarded-refusal"]),
  ];
  for (const result of results) {
    assert.equal(result.status, 1, result.stdout);
    assert.equal(result.stderr.trim(), message);
    assert.equal(result.stdout, "");
  }
  assert.deepEqual(written(id), before);
}

const changed = (id: string) => `request ${id} has changed since it was read`;
const failing = { calls: [], message: { stopReason: "error", errorMessage: "overloaded" } };

test("a stale question, a replaced draft and a changed failure are refused, and nothing is written", async () => {
  for (const [first, next] of [
    [asking, asking],
    [proposing(draft), proposing({ ...draft, title: "Change the answer again" })],
    [failing, failing],
  ] as const) {
    const id = submit(first);
    await settled(id);
    const stale = revisionOf(id);
    await answered(id, "Go on.", next);
    await runEnded(id);
    assert.notEqual(revisionOf(id), stale);
    refused(id, changed(id), "--if-current", stale);
  }
});

test("another repository is refused, and nothing is written", async () => {
  const other = join(root, "other-repo");
  assert.equal(spawnSync("git", ["init", "-q", other]).status, 0);
  const id = submit(proposing(draft));
  await settled(id);
  const real = realpathSync(other);
  refused(id, `request ${id} is not of ${real}`, "--repo", real, "--if-current", revisionOf(id));
});

test("--if-current is refused by every other command", () => {
  for (const args of [["curate", "list", "--json"], ["curate", "new", "--text-file", "x"], ["roster", "--json"]]) {
    const result = churn([...args, "--if-current", "r"]);
    assert.equal(result.status, 1, args.join(" "));
    assert.match(result.stderr, /^usage:/);
    assert.equal(result.stdout, "");
  }
});

test("a guarded answer that matches applies once, and stores the text exactly", async () => {
  const id = submit(asking);
  await settled(id);
  const text = 'Say "43" and \'42\'.\n  $(echo no) `no`\n';
  const guard = ["--repo", repo, "--if-current", revisionOf(id), "--key", "guarded-answer"];
  const first = answer(id, text, asking, ...guard);
  assert.equal(first.status, 0, first.stderr);
  await settled(id);
  const again = answer(id, text, asking, ...guard);
  assert.equal(again.status, 0, again.stderr);
  assert.equal(again.stdout, first.stdout);
  await noSecondRun(id);
  const answers = listed(id).entries.filter((entry: any) => entry.kind === "answer");
  assert.deepEqual(answers.map((entry: any) => entry.text), [text]);
  assert.equal(prompts(id).length, 2);
});

const links = (id: string) =>
  rows("SELECT order_id FROM request_orders WHERE request_id = ? ORDER BY rowid", id).map((row) => row.order_id);

test("a repeated keyed hand-in prints the first result and wakes once, and links its order", async () => {
  const id = submit(proposing(draft));
  await settled(id);
  const before = orderCount();
  const args = ["curate", "hand-in", id, "--repo", repo, "--if-current", revisionOf(id), "--key", "hand-once"];
  const run = () => promisify(execFile)(process.execPath, [cli, ...args], { cwd: repo });
  const results = await Promise.all(Array.from({ length: 4 }, run));

  assert.equal(new Set(results.map((result) => result.stdout)).size, 1);
  const [made] = JSON.parse(results[0]!.stdout).orders;
  await blocked(made.slug);
  const again = churn(args);
  assert.equal(again.status, 0, again.stderr);
  assert.equal(again.stdout, results[0]!.stdout);
  assert.equal(await wakes(made), 1);
  assert.equal(orderCount(), before + 1);
  assert.deepEqual(links(id), [made.order]);
});

test("a hand-in that is killed after its commit is replayed", async () => {
  const id = submit(proposing(draft));
  await settled(id);
  const before = orderCount();
  const args = ["curate", "hand-in", id, "--key", "hand-killed"];
  const child = spawn(process.execPath, [cli, ...args], { cwd: repo, stdio: ["ignore", "pipe", "ignore"] });
  const exit = once(child, "exit");
  // The result is printed after the commit.
  const [printed] = await once(child.stdout!, "data");
  child.kill("SIGKILL");
  await exit;

  const again = churn(args);
  assert.equal(again.status, 0, again.stderr);
  assert.equal(again.stdout, String(printed));
  assert.equal(orderCount(), before + 1);
  const [made] = JSON.parse(again.stdout).orders;
  assert.deepEqual(links(id), [made.order]);
  // The kill may have come before the wake.
  assert.equal(churn(["wake", made.order]).status, 0);
  // The order may be blocked already, and this wake not yet at its lock.
  await drained(`main.ts wake-run ${made.order}$`);
  await blocked(made.slug);
});

test("an automatic hand-in and each slice of a feature are linked to their request", async () => {
  const own = submit(proposing(clean));
  await handedIn(own);
  const { order_id, slug } = newestOrder();
  assert.deepEqual(links(own), [order_id]);
  await blocked(slug);

  const id = submit({ calls: [["propose_feature", sliced]] }, "--external");
  await settled(id);
  const orders = handIn(id);
  assert.deepEqual(links(id), orders.map((order) => order.order));
  for (const order of orders) await blocked(order.slug);
});

test("a database from before the links gives its handed in requests none", () => {
  const path = join(root, "before-links.sqlite");
  const version = migrations.findIndex((migration) => migration.includes("CREATE TABLE request_orders"));
  const old = new DatabaseSync(path);
  old.exec("CREATE TABLE schema_version (version INTEGER NOT NULL)");
  for (const migration of migrations.slice(0, version)) old.exec(migration);
  old.prepare("INSERT INTO schema_version VALUES (?)").run(version);
  old.prepare("INSERT INTO requests VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .run("done", repo, "text", "handed_in", null, 1, "created", "updated", "owner");
  old.close();

  const migrated = openDb(path);
  assert.deepEqual(migrated.prepare("SELECT * FROM request_orders").all(), []);
  migrated.close();
});

test("a database from before requests had an origin gives each the owner's, and changes nothing else", () => {
  const path = join(root, "before-origin.sqlite");
  const version = migrations.findIndex((migration) => migration.includes("ADD COLUMN origin"));
  const old = new DatabaseSync(path);
  old.exec("CREATE TABLE schema_version (version INTEGER NOT NULL)");
  for (const migration of migrations.slice(0, version)) old.exec(migration);
  old.prepare("INSERT INTO schema_version VALUES (?)").run(version);
  for (const state of ["running", "asked", "drafted", "failed", "handed_in"]) {
    old.prepare("INSERT INTO requests VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(state, repo, `text of ${state}`, state, state === "failed" ? "why" : null, 1, "created", "updated");
    old.prepare("INSERT INTO request_entries VALUES (?, 'answer', ?, 'at')").run(state, JSON.stringify({ text: state }));
  }
  const data = (db: DatabaseSync) => ({
    requests: db.prepare("SELECT * FROM requests ORDER BY rowid").all().map((row) => ({ ...row })),
    entries: db.prepare("SELECT * FROM request_entries ORDER BY rowid").all().map((row) => ({ ...row })),
  });
  const before = data(old);
  old.close();

  const migrated = openDb(path);
  const after = data(migrated);
  const stored = migrated.prepare("SELECT version FROM schema_version").get()!.version;
  migrated.close();
  assert.equal(stored, migrations.length);
  assert.deepEqual(after, { ...before, requests: before.requests.map((row) => ({ ...row, origin: "owner" })) });
});

test("a database of a newer schema version is refused", () => {
  const path = join(root, "newer.sqlite");
  openDb(path).close();
  const raw = new DatabaseSync(path);
  raw.prepare("UPDATE schema_version SET version = ?").run(migrations.length + 1);
  raw.close();
  assert.throws(() => openDb(path), /newer than this churn/);
});

test("a factory with no curator refuses a request and stores nothing", () => {
  const before = list().length;
  rmSync(join(repo, ".factory/workers/curator"), { recursive: true });
  const result = curateNew({ calls: [] });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /\.factory\/workers\/curator\/worker\.md/);
  assert.equal(list().length, before);
});
