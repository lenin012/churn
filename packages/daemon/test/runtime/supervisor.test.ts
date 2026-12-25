import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { startSupervisor } from "../../src/runtime/index.ts";
import { launch, newItem, report, startCheck, until, world, type World } from "./fakes.ts";

const RUN = "sf-1/implement/1";
const signals = (w: World) => w.calls.filter(([name]) => name === "signalRun" || name === "signalCheck");
const notes = (w: World) => w.calls.filter(([name]) => name === "noteWorker");
const run = (ended: string) => ["signalRun", "sf-1", { runId: RUN, launch: 1, ended }];
const prompt = (kind: string, turn: number) => [
  "noteWorker",
  "sf-1",
  RUN,
  { key: `${RUN}#1/${turn}/${kind}`, kind, screen: "the screen" },
];

async function supervise(t: TestContext, w: World) {
  const supervisor = await startSupervisor(w.context, w.engine, w.effects);
  t.after(() => supervisor.close());
  return supervisor;
}

async function running(t: TestContext, timing = {}) {
  const w = await world(t, { timing });
  const item = await newItem(w);
  const supervisor = await supervise(t, w);
  const address = await launch(w, item);
  return { w, item, address, supervisor };
}

// The supervisor table of the plan, one test per row.

test("done with a turn and a result: one reported, though turn follows status", async (t) => {
  const { w, address } = await running(t);
  await report(w, RUN);
  w.hc.status(address, "done", 0);
  await sleep(10);
  assert.deepEqual(signals(w), []);
  w.hc.set(address, { turn: 1 }, "turn");
  await sleep(80);
  assert.deepEqual(signals(w), [run("reported")]);
});

test("done with a turn and no result: no_report after the delay", async (t) => {
  const { w, address } = await running(t);
  w.hc.status(address, "done", 1);
  await sleep(10);
  assert.deepEqual(signals(w), []);
  await until(() => signals(w).length);
  assert.deepEqual(signals(w), [run("no_report")]);
});

test("idle after a turn without done: interrupted; idle after done: nothing", async (t) => {
  const { w, address, supervisor } = await running(t, { noReportMs: 60_000 });
  w.hc.status(address, "idle", 1);
  await until(() => notes(w).length);
  assert.deepEqual(notes(w), [prompt("interrupted", 1)]);
  w.calls.length = 0;
  w.hc.status(address, "done", 2);
  w.hc.status(address, "idle", 2);
  await sleep(20);
  await supervisor.compare();
  assert.deepEqual(notes(w), []);
});

for (const state of ["no status", "idle"] as const) {
  test(`${state} with no turn 30 seconds after launch: not_started`, async (t) => {
    const { w, address } = await running(t, { notStartedMs: 50 });
    if (state === "idle") w.hc.status(address, "idle", 0);
    await sleep(10);
    assert.deepEqual(notes(w), []);
    await until(() => notes(w).length);
    assert.deepEqual(notes(w), [prompt("not_started", 0)]);
    assert.deepEqual(w.hc.typed, []);
  });
}

test("blocked: noteWorker with hc's kind, or unknown", async (t) => {
  const { w, address } = await running(t);
  w.hc.status(address, "blocked", 1, "permission");
  await until(() => notes(w).length === 1);
  w.hc.status(address, "blocked", 2, "something new");
  await until(() => notes(w).length === 2);
  assert.deepEqual(notes(w), [prompt("permission", 1), prompt("unknown", 2)]);
});

test("working: noteWorker clears, once per start of work", async (t) => {
  const { w, address, supervisor } = await running(t);
  w.hc.status(address, "working");
  await until(() => notes(w).length);
  await supervisor.compare();
  assert.deepEqual(notes(w), [["noteWorker", "sf-1", RUN, undefined]]);
  assert.deepEqual(supervisor.working(), ["sf-1"]);
  const { events } = await w.context.journal.read("sf-1");
  assert.deepEqual(events.map((e) => e.type === "worker.status" && e.state), ["working"]);
});

test("error: noteWorker with kind error", async (t) => {
  const { w, address } = await running(t);
  w.hc.status(address, "error", 1);
  await until(() => notes(w).length);
  assert.deepEqual(notes(w), [prompt("error", 1)]);
});

test("worker finished with a result: reported", async (t) => {
  const { w, address } = await running(t);
  await report(w, RUN);
  w.hc.finish(address);
  await until(() => signals(w).length);
  assert.deepEqual(signals(w), [run("reported")]);
});

