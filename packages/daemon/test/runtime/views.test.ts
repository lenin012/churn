import assert from "node:assert/strict";
import { appendFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import type { Live } from "@sf/contracts";
import { createViews } from "../../src/runtime/index.ts";
import { HASH, launch, newItem, until, world } from "./fakes.ts";

async function setup(t: Parameters<typeof world>[0]) {
  const w = await world(t);
  const item = await newItem(w);
  const working: string[] = [];
  const views = createViews(w.context, w.engine, () => working);
  t.after(() => views.close());
  const messages: Live[] = [];
  return { w, item, working, views, messages };
}

const view = (repo: string) => ({ id: "sf", name: "Software factories", path: repo, applied: HASH, foreman: false });

test("factories joins user config, the applied definition, and the engine", async (t) => {
  const { w, views } = await setup(t);
  assert.deepEqual(await views.factories(), [view(w.repo)]);
});

test("direction comes from the latest run's transcript", async (t) => {
  const { w, item, views } = await setup(t);
  assert.equal(await views.direction(item), undefined);
  await launch(w, item);
  assert.equal((await views.direction(item))!.lastMessage, item.runs[0]!.transcriptPath);
});

test("diff is empty for a merged item and for a worktree that is gone", async (t) => {
  const { w, item, views } = await setup(t);
  assert.equal(await views.diff(item), "the diff");
  assert.equal(await views.diff({ ...item, mergedAs: "abc" }), "");
  await w.wt.remove(w.repo, item.branch);
  assert.equal(await views.diff(item), "");
});

test("subscribe gets a factory once per change, and direction only when the transcript grows", async (t) => {
  const { w, item, working, views, messages } = await setup(t);
  await launch(w, item);
  const unsubscribe = views.subscribe((message) => messages.push(message));
  await views.refresh();
  await views.refresh();
  assert.deepEqual(messages, [{ type: "factory", factory: view(w.repo) }]);

  messages.length = 0;
  writeFileSync(item.runs[0]!.transcriptPath!, "a\n");
  await sleep(40);
  assert.equal(messages.length, 0); // nothing is working
  working.push("sf-1");
  await until(() => messages.length === 1);
  await sleep(60);
  assert.equal(messages.length, 1);
  appendFileSync(item.runs[0]!.transcriptPath!, "b\n");
  await until(() => messages.length === 2);
  assert.equal(messages[1]!.type, "direction");
  unsubscribe();
});

test("the diff is against the merge target, not against the item's old base", async (t) => {
  const { item, views } = await setup(t);
  assert.equal(await views.diff({ ...item, base: "before-the-rebase" }), "the diff");
});
