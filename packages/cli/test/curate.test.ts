import assert from "node:assert/strict";
import { execFile, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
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
import type { FeatureDraft, OrderDraft } from "../src/draft.ts";
import { cli, HOME, makeRepo, PROJECT_STATE_DIR, repo, root, CHURN_STATE_DIR, churn, until } from "./env.ts";
import { fakeModel } from "./fake.ts";
import { foremanFactory } from "./foreman-factory.ts";

const factory = foremanFactory();
makeRepo({
  ...factory,
  // A new name of this shape is refused until the repository or an answer holds it.
  ".factory/factory.yaml": factory[".factory/factory.yaml"]!.replace(
    "  id: t\n", "  id: t\n  curator: { publicNames: ['ERR_[A-Z]+'] }\n",
  ),
  "src/a.ts": "export const answer = 42;\n",
  ".factory/workers/curator/worker.md": `---
description: The curator of the test factory.
harness:
  type: pi
  model: fake/fake
---
You are the curator of the test factory.
`,
});
// The foreman of a handed in order. With no script it takes no action, so the order ends blocked and no worker starts.
await fakeModel(CHURN_STATE_DIR!, HOME!);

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

// The commands, with a stand-in for pi that does what the request text says, or the script file of its session.
const standIn = join(root, "pi.mjs");
writeFileSync(standIn, `#!/usr/bin/env node
import { appendFileSync, existsSync, readFileSync } from "node:fs";
const args = process.argv.slice(2);
const session = import.meta.dirname + "/" + args[args.indexOf("--session-id") + 1];
appendFileSync(session + ".prompts", JSON.stringify(args.at(-1)) + "\\n");
// A first prompt is a heading, a blank line and the request, whose lines an external one has quoted.
const script = JSON.parse(existsSync(session + ".json")
  ? readFileSync(session + ".json", "utf8")
  : args.at(-1).split("\\n\\n")[1].replace(/^> /gm, ""));
const tools = {};
const extension = await import(args[args.indexOf("-e") + 1]);
extension.default({ registerTool: (tool) => (tools[tool.name] = tool) });
let refused;
for (const [name, params] of script.calls) {
  await tools[name].execute("c", params).catch((error) => (refused = { stopReason: "error", errorMessage: error.message }));
}
while (script.waitFor && !existsSync(script.waitFor)) await new Promise((done) => setTimeout(done, 50));
const message = { role: "assistant", content: [], stopReason: "toolUse", ...script.message, ...refused };
console.log(JSON.stringify({ type: "message_end", message }));
`, { mode: 0o700 });
process.env.CHURN_PI = standIn;

const list = () => {
  const result = churn(["curate", "list", "--json"]);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout).requests as any[];
};

const curateNew = (script: object, ...args: string[]) => {
  const file = join(root, "request.txt");
  writeFileSync(file, JSON.stringify(script));
  return churn(["curate", "new", "--text-file", file, ...args]);
};

function submit(script: object, ...args: string[]): string {
  const result = curateNew(script, ...args);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout).request;
}

const listed = (id: string) => list().find((request) => request.request === id);
const ended = (id: string) =>
  until(() => {
    const request = listed(id);
    return request.state !== "running" && request;
  }, `request ${id} to end`);

const question = { field: "outcome.o1", question: "Which?", options: ["43", "44"], default: "43", blocks: true };
const draft: OrderDraft = {
  title: "Change the answer",
  kind: "fix",
  need: "The answer is wrong.",
  evidence: [{ claim: "The answer is 42.", file: "src/a.ts", quote: "export const answer = 42;" }],
  outcome: [{ id: "o1", text: "The answer is 43." }],
  acceptance: [{ outcome: "o1", check: "inspect", where: "src/a.ts", shows: "43" }],
  scope: { change: ["src/a.ts"], add: ["new.ts"], leave: [] },
  decisions: { follows: [], needs_adr: null },
  // With a guess, so that it waits for the owner.
  assumptions: [{ field: "scope.add", kind: "internal", text: "A new file holds it." }],
  decided: [],
};
const clean: OrderDraft = { ...draft, assumptions: [] };
const slice = (id: string): FeatureDraft["slices"][number] => ({
  id, title: id, kind: "feat", change: "Change it.", outcome: "It is changed.",
  proof: { check: "inspect", where: `${id}.ts`, shows: "the change" }, touches: [], adds: [`${id}.ts`], after: [],
});
const { title, need, evidence, decisions, decided } = draft;
const sliced: FeatureDraft = {
  title, need, evidence, decisions, assumptions: [], decided, slices: [slice("s1"), slice("s2")],
};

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

const asks = (waitFor: string) => ({ calls: [["ask_owner", { questions: [question] }]], waitFor });
const runners = (id: string) => spawnSync("pgrep", ["-f", `curate-run ${id}`], { encoding: "utf8" }).stdout.split("\n").filter(Boolean);