test("worker finished without a result: lost, unless stopWorker ended it", async (t) => {
  const { w, address } = await running(t);
  w.hc.finish(address, 1);
  await until(() => signals(w).length);
  assert.deepEqual(signals(w), [run("lost")]);

  const second = await running(t);
  await second.w.effects.stopWorker(second.item);
  await second.supervisor.compare();
  assert.deepEqual(signals(second.w), []);
});

test("check finished: the log is saved, then the exit code is signalled", async (t) => {
  const w = await world(t);
  const item = await newItem(w, { runs: [] });
  await supervise(t, w);
  const passing = await startCheck(w, item, 1);
  const failing = await startCheck(w, item, 2);
  w.engine.signalCheck = async (id, signal) => {
    assert.ok(existsSync(w.context.paths.checkLog(signal.id)), "log saved first");
    w.calls.push(["signalCheck", id, signal]);
  };
  w.hc.finish(passing, 0);
  w.hc.finish(failing, 2);
  await until(() => signals(w).length === 2);
  assert.deepEqual(signals(w), [
    ["signalCheck", "sf-1", { id: "sf-1/checks/1/test", status: "passed", exitCode: 0 }],
    ["signalCheck", "sf-1", { id: "sf-1/checks/2/test", status: "failed", exitCode: 2 }],
  ]);
});

test("check past its limit: killed, then timed_out", async (t) => {
  const w = await world(t);
  const item = await newItem(w, { runs: [] });
  const address = await startCheck(w, item);
  w.hc.set(address, { created_ms: Date.now() - 60_000 + 40 });
  await supervise(t, w);
  assert.deepEqual(signals(w), []);
  await until(() => signals(w).length);
  assert.deepEqual(w.hc.killed, [address]);
  assert.deepEqual(signals(w), [["signalCheck", "sf-1", { id: "sf-1/checks/1/test", status: "timed_out" }]]);
});

// The recovery table of ADR 0016: the state exists before the supervisor starts.

async function beforeStart(t: TestContext) {
  const w = await world(t);
  const item = await newItem(w);
  const address = await launch(w, item);
  return { w, item, address };
}

test("run in progress, terminal live and working: adopted", async (t) => {
  const { w, address } = await beforeStart(t);
  w.hc.status(address, "working");
  await supervise(t, w);
  assert.deepEqual(w.calls, [["resume"], ["noteWorker", "sf-1", RUN, undefined]]);
  assert.equal(w.hc.requests.length, 1);
});

test("run in progress, turn over, result present: signalled after resume", async (t) => {
  const { w, address } = await beforeStart(t);
  w.hc.status(address, "done", 1);
  await report(w, RUN);
  await supervise(t, w);
  assert.deepEqual(w.calls, [["resume"], run("reported")]);
});

test("run in progress, terminal finished, no result: lost", async (t) => {
  const { w, address } = await beforeStart(t);
  w.hc.finish(address, null);
  await supervise(t, w);
  assert.deepEqual(w.calls, [["resume"], run("lost")]);
});

test("run in progress, terminal gone altogether: lost, or reported when there is a result", async (t) => {
  const { w } = await beforeStart(t);
  w.hc.terminals.clear();
  await supervise(t, w);
  assert.deepEqual(w.calls, [["resume"], run("lost")]);

  const second = await beforeStart(t);
  second.w.hc.terminals.clear();
  await report(second.w, RUN);
  await supervise(t, second.w);
  assert.deepEqual(second.w.calls, [["resume"], run("reported")]);
});

test("check in progress, finished: the exit code is signalled", async (t) => {
  const w = await world(t);
  const item = await newItem(w, { runs: [] });
  w.hc.finish(await startCheck(w, item), 0);
  await supervise(t, w);
  assert.deepEqual(w.calls, [
    ["resume"],
    ["signalCheck", "sf-1", { id: "sf-1/checks/1/test", status: "passed", exitCode: 0 }],
  ]);
});

test("check in progress, missing: run again, checks and setup commands", async (t) => {
  const w = await world(t);
  const item = await newItem(w, { runs: [] });
  await startCheck(w, item);
  w.hc.terminals.clear();
  const supervisor = await supervise(t, w);
  assert.deepEqual(w.hc.requests.at(-1)!.command, { line: "npm test" });
  await supervisor.compare();
  assert.equal(w.hc.requests.length, 2);
});

