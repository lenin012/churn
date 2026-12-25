import assert from "node:assert/strict";
import { appendFile, stat } from "node:fs/promises";
import test from "node:test";
import type { JournalEvent } from "@sf/contracts";
import { createJournal } from "../src/index.ts";
import { temporaryState } from "./state.ts";

const event = (key: string, title = key): JournalEvent => ({ v: 1, at: "2026-01-01T00:00:00Z", key, type: "item.created", title });
const keys = (result: { events: JournalEvent[] }) => result.events.map((e) => e.key);

test("a missing journal is empty", async (t) => {
  const journal = createJournal(await temporaryState(t));
  assert.deepEqual(await journal.read("sf-1"), { events: [], next: 0 });
});

test("reading from a byte offset returns only newer events", async (t) => {
  const paths = await temporaryState(t);
  const journal = createJournal(paths);
  await journal.append("sf-1", event("a", "héllo"));
  const first = await journal.read("sf-1");
  assert.equal(first.next, (await stat(paths.events("sf-1"))).size);
  await journal.append("sf-1", event("b"));
  assert.deepEqual(keys(await journal.read("sf-1", first.next)), ["b"]);
  assert.equal((await stat(paths.item("sf-1"))).mode & 0o777, 0o700);
});

test("a repeated key is returned once, also across reads", async (t) => {
  const journal = createJournal(await temporaryState(t));
  await journal.append("sf-1", event("a", "first"));
  await journal.append("sf-1", event("a", "second"));
  const first = await journal.read("sf-1");
  assert.deepEqual(first.events, [event("a", "first")]);
  await journal.append("sf-1", event("a", "third"));
  assert.deepEqual(keys(await journal.read("sf-1", first.next)), []);
});

test("a half-written last line is skipped and does not swallow the next event", async (t) => {
  const paths = await temporaryState(t);
  const journal = createJournal(paths);
  await journal.append("sf-1", event("a"));
  const whole = await journal.read("sf-1");
  await appendFile(paths.events("sf-1"), '{"v":1,"key":"torn');
  assert.deepEqual(await journal.read("sf-1"), whole);
  await journal.append("sf-1", event("b"));
  assert.deepEqual(keys(await journal.read("sf-1")), ["a", "b"]);
  assert.deepEqual(keys(await journal.read("sf-1", whole.next)), ["b"]);
});

test("concurrent appends each keep their own line", async (t) => {
  const journal = createJournal(await temporaryState(t));
  const names = Array.from({ length: 20 }, (_, i) => `k${i}`);
  await Promise.all(names.map((name) => journal.append("sf-1", event(name, "x".repeat(100_000)))));
  assert.deepEqual(keys(await journal.read("sf-1")).sort(), names.sort());
});
