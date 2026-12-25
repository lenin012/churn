import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import type { CuratorResult } from "../src/curator.ts";
import { createRequest, failRequest, finishRequest, openDb, requestById, requestRows } from "../src/db.ts";
import { makeRepo, repo, root } from "./env.ts";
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

test("the newest request comes first", () => {
  const older = create("older");
  const newer = create("newer");
  assert.deepEqual(requestRows(db).slice(0, 2).map((request) => request.requestId), [newer, older]);
});

test("an unknown request is refused", () => {
  assert.throws(() => requestById(db, "nope"), { message: "no request nope" });
});
