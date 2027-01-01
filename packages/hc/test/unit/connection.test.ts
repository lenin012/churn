import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { EventEmitter, once } from "node:events";
import { syncBuiltinESMExports } from "node:module";
import { PassThrough } from "node:stream";
import test, { type TestContext } from "node:test";
import { HcError } from "@churn/contracts";
import { createHcDriver } from "../../src/index.ts";

function fixture(t: TestContext, spawnFailure?: Error, nullPipes = false) {
  const original = childProcess.spawn;
  const children: ReturnType<typeof makeChild>[] = [];
  const spawned = new EventEmitter();
  function makeChild() {
    return Object.assign(new EventEmitter(), {
      stdin: new PassThrough(), stdout: new PassThrough(), kill() { return true; },
    });
  }
  Object.assign(childProcess, { spawn() {
    if (spawnFailure) throw spawnFailure;
    const child = makeChild();
    if (nullPipes) {
      Object.assign(child, { stdin: null, stdout: null });
      process.nextTick(() => child.emit("error", new Error("too many open files EMFILE")));
    }
    children.push(child);
    spawned.emit("child", child);
    return child;
  } });
  syncBuiltinESMExports();
  const driver = createHcDriver({ command: ["custom-hc", "connect"] });
  t.after(async () => {
    await driver.close();
    Object.assign(childProcess, { spawn: original });
    syncBuiltinESMExports();
  });
  return { driver, children, spawned };
}

test("deferred startup failure with null pipes reports the executable and cause", async (t) => {
  const { driver, children } = fixture(t, undefined, true);
  const diagnostic = (error: unknown) => error instanceof HcError && error.kind === "disconnected"
    && error.message.includes("custom-hc") && error.message.includes("too many open files EMFILE");
  const iterator = driver.events({}, new AbortController().signal)[Symbol.asyncIterator]();
  await assert.rejects(iterator.next(), diagnostic);
  assert.equal((await iterator.next()).done, true);
  assert.equal(children.length, 1);
  await assert.rejects(driver.list({}), diagnostic);
  assert.equal(children.length, 2);
});

for (const code of ["ENOENT", "EACCES"]) {
  for (const closeFirst of [true, false]) {
    test(`${code} startup failure, stdout ${closeFirst ? "closes first" : "stays open"}`, async (t) => {
      const { driver, children } = fixture(t);
      const iterator = driver.events({}, new AbortController().signal)[Symbol.asyncIterator]();
      const next = iterator.next();
      const eventChild = children[0]!;
      const cause = `operating system error ${code}`;
      if (closeFirst) {
        const ended = once(eventChild.stdout, "end");
        eventChild.stdout.end();
        await ended;
      }
      eventChild.emit("error", new Error(cause));
      const diagnostic = (error: unknown) => error instanceof HcError && error.kind === "disconnected"
        && error.message.includes("custom-hc") && error.message.includes(cause);
      await assert.rejects(next, diagnostic);
      assert.equal((await iterator.next()).done, true);
      assert.equal(children.length, 1);

      const call = driver.list({});
      await Promise.resolve();
      const rpcChild = children[1]!;
      if (closeFirst) {
        const ended = once(rpcChild.stdout, "end");
        rpcChild.stdout.end();
        await ended;
      }
      rpcChild.emit("error", new Error(cause));
      await assert.rejects(call, diagnostic);
    });
  }
}

test("synchronous spawn failure reports the executable and cause", async (t) => {
  const { driver, children } = fixture(t, new Error("argument list too long E2BIG"));
  const diagnostic = (error: unknown) => error instanceof HcError && error.kind === "disconnected"
    && error.message.includes("custom-hc") && error.message.includes("argument list too long E2BIG");
  const iterator = driver.events({}, new AbortController().signal)[Symbol.asyncIterator]();
  await assert.rejects(iterator.next(), diagnostic);
  assert.equal((await iterator.next()).done, true);
  await assert.rejects(driver.list({}), diagnostic);
  assert.equal(children.length, 0);
});