test("a killed run is shown as failed", async () => {
  const waitFor = join(root, "go-killed");
  const id = submit(asks(waitFor));
  const [pid] = await until(() => runners(id).length === 1 && runners(id), "the curator's run");
  process.kill(Number(pid), "SIGKILL");
  await until(() => runners(id).length === 0, "the curator's run to be gone");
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
  await until(() => runners(id).length === 0, "the first run to end");
  const { state, entries } = listed(id);
  assert.deepEqual({ state, entries: entries.length }, { state: "asked", entries: 1 });
  assert.equal(logs().length, 1);
});

/** `churn curate answer`, after telling the stand-in what to do with it. */
function answer(id: string, text: string, script: object, ...args: string[]) {
  writeFileSync(join(root, `${id}.json`), JSON.stringify(script));
  const file = join(root, "answer.txt");
  writeFileSync(file, text);
  return churn(["curate", "answer", id, "--text-file", file, ...args]);
}

async function answered(id: string, text: string, script: object) {
  const result = answer(id, text, script);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { request: id });
  return ended(id);
}

const prompts = (id: string): string[] =>
  readFileSync(join(root, `${id}.prompts`), "utf8").trim().split("\n").map((line) => JSON.parse(line));
const said = (text: string) => `The owner answered:\n\n${text}`;
const kinds = (request: any) => request.entries.map((entry: any) => entry.kind);

const asking = { calls: [["ask_owner", { questions: [question] }]] };
const proposing = (order: OrderDraft) => ({ calls: [["propose_order", order]] });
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
  const [pid] = await until(() => runners(id).length === 1 && runners(id), "the curator's run");
  process.kill(Number(pid), "SIGKILL");
  await until(() => runners(id).length === 0, "the curator's run to be gone");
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

/** Rows of the database that the commands use. */
function rows(sql: string, ...values: string[]): any[] {
  const state = openDb(join(PROJECT_STATE_DIR, "churn.sqlite"));
  try {
    return state.prepare(sql).all(...values).map((row) => ({ ...row }));
  } finally {
    state.close();
  }
}
const orderCount = () => rows("SELECT 1 FROM orders").length;
const facts = (orderId: string) => {
  const { kind, need, files } = rows("SELECT kind, need, files FROM orders WHERE order_id = ?", orderId)[0];
  return { kind, need, files: JSON.parse(files) };
};

function handIn(id: string): { order: string; slug: string }[] {
  const result = churn(["curate", "hand-in", id]);
  assert.equal(result.status, 0, result.stderr);
  const { request, orders } = JSON.parse(result.stdout);
  assert.equal(request, id);
  return orders;
}

/** Until the foreman is done with a woken order, so that its wake does not write into a deleted directory. */
const blocked = (slug: string) =>
  until(
    () =>
      rows("SELECT state FROM orders WHERE slug = ?", slug)[0].state === "blocked" &&
      spawnSync("pgrep", ["-f", `main.ts wake-run t/${slug}$`]).status !== 0,
    `${slug} to be blocked`,
  );
const woken = (slug: string) => existsSync(join(PROJECT_STATE_DIR, "orders", slug, "wake.log"));

test("a feature with no guesses waits, and is then handed in once", async () => {
  const part = (id: string, title: string, after: string[]) =>
    ({ ...slice(id), title, change: `Change of ${id}.`, touches: id === "s1" ? ["src/a.ts"] : [], after });
  const feature: FeatureDraft = {
    ...sliced,
    decided: [{ field: "outcome", text: "Keep it small." }],
    slices: [part("s1", "First part", []), part("s2", "Second part", ["s1", "s1"]), part("s3", "Third part", [])],
  };
  const id = submit(asking);
  await ended(id);
  const before = orderCount();
  const request = await answered(id, "1. outcome.o1: 43", { calls: [["propose_feature", feature]] });
  assert.equal(request.state, "drafted");
  assert.equal(orderCount(), before);
  const runs = prompts(id).length;

  const orders = handIn(id);

  assert.equal(listed(id).state, "handed_in");
  assert.equal(orders.length, 3);
  assert.equal(orderCount(), before + 3);
  orders.forEach(({ order, slug }, index) => {
    const { goal } = rows("SELECT goal FROM orders WHERE order_id = ?", order)[0];
    for (const text of [`Change of s${index + 1}.`, need, "Keep it small.", "1. Which?", "1. outcome.o1: 43"]) {
      assert.ok(goal.includes(text), `the goal of ${slug} lacks ${text}`);
    }
    for (const other of [1, 2, 3].filter((n) => n !== index + 1)) assert.ok(!goal.includes(`Change of s${other}.`));
    const [input] = rows("SELECT payload FROM events WHERE order_id = ? AND kind = 'input' ORDER BY rowid LIMIT 1", order);
    assert.equal(JSON.parse(input.payload).direct, false);
    assert.deepEqual(facts(order), { kind: "feat", need, files: [...(index ? [] : ["src/a.ts"]), `s${index + 1}.ts`] });
  });
  const [first, second, third] = orders;
  assert.deepEqual(
    rows("SELECT order_id, depends_on FROM order_dependencies WHERE order_id IN (?, ?, ?)", ...orders.map((o) => o.order)),
    [{ order_id: second!.order, depends_on: first!.order }],
  );
  assert.deepEqual([first!, second!, third!].map((order) => woken(order.slug)), [true, false, true]);
  assert.equal(prompts(id).length, runs);
  for (const order of [first!, third!]) await blocked(order.slug);
});

