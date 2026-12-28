// A curator request and the owner's answers to it, and the keys of `curate new` and `answer`.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import type { OrderDraft } from "../../src/draft.ts";
import {
  answer, answered, asking, asks, curateNew, draft, ended, kinds, list, listed, noSecondRun, prompts, proposing, question,
  runEnded, runners, said, sliced, submit,
} from "../curate-env.ts";
import { cli, PROJECT_STATE_DIR, repo, root, churn, until } from "../env.ts";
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
