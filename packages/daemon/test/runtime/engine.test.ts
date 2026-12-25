// The real engine over these effects and this supervisor, with fake drivers.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { openEngine } from "@sf/engine";
import { startSupervisor } from "../../src/runtime/index.ts";
import { open } from "./steer-crash.ts";
import { HASH, report, tempRoot, until, world, type World } from "./fakes.ts";

async function start(t: TestContext, w: World) {
  const engine = await openEngine({ file: w.context.paths.database, effects: w.effects, now: Date.now });
  Object.assign(w.engine, engine);
  const supervisor = await startSupervisor(w.context, engine, w.effects);
  t.after(async () => {
    await supervisor.close();
    await engine.close();
  });
  await engine.applyDefinition("sf", HASH);
  await engine.execute("c1", { type: "work.create", factory: "sf", title: "Thing", body: "" }, "owner");
  return engine;
}

test("an item goes from a worker through checks and a merge to done", async (t) => {
  const w = await world(t);
  w.hc.onRun = (terminal) =>
    setImmediate(async () => {
      if (terminal.labels["sf.kind"] === "check") return w.hc.finish(terminal.address, 0);
      w.hc.status(terminal.address, "working");
      await report(w, terminal.labels["sf.run"]!);
      w.hc.status(terminal.address, "done", 1);
    });
  const engine = await start(t, w);
  await until(async () => (await engine.item("sf-1"))?.status === "done");
  const item = (await engine.item("sf-1"))!;
  assert.equal(item.mergedAs, "squashed");
  assert.equal(w.wt.merges, 1);
  assert.equal(w.hc.requests.length, 2);
  assert.equal(w.hc.terminals.size, 0);
  assert.equal(w.wt.worktrees.size, 0);
});

test("a lost worker gets a second terminal, and a second loss blocks", async (t) => {
  const w = await world(t);
  w.hc.onRun = (terminal) => setImmediate(() => w.hc.finish(terminal.address, 1));
  const engine = await start(t, w);
  await until(async () => (await engine.item("sf-1"))?.status === "blocked");
  assert.deepEqual(w.hc.requests.map((r) => r.labels["sf.launch"]), ["1", "2"]);
});

test("a disallowed account gives a blocked item and no terminal", async (t) => {
  const root = tempRoot(t);
  const w = await world(t, { root, trees: `trees:\n  - path: ${root}\n    accounts: [personal]\n` });
  const engine = await start(t, w);
  await until(async () => (await engine.item("sf-1"))?.status === "blocked");
  const { attention } = (await engine.item("sf-1"))!;
  assert.match(attention!.kind === "blocked" ? attention!.reason : "", /account "work" may not run/);
  assert.deepEqual(w.hc.requests, []);
});

test("a steering message that a crash interrupted becomes unconfirmed and is not typed again", async (t) => {
  const root = tempRoot(t);
  const child = spawn(process.execPath, ["--import", "tsx", fileURLToPath(new URL("./steer-crash.ts", import.meta.url)), root], {
    stdio: "inherit",
  });
  const [, signal] = await once(child, "exit");
  assert.equal(signal, "SIGKILL");

  const { w, engine } = await open(t, root);
  engine.resume();
  const delivery = async () =>
    (await w.context.journal.read("sf-1")).events.flatMap((e) => (e.type === "message" ? [e.delivery] : []));
  await until(async () => (await delivery()).includes("unconfirmed"));
  assert.deepEqual(await delivery(), ["sending", "unconfirmed"]);
  assert.deepEqual(w.hc.typed, []);
  await engine.close();
});

test("a crash after landing records the merge: no check again and no new worker", async (t) => {
  const w = await world(t);
  let checks = 0;
  w.hc.onRun = (terminal) =>
    setImmediate(async () => {
      // The first round fails, so that there are two commits to squash.
      if (terminal.labels["sf.kind"] === "check") return w.hc.finish(terminal.address, checks++ === 0 ? 1 : 0);
      w.hc.status(terminal.address, "working");
      await report(w, terminal.labels["sf.run"]!);
      w.hc.status(terminal.address, "done", 1);
    });
  const record = w.effects.record;
  let crashed = false;
  w.effects.record = async (item, event) => {
    if (event.type === "merged" && !crashed) {
      crashed = true;
      throw new Error("died before the commit");
    }
    return record(item, event);
  };
  const engine = await start(t, w);
  await until(async () => (await engine.item("sf-1"))?.status === "blocked");
  const started = w.hc.requests.length;
  await engine.execute("c2", { type: "item.control", item: "sf-1", control: { type: "resume" } }, "owner");
  await until(async () => (await engine.item("sf-1"))?.status === "done");
  assert.equal(w.hc.requests.length, started);
  assert.equal(w.wt.merges, 1);
  assert.equal(w.wt.landedMessages.at(-1), "Thing (sf-1)\n\nWork-Item: sf-1");
});

test("an item with one commit lands with the trailer", async (t) => {
  const w = await world(t);
  w.hc.onRun = (terminal) =>
    setImmediate(async () => {
      if (terminal.labels["sf.kind"] === "check") return w.hc.finish(terminal.address, 0);
      await report(w, terminal.labels["sf.run"]!);
      w.hc.status(terminal.address, "done", 1);
    });
  const engine = await start(t, w);
  await until(async () => (await engine.item("sf-1"))?.status === "done");
  assert.deepEqual(w.wt.landedMessages, ["sf-1: Thing (implement 1)\n\nWork-Item: sf-1"]);
});
