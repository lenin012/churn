import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import type { Command, CommandResult, StateResponse } from "@sf/contracts";

let mock: ChildProcess;
let base: string;

before(async () => {
  const script = fileURLToPath(new URL("../../src/server/mock.ts", import.meta.url));
  mock = spawn(process.execPath, ["--import", "tsx", script, "0"], { stdio: ["ignore", "pipe", "inherit"] });
  const [output] = await once(mock.stdout!, "data");
  base = String(output).match(/http:\/\/127\.0\.0\.1:\d+/)![0];
});

after(() => void mock.kill());

const headers = { authorization: "Bearer mock-token" };
const state = async () => (await (await fetch(`${base}/api/state`, { headers })).json()) as StateResponse;
let sent = 0;
const post = async (command: Command) => {
  const body = JSON.stringify({ id: `m${sent++}`, command });
  return (await (await fetch(`${base}/api/commands`, { method: "POST", headers, body })).json()) as CommandResult;
};

test("factory ids match the FactoryId pattern", async () => {
  const { factories, items } = await state();
  const ids = factories.map(({ id }) => id);
  for (const id of ids) assert.match(id, /^[a-z][a-z0-9]{0,7}$/);
  assert.ok(items.every((item) => ids.includes(item.factory)));
});

test("the prompt is answered only with its key", async () => {
  const item = (await state()).items.find(({ attention }) => attention?.kind === "prompt")!;
  assert.ok(item.attention?.kind === "prompt" && item.attention.key);
  const answer = { type: "prompt.answer" as const, item: item.id, run: item.attention.run };
  const late = await post({ ...answer, key: "older", keys: ["enter"] });
  assert.equal(late.ok === false && late.error, "stale");
  assert.equal((await post({ ...answer, key: item.attention.key, keys: ["enter"] })).ok, true);
});

test("/work creates an item", async () => {
  const result = await post({ type: "room.say", factory: "softfac", text: "/work Add a dark theme" });
  assert.ok(result.ok && result.item);
  const created = (await state()).items.find(({ id }) => id === result.item)!;
  assert.deepEqual([created.factory, created.title], ["softfac", "Add a dark theme"]);
});