/** A run shows `drafted` for a moment before it hands in, so this waits for more than the end of the run. */
const handedIn = (id: string) => until(() => listed(id).state === "handed_in", `request ${id} to be handed in`);
const newestOrder = () => rows("SELECT order_id, slug, goal FROM orders ORDER BY rowid DESC LIMIT 1")[0];

test("a draft with no guesses is handed in by the run, once", async () => {
  const before = orderCount();
  const id = submit(proposing(clean));
  await handedIn(id);

  assert.equal(orderCount(), before + 1);
  const { order_id, slug, goal } = newestOrder();
  for (const text of [clean.title, clean.need, clean.evidence[0]!.quote]) assert.ok(goal.includes(text), text);
  const [input] = rows("SELECT payload FROM events WHERE order_id = ? AND kind = 'input' ORDER BY rowid LIMIT 1", order_id);
  assert.equal(JSON.parse(input.payload).direct, false);
  assert.deepEqual(rows("SELECT 1 FROM order_dependencies WHERE order_id = ?", order_id), []);
  await blocked(slug);
  assert.ok(woken(slug));

  assert.deepEqual(handIn(id), []);
  assert.equal(orderCount(), before + 1);
  const late = answer(id, "44", asking);
  assert.equal(late.status, 1);
  assert.equal(late.stderr.trim(), `request ${id} is handed_in`);
});

test("an answer that leaves no guess gets the draft handed in by its run", async () => {
  const id = submit(proposing(draft));
  await ended(id);
  const before = orderCount();
  const result = answer(id, "Yes, a new file holds it.", proposing(clean));
  assert.equal(result.status, 0, result.stderr);
  await handedIn(id);

  assert.equal(orderCount(), before + 1);
  const { slug, goal } = newestOrder();
  assert.ok(goal.includes("Yes, a new file holds it."), goal);
  await blocked(slug);
});

test("a single draft with an assumption waits, and a hand-in makes one order of it", async () => {
  const id = submit(proposing(draft));
  const before = orderCount();
  assert.equal((await ended(id)).state, "drafted");
  assert.equal(orderCount(), before);

  const orders = handIn(id);

  assert.equal(orders.length, 1);
  assert.equal(orderCount(), before + 1);
  const { goal } = rows("SELECT goal FROM orders WHERE order_id = ?", orders[0]!.order)[0];
  for (const text of [draft.evidence[0]!.quote, "A new file holds it."]) assert.ok(goal.includes(text), text);
  assert.deepEqual(facts(orders[0]!.order), { kind: "fix", need: draft.need, files: ["src/a.ts", "new.ts"] });
  await blocked(orders[0]!.slug);
});

test("a second hand-in creates nothing", async () => {
  const id = submit(proposing(draft));
  await ended(id);
  const [made] = handIn(id);
  const count = orderCount();
  assert.deepEqual(handIn(id), []);
  assert.equal(orderCount(), count);
  await blocked(made!.slug);
});

test("a request with no draft, or an unknown one, is not handed in", async () => {
  const id = submit(asking);
  await ended(id);
  const count = orderCount();
  for (const [request, message] of [[id, `request ${id} is asked`], ["nope", "no request nope"]] as const) {
    const result = churn(["curate", "hand-in", request]);
    assert.equal(result.status, 1);
    assert.equal(result.stderr.trim(), message);
  }
  assert.equal(orderCount(), count);
  assert.equal(listed(id).state, "asked");
});

/** A handed in order that its wake has left blocked. */
async function blockedOrder(): Promise<{ order: string; slug: string }> {
  const id = submit(proposing(draft));
  await ended(id);
  const [made] = handIn(id);
  await blocked(made!.slug);
  return made!;
}

function say(orderId: string, text: string, ...args: string[]) {
  const file = join(root, "say.txt");
  writeFileSync(file, text);
  return churn(["say", orderId, "--text-file", file, ...args]);
}