test("events reconnect and deliver a replacement snapshot", async (t) => {
  const { driver, children, spawned } = fixture(t);
  const abort = new AbortController();
  const iterator = driver.events({}, abort.signal)[Symbol.asyncIterator]();
  const first = iterator.next();
  children[0]!.emit("spawn");
  await Promise.resolve();
  children[0]!.stdout.write(JSON.stringify({ result: { seq: 1, terminals: [{ address: "first" }] } }) + "\n");
  assert.deepEqual((await first).value, { type: "snapshot", terminals: [{ address: "first" }] });
  const replacement = once(spawned, "child");
  const second = iterator.next();
  children[0]!.stdout.end();
  const [child] = await replacement;
  child.emit("spawn");
  await Promise.resolve();
  child.stdout.write(JSON.stringify({ result: { seq: 2, terminals: [{ address: "second" }] } }) + "\n");
  assert.deepEqual((await second).value, { type: "snapshot", terminals: [{ address: "second" }] });
  abort.abort();
  await iterator.return!();
});

test("returning events after a stdout error cleans up the reader", async (t) => {
  const { driver, children } = fixture(t);
  const iterator = driver.events({}, new AbortController().signal)[Symbol.asyncIterator]();
  const first = iterator.next();
  const child = children[0]!;
  child.emit("spawn");
  child.stdout.write(JSON.stringify({ result: { seq: 1, terminals: [] } }) + "\n");
  assert.deepEqual((await first).value, { type: "snapshot", terminals: [] });

  child.stdout.emit("error", new Error("stdout failed"));
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal((await iterator.return!()).done, true);
  assert.equal(child.stdout.listenerCount("data"), 0);
});

test("a response establishes startup when a child does not emit spawn", async (t) => {
  const { driver, children } = fixture(t);
  const abort = new AbortController();
  const iterator = driver.events({}, abort.signal)[Symbol.asyncIterator]();
  const first = iterator.next();
  children[0]!.stdout.write(JSON.stringify({ result: { seq: 1, terminals: [{ address: "first" }] } }) + "\n");
  assert.deepEqual((await first).value, { type: "snapshot", terminals: [{ address: "first" }] });
  const second = iterator.next();
  children[0]!.stdout.write(JSON.stringify({ method: "event", params: {
    seq: 2, type: "removed", terminal: "first", data: {},
  } }) + "\n");
  assert.deepEqual((await second).value, { type: "removed", address: "first" });
  abort.abort();
  await iterator.return!();

  const call = driver.list({});
  await Promise.resolve();
  const rpc = children[1]!;
  const request = JSON.parse(rpc.stdin.read().toString());
  rpc.stdout.write(JSON.stringify({ id: request.id, result: { terminals: [] } }) + "\n");
  assert.deepEqual(await call, []);
  rpc.stdout.end();
});

test("a dropped RPC is not replayed on a later connection", async (t) => {
  const { driver, children } = fixture(t);
  const first = driver.list({ first: "yes" });
  await Promise.resolve();
  const child = children[0]!;
  child.emit("spawn");
  const firstRequest = JSON.parse(child.stdin.read().toString());
  child.stdout.end();
  await assert.rejects(first, (error: unknown) => error instanceof HcError && error.kind === "disconnected");
  assert.equal(children.length, 1);
  const second = driver.list({ second: "yes" });
  const replacement = await new Promise<ReturnType<typeof fixture>["children"][number]>((resolve) => {
    const poll = () => children[1] ? resolve(children[1]) : setTimeout(poll, 10);
    poll();
  });
  replacement.emit("spawn");
  const request = JSON.parse(replacement.stdin.read().toString());
  assert.equal(firstRequest.method, "terminal.list");
  assert.deepEqual(request.params.labels, { second: "yes" });
  assert.equal(replacement.stdin.read(), null);
  replacement.stdout.write(JSON.stringify({ id: request.id, result: { terminals: [] } }) + "\n");
  assert.deepEqual(await second, []);
});

test("an RPC resumed after close uses a replacement while startup settles", async (t) => {
  const { driver, children } = fixture(t);
  const first = driver.list({ first: "yes" });
  await Promise.resolve();
  const child = children[0]!;
  child.stdin.read();
  const second = driver.list({ second: "yes" });
  child.stdout.emit("end");
  await Promise.resolve();
  assert.equal(children.length, 2);
  const replacement = children[1]!;
  const request = JSON.parse(replacement.stdin.read().toString());
  assert.deepEqual(request.params.labels, { second: "yes" });
  assert.equal(child.stdin.read(), null);

  child.emit("error", new Error("startup failed"));
  await assert.rejects(first, (error: unknown) => error instanceof HcError
    && error.kind === "disconnected" && error.message.includes("startup failed"));
  replacement.emit("spawn");
  replacement.stdout.write(JSON.stringify({ id: request.id, result: { terminals: [] } }) + "\n");
  assert.deepEqual(await second, []);
});
