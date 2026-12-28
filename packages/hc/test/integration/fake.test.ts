import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { HcError, type HcEvent } from "@churn/contracts";
import { createHcDriver } from "../../src/index.ts";

function fake(t: TestContext, script: unknown[][] = [], env?: NodeJS.ProcessEnv) {
  const dir = mkdtempSync(join(tmpdir(), "churn-hc-"));
  writeFileSync(join(dir, "script.json"), JSON.stringify(script));
  const hc = createHcDriver({ command: [process.execPath, join(import.meta.dirname, "../fake-hc.mjs"), dir], env });
  t.after(async () => {
    await hc.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const log = (file: string) => () =>
    readFileSync(join(dir, file), "utf8").trim().split("\n").map((line) => JSON.parse(line));
  return { hc, calls: log("calls.jsonl"), starts: log("starts.jsonl") };
}

const kind = (expected: string) => (error: unknown) => error instanceof HcError && error.kind === expected;

test("ordinary argv and line launches ask for no parent and no notes, and omit keep", async (t) => {
  const { hc, calls } = fake(t);
  const request = { name: "a", cwd: "/w", labels: { k: "v" }, env: { A: "1" } };
  await hc.run({ ...request, command: { argv: ["true"] } });
  await hc.run({ ...request, command: { line: "true" } });
  const flags = { no_parent: true, no_notify: true };
  assert.deepEqual(calls().map((call) => call.params), [
    { ...request, argv: ["true"], ...flags },
    { ...request, line: "true", ...flags },
  ]);
});

test("run asks hc to keep the terminal when the request does", async (t) => {
  const { hc, calls } = fake(t);
  const request = { name: "a", cwd: "/w", labels: {}, env: {}, keep: true } as const;
  await hc.run({ ...request, command: { argv: ["true"] } });
  assert.deepEqual(calls().map(({ method, params }) => ({ method, params })), [
    { method: "terminal.run", params: { ...request, argv: ["true"], no_parent: true, no_notify: true } },
  ]);
});

test("errors carry hc's kind, and a missing terminal is undefined", async (t) => {
  const { hc } = fake(t);
  assert.equal(await hc.get("gone"), undefined);
  await assert.rejects(hc.sendWhileWorking("asking", "hi"), kind("blocked"));
  await assert.rejects(hc.kill("gone"), kind("not_found"));
});

test("a lost call connection fails the call in flight and serves the next one", async (t) => {
  const { hc, calls } = fake(t);
  await assert.rejects(hc.kill("die"), kind("disconnected"));
  assert.deepEqual(await hc.sendWhileWorking("t1", "hi"), { turn: 2 });
  assert.deepEqual(calls()[1].params, { terminal: "t1", text: "hi", if: "working" });
});

test("kill resolves only once the terminal is finished", async (t) => {
  const { hc, calls } = fake(t);
  await hc.kill("slow");
  assert.deepEqual(calls().map((call) => call.method), ["terminal.kill", "terminal.get"]);
});

test("a missing hc program rejects calls", async () => {
  const hc = createHcDriver({ command: ["/nonexistent/hc"] });
  await assert.rejects(hc.list({}), kind("disconnected"));
  await hc.close();
});

const terminal = { address: "t1", state: "live", status: null, turn: 0, labels: {}, exit_code: null, keep: false };
const snapshot = (seq: number, ...terminals: object[]) => ({ result: { seq, terminals } });
const event = (seq: number, type: string, data: object = {}, address = "t1") => ({
  method: "event",
  params: { seq, type, terminal: address, data },
});

test("events are merged, and every gap ends in a new snapshot", async (t) => {
  const working = { state: "working" };
  const { hc } = fake(t, [
    [
      snapshot(10, terminal),
      event(9, "removed"),
      { method: "heartbeat", params: { seq: 10 } },
      event(11, "status", { status: working, status_ms: 1 }),
      event(12, "turn", { state: "done", turn: 1 }),
      event(13, "keep", { keep: true }),
      event(14, "title", { title: "x" }),
      event(15, "finished", { exit_code: 3, signal: null, reason: "exited", finished_ms: 2 }),
      event(16, "removed"),
      { method: "missed", params: { seq: 20, terminals: [] } },
      event(21, "created", { ...terminal, address: "t2" }, "t2"),
      event(22, "lost", {}, "t2"),
    ],
    [snapshot(30, { ...terminal, turn: 5 }), "exit"],
    [snapshot(40), event(41, "status", { status: working }, "t9")],
    [snapshot(50)],
  ]);

  const seen: HcEvent[] = [];
  for await (const update of hc.events({}, new AbortController().signal)) {
    seen.push(update);
    if (seen.length === 11) break;
  }

  const running = { ...terminal, status: working };
  const turned = { ...running, turn: 1 };
  const kept = { ...turned, keep: true };
  const finished = {
    ...kept,
    state: "finished",
    status: null,
    exit_code: 3,
    signal: null,
    reason: "exited",
    finished_ms: 2,
  };
  assert.deepEqual(seen, [
    { type: "snapshot", terminals: [terminal] },
    { type: "changed", change: "status", terminal: running },
    { type: "changed", change: "turn", terminal: turned },
    { type: "changed", change: "keep", terminal: kept },
    { type: "changed", change: "finished", terminal: finished },
    { type: "removed", address: "t1" },
    { type: "snapshot", terminals: [] },
    { type: "changed", change: "created", terminal: { ...terminal, address: "t2" } },
    { type: "snapshot", terminals: [{ ...terminal, turn: 5 }] },
    { type: "snapshot", terminals: [] },
    { type: "snapshot", terminals: [] },
  ]);
});

test("a given env is the whole environment of calls and events", async (t) => {
  const env = { HC_SESSION: "chosen" };
  const { hc, starts } = fake(t, [[snapshot(1)]], env);
  await hc.list({});
  for await (const _ of hc.events({}, new AbortController().signal)) break;
  assert.deepEqual(starts(), [env, env]);
});

for (const end of ["abort", "close"] as const) {
  test(`${end} ends the events, and no call is served after close`, async (t) => {
    const { hc } = fake(t, [[snapshot(1)]]);
    const abort = new AbortController();
    let count = 0;
    for await (const _ of hc.events({}, abort.signal)) {
      count++;
      if (end === "abort") abort.abort();
      else await hc.close();
    }
    assert.equal(count, 1);
    await hc.close();
    await assert.rejects(hc.list({}), kind("disconnected"));
  });
}