test("nothing expected, a terminal of a closed item: reported and left alone", async (t) => {
  const { w, item } = await beforeStart(t);
  item.status = "cancelled";
  const supervisor = await supervise(t, w);
  await supervisor.compare();
  assert.deepEqual(w.hc.killed, []);
  assert.equal(w.logged.filter((line) => line.includes("sf-1, which is not open")).length, 1);
});

test("a failed first comparison resumes nothing", async (t) => {
  const w = await world(t);
  w.hc.list = async () => Promise.reject(new Error("hc is broken"));
  await assert.rejects(startSupervisor(w.context, w.engine, w.effects), /hc is broken/);
  assert.deepEqual(w.calls, []);
});

test("the comparison runs again after a reconnect and on a timer", async (t) => {
  const { w, address } = await running(t);
  // An event that was missed: the state changes without one.
  const terminal = w.hc.terminals.get(address)!;
  w.hc.terminals.set(address, { ...terminal, state: "finished" });
  w.hc.emit({ type: "snapshot", terminals: [] });
  await until(() => signals(w).length);
  assert.deepEqual(signals(w), [run("lost")]);

  const second = await running(t, { compareMs: 25 });
  const other = second.w.hc.terminals.get(second.address)!;
  second.w.hc.terminals.set(second.address, { ...other, state: "finished" });
  await until(() => signals(second.w).length);
});

test("a kill that rejects leaves the worker's end to be reported", async (t) => {
  const { w, item, supervisor } = await running(t);
  w.hc.killDisconnects = true;
  await assert.rejects(w.effects.stopWorker(item), /gone/);
  await supervisor.compare();
  assert.deepEqual(signals(w), [run("lost")]);
});

test("a check that hc lost is run again, not failed", async (t) => {
  const w = await world(t);
  const item = await newItem(w, { runs: [] });
  const supervisor = await supervise(t, w);
  for (const reason of ["holder_lost", "stopped_by_restart", "server_stop", "host_shutdown"]) {
    const address = await startCheck(w, item, w.hc.requests.length + 1);
    const before = w.hc.requests.length;
    w.hc.finish(address, null, reason);
    await supervisor.compare();
    await supervisor.compare();
    assert.equal(w.hc.requests.length, before + 1, reason);
    assert.deepEqual(signals(w), []);
    item.checks = [];
    for (const terminal of [...w.hc.terminals.keys()]) await w.hc.rm(terminal);
  }
});

test("an interruption after done and more work is reported", async (t) => {
  const { w, address } = await running(t);
  w.hc.status(address, "done", 1);
  w.hc.status(address, "working", 2);
  w.hc.status(address, "idle", 2);
  await until(() => notes(w).some(([, , , asked]) => asked));
  assert.deepEqual(notes(w).at(-1), prompt("interrupted", 2));
});

test("idle with a turn and a result is reported, and nobody is asked", async (t) => {
  const { w, address } = await running(t);
  await report(w, RUN);
  w.hc.status(address, "idle", 1);
  await until(() => signals(w).length);
  assert.deepEqual(signals(w), [run("reported")]);
  assert.deepEqual(notes(w), []);
});

test("a held call that rejects does not drop the calls behind it", async (t) => {
  const w = await world(t);
  const item = await newItem(w);
  const address = await launch(w, item);
  w.hc.finish(address, 1);
  await startCheck(w, item);
  item.status = "running";
  item.checks = [];
  w.items.set("sf-2", { ...item, id: "sf-2", status: "checking", runs: [] });
  await w.effects.ensureCheck({ item: w.items.get("sf-2")!, id: "sf-2/checks/1/test", line: "true", timeoutMinutes: 1 });
  w.items.get("sf-2")!.checks = [{ id: "sf-2/checks/1/test", check: "test", status: "running" } as never];
  w.hc.finish([...w.hc.terminals.keys()].at(-1)!, 0);
  w.engine.signalRun = async () => Promise.reject(new Error("the ledger is busy"));
  await supervise(t, w);
  assert.equal(signals(w).filter(([name]) => name === "signalCheck").length, 1);
  assert.ok(w.logged.includes("the ledger is busy"));
});

test("a working note that rejects is sent again", async (t) => {
  const { w, address, supervisor } = await running(t);
  const note = w.engine.noteWorker;
  w.engine.noteWorker = async () => Promise.reject(new Error("the ledger is busy"));
  w.hc.status(address, "working");
  await until(() => w.logged.includes("the ledger is busy"));
  w.engine.noteWorker = note;
  await supervisor.compare();
  assert.deepEqual(notes(w), [["noteWorker", "sf-1", RUN, undefined]]);
});