const inputs = (orderId: string, text: string) =>
  rows("SELECT payload FROM events WHERE order_id = ? AND kind = 'input'", orderId)
    .filter((event) => JSON.parse(event.payload).text === text).length;
const reopened = (orderId: string) =>
  rows("SELECT 1 FROM outbox WHERE name = 'order.reopened' AND json_extract(data, '$.id') = ?", orderId).length;

/** How often the order has been woken, once no wake of it is left. */
async function wakes({ order, slug }: { order: string; slug: string }) {
  await until(() => spawnSync("pgrep", ["-f", `main.ts wake-run ${order}$`]).status !== 0, `the wakes of ${slug} to end`);
  const log = readFileSync(join(PROJECT_STATE_DIR, "orders", slug, "wake.log"), "utf8");
  return log.split("\n").filter((line) => line.endsWith(` wake ${order}`)).length;
}

const setOrderState = (orderId: string, state: string) => rows("UPDATE orders SET state = ? WHERE order_id = ?", state, orderId);

test("a repeated say with the same key prints the first line and does nothing", async () => {
  const made = await blockedOrder();
  const first = say(made.order, "once", "--key", "repeat");
  assert.equal(first.status, 0, first.stderr);
  await blocked(made.slug);
  const woke = await wakes(made);

  for (const [orderId, text] of [[made.order, "once"], ["t/nope", "other"]] as const) {
    const again = say(orderId, text, "--key", "repeat");
    assert.equal(again.status, 0, again.stderr);
    assert.equal(again.stdout, first.stdout);
  }

  assert.equal(inputs(made.order, "once"), 1);
  assert.equal(inputs(made.order, "other"), 0);
  assert.equal(rows("SELECT state FROM orders WHERE order_id = ?", made.order)[0].state, "blocked");
  assert.equal(reopened(made.order), 1);
  assert.equal(await wakes(made), woke);
  await blocked(made.slug);
});

test("a repeated say still prints the first line after the order has ended", async () => {
  const made = await blockedOrder();
  const first = say(made.order, "before the end", "--key", "ended");
  assert.equal(first.status, 0, first.stderr);
  await blocked(made.slug);
  const woke = await wakes(made);

  for (const state of ["merged", "cancelled"]) {
    setOrderState(made.order, state);
    const again = say(made.order, "before the end", "--key", "ended");
    assert.equal(again.status, 0, again.stderr);
    assert.equal(again.stdout, first.stdout);
    const unkeyed = say(made.order, "before the end");
    assert.equal(unkeyed.status, 1);
    assert.equal(unkeyed.stderr.trim(), `work order ${made.order} is ${state}`);
  }

  assert.equal(inputs(made.order, "before the end"), 1);
  assert.equal(await wakes(made), woke);
  setOrderState(made.order, "blocked");
  await blocked(made.slug);
});

test("a refused say stores no key", async () => {
  const made = await blockedOrder();
  setOrderState(made.order, "cancelled");
  const refused = say(made.order, "later", "--key", "refused");
  assert.equal(refused.status, 1);
  assert.deepEqual(rows("SELECT 1 FROM command_keys WHERE key = 'refused'"), []);

  setOrderState(made.order, "blocked");
  const result = say(made.order, "later", "--key", "refused");
  assert.equal(result.status, 0, result.stderr);
  assert.equal(inputs(made.order, "later"), 1);
  await blocked(made.slug);
});

test("two says with no key add two events, and an empty key is refused", async () => {
  const made = await blockedOrder();
  for (let n = 0; n < 2; n++) {
    const result = say(made.order, "twice");
    assert.equal(result.status, 0, result.stderr);
    await blocked(made.slug);
  }
  assert.equal(inputs(made.order, "twice"), 2);

  const empty = say(made.order, "empty", "--key", "");
  assert.equal(empty.status, 1);
  assert.match(empty.stderr, /^usage:/);
  assert.equal(inputs(made.order, "empty"), 0);
  await blocked(made.slug);
});

/** Once no run of the request is left, asserts that no needless one was started: it would log that it found no work. */
async function noSecondRun(id: string) {
  await until(() => runners(id).length === 0, "the curator's runs to end");
  const log = readFileSync(join(PROJECT_STATE_DIR, "requests", id, "curate.log"), "utf8");
  assert.ok(!log.includes(`request ${id} is asked`), log);
}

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
  await until(() => runners(id).length === 0, "the first run to end");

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
  await until(() => runners(id).length === 0, "the curator's run to end");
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
/** Once the request's run has ended and its runner has exited, so that nothing more can hand it in. */
const settled = async (id: string) => {
  const request = await ended(id);
  await until(() => runners(id).length === 0, "the curator's run to end");
  return request;
};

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
    await until(() => runners(id).length === 0, "the curator's run to end");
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
