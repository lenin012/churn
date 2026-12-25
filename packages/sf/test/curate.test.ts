import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import type { CuratorResult } from "../src/curator.ts";
import {
  addAnswer, createRequest, failRequest, finishRequest, openDb, requestById, requestRows, setRunner,
} from "../src/db.ts";
import type { FeatureDraft, OrderDraft } from "../src/draft.ts";
import { cli, makeRepo, repo, root, SF_STATE_DIR, sf, until } from "./env.ts";
import { foremanFactory } from "./foreman-factory.ts";

makeRepo({
  ...foremanFactory(),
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
  assert.deepEqual(requestById(db, id), { requestId: id, repo, text: "make it faster", state: "running" });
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

// The commands, with a stand-in for pi that does what the request text says.
const standIn = join(root, "pi.mjs");
writeFileSync(standIn, `#!/usr/bin/env node
import { existsSync } from "node:fs";
const args = process.argv.slice(2);
const script = JSON.parse(args.at(-1).split("Request from the owner:\\n\\n")[1]);
const tools = {};
const extension = await import(args[args.indexOf("-e") + 1]);
extension.default({ registerTool: (tool) => (tools[tool.name] = tool) });
for (const [name, params] of script.calls) await tools[name].execute("c", params);
while (script.waitFor && !existsSync(script.waitFor)) await new Promise((done) => setTimeout(done, 50));
const message = { role: "assistant", content: [], stopReason: "toolUse", ...script.message };
console.log(JSON.stringify({ type: "message_end", message }));
`, { mode: 0o700 });
process.env.SF_PI = standIn;

const list = () => {
  const result = sf(["curate", "list", "--json"]);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout).requests as any[];
};

const curateNew = (script: object) => {
  const file = join(root, "request.txt");
  writeFileSync(file, JSON.stringify(script));
  return sf(["curate", "new", "--text-file", file]);
};

function submit(script: object): string {
  const result = curateNew(script);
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
  assumptions: [],
  decided: [],
};
const slice = (id: string): FeatureDraft["slices"][number] => ({
  id, title: id, kind: "feat", change: "Change it.", outcome: "It is changed.",
  proof: { check: "inspect", where: `${id}.ts`, shows: "the change" }, touches: [], adds: [`${id}.ts`], after: [],
});
const { title, need, evidence, decisions, assumptions, decided } = draft;
const sliced: FeatureDraft = {
  title, need, evidence, decisions, assumptions, decided, slices: [slice("s1"), slice("s2")],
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

test("sf curate new returns while the run goes on", async () => {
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
  const runs = join(SF_STATE_DIR!, "requests", id, "runs");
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

test("a factory with no curator refuses a request and stores nothing", () => {
  const before = list().length;
  rmSync(join(repo, ".factory/workers/curator"), { recursive: true });
  const result = curateNew({ calls: [] });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /\.factory\/workers\/curator\/worker\.md/);
  assert.equal(list().length, before);
});
