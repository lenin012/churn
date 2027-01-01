import assert from "node:assert/strict";
import { HcError, type HcDriver, type HcEvent, type HcRunRequest, type HcTerminal } from "@churn/contracts";

export interface HcContractSetup {
  driver: HcDriver;
  request(name: string, command: HcRunRequest["command"], keep?: true): HcRunRequest;
  ready(address: string): Promise<void>;
  working(address: string): Promise<void>;
  blocked(address: string): Promise<void>;
  finished(address: string): Promise<void>;
  input(address: string, text: string): Promise<void>;
  keyResponse(address: string): Promise<void>;
  interrupted(address: string): Promise<void>;
}

const kind = (expected: string) => (error: unknown) => error instanceof HcError && error.kind === expected;
const start = async (s: HcContractSetup, name: string, keep?: true) => s.driver.run(s.request(name, { line: "fixture" }, keep));
const next = async (iterator: AsyncIterator<HcEvent>, predicate: (event: HcEvent) => boolean) => {
  for (;;) { const result = await iterator.next(); assert.equal(result.done, false); if (predicate(result.value)) return result.value; }
};

export const hcDriverCases: { name: string; run: (s: HcContractSetup) => Promise<void> }[] = [
  { name: "Run, get, and read a terminal", async run(s) {
    const d = s.driver, request = s.request("first", { line: "fixture" }, true), t = await d.run(request);
    await s.ready(t.address); const found = (await d.get(t.address))!;
    assert.equal(found.address, t.address); assert.equal(found.name, request.name); assert.equal(found.cwd, request.cwd); assert.deepEqual(found.labels, request.labels); assert.equal(found.keep, true);
    assert.match(await d.read(t.address, 0), /earlier/); const last = await d.read(t.address, 1); assert.match(last, /ready/); assert.doesNotMatch(last, /earlier/);
    const other = await d.run(s.request("second", { argv: ["/bin/sh", "-c", "fixture"] })); assert.equal(other.keep, false);
    await assert.rejects(d.run(request), kind("name_taken")); assert.equal(await d.get("missing-address"), undefined);
  } },
  { name: "List by labels, including finished terminals", async run(s) {
    const d = s.driver, a = await start(s, "first"), b = await start(s, "second"); await d.label(b.address, { group: "other" }); await s.finished(a.address);
    assert.ok(!(await d.list(a.labels)).some((t) => t.address === a.address)); assert.ok((await d.list(a.labels, { all: true })).some((t) => t.address === a.address));
    assert.deepEqual((await d.list({ ...a.labels, group: "other" }, { all: true })).map((t) => t.address), [b.address]);
  } },
  { name: "Merge labels", async run(s) {
    const d = s.driver, t = await start(s, "first"); await d.label(t.address, { one: "old", two: "kept" }); const before = (await d.get(t.address))!;
    await d.label(t.address, { one: "new" }); assert.deepEqual((await d.get(t.address))!.labels, { ...t.labels, one: "new", two: "kept" }); assert.equal(before.labels.one, "old");
  } },
  { name: "Send only while working", async run(s) {
    const d = s.driver, t = await start(s, "first"); await s.ready(t.address);
    await assert.rejects(d.sendWhileWorking(t.address, "stray"), kind("status_mismatch")); await s.working(t.address);
    const turn = (await d.get(t.address))!.turn; assert.deepEqual(await d.sendWhileWorking(t.address, "accepted"), { turn }); await s.input(t.address, "accepted");
    await s.blocked(t.address); await assert.rejects(d.sendWhileWorking(t.address, "blocked-text"), kind("blocked")); await s.finished(t.address);
    await assert.rejects(d.sendWhileWorking(t.address, "late-text"), kind("finished")); const text = await d.read(t.address, 0);
    assert.match(text, /accepted/); assert.doesNotMatch(text, /stray|blocked-text|late-text/);
  } },
  { name: "Send keys and interrupt", async run(s) {
    const d = s.driver, t = await start(s, "first"); await s.ready(t.address); await d.keys(t.address, ["g", "enter"]); await s.keyResponse(t.address);
    assert.match(await d.read(t.address, 0), /key-response/); assert.ok((await d.interrupt(t.address)).outcome); await s.interrupted(t.address); assert.match(await d.read(t.address, 0), /interrupted/);
  } },
  { name: "Kill twice and remove", async run(s) {
    const d = s.driver, t = await start(s, "first"); await d.kill(t.address); assert.equal((await d.get(t.address))?.state, "finished"); await d.kill(t.address); await d.rm(t.address);
    assert.equal(await d.get(t.address), undefined); assert.ok(!(await d.list(t.labels, { all: true })).some((x) => x.address === t.address));
  } },
  { name: "Follow events, abort, and close", async run(s) {
    const d = s.driver, t = await start(s, "first"), abort = new AbortController(), iterator = d.events(t.labels, abort.signal)[Symbol.asyncIterator]();
    const snapshot = await next(iterator, (e) => e.type === "snapshot"); assert.ok(snapshot.type === "snapshot"); assert.ok(snapshot.terminals.some((x) => x.address === t.address));
    await d.label(t.address, { one: "1" }); const first = await next(iterator, (e) => e.type === "changed" && e.change === "labels"); assert.ok(first.type === "changed"); assert.deepEqual(first.terminal, await d.get(t.address));
    await d.label(t.address, { two: "2" }); const second = await next(iterator, (e) => e.type === "changed" && e.change === "labels"); assert.ok(second.type === "changed"); assert.deepEqual(second.terminal, await d.get(t.address)); assert.equal(first.terminal.labels.two, undefined);
    await d.kill(t.address); await d.rm(t.address); await next(iterator, (e) => e.type === "removed" && e.address === t.address);
    const pending = iterator.next(); abort.abort(); assert.equal((await pending).done, true);
    const closeIterator = d.events(t.labels, new AbortController().signal)[Symbol.asyncIterator](); await closeIterator.next(); const closing = closeIterator.next(); await d.close(); assert.equal((await closing).done, true); await assert.rejects(d.get(t.address), kind("disconnected"));
  } },
];
