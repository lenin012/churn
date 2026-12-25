// Run as a script: the process is killed while it types a steering message.
import type { TestContext } from "node:test";
import { openEngine } from "@sf/engine";
import { startSupervisor } from "../../src/runtime/index.ts";
import { HASH, until, world } from "./fakes.ts";

export async function open(t: TestContext, root: string) {
  const w = await world(t, { root });
  const engine = await openEngine({ file: w.context.paths.database, effects: w.effects, now: Date.now });
  Object.assign(w.engine, engine);
  return { w, engine };
}

if (process.argv[1] === import.meta.filename) {
  // The parent test owns the directory, so nothing is removed here.
  const { w, engine } = await open({ after() {} } as unknown as TestContext, process.argv[2]!);
  w.hc.onRun = (terminal) => setImmediate(() => w.hc.status(terminal.address, "working"));
  w.hc.onSend = () => process.kill(process.pid, "SIGKILL");
  await startSupervisor(w.context, engine, w.effects);
  await engine.applyDefinition("sf", HASH);
  await engine.execute("c1", { type: "work.create", factory: "sf", title: "Thing", body: "" }, "owner");
  await until(async () => (await engine.item("sf-1"))?.runs[0]?.terminal);
  await engine.execute("c2", { type: "item.control", item: "sf-1", control: { type: "steer", text: "left" } }, "owner");
}
