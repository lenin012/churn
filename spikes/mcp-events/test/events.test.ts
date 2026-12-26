import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { Client } from "@modelcontextprotocol/client";
import { EventsClientExtension } from "@modelcontextprotocol/client/ext/events";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { z } from "zod";
import { openOutbox } from "../outbox.ts";

const root = join(import.meta.dirname, "..");

const pollResult = z.object({
  events: z.array(z.object({ eventId: z.string(), name: z.string(), data: z.object({ id: z.string() }) })),
  cursor: z.string(),
  truncated: z.boolean(),
});

function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "mcp-events-"));
  const outbox = openOutbox(dir);
  t.after(() => outbox.close());
  const emit = (id: string, repo = "/repo/a", name = "order.blocked") =>
    outbox.append(name, { repo, id, title: id, state: "blocked" });
  return { dir, outbox, emit };
}

async function connect(t: TestContext, dir: string) {
  const events = new EventsClientExtension({ pollIntervalFloorMs: 20 });
  const client = new Client({ name: "test", version: "0" }, { versionNegotiation: { mode: "auto" }, extensions: [events] });
  await client.connect(
    new StdioClientTransport({ command: process.execPath, args: ["server.ts", "--dir", dir, "--interval", "20"], cwd: root }),
  );
  t.after(() => client.close());
  const poll = (cursor: string | null, args: Record<string, string> = {}) =>
    client.request({ method: "events/poll", params: { name: "order.blocked", arguments: args, cursor } }, pollResult);
  return { client, events, poll };
}

const ids = (page: z.infer<typeof pollResult>) => page.events.map((event) => event.data.id);

test("lists the six event types with poll and push", async (t) => {
  const { dir } = setup(t);
  const { events, client } = await connect(t, dir);
  assert.equal(client.getNegotiatedProtocolVersion(), "2026-07-28");
  const { events: types } = await events.list();
  assert.equal(types.length, 6);
  assert.deepEqual(types[0]!.delivery.toSorted(), ["poll", "push"]);
});

test("a poll from a null cursor starts from now, and later events arrive in order", async (t) => {
  const { dir, emit } = setup(t);
  emit("before");
  const { poll } = await connect(t, dir);
  const start = await poll(null);
  assert.deepEqual(ids(start), []);
  emit("one");
  emit("other-name", "/repo/a", "order.merged");
  emit("two", "/repo/b");
  assert.deepEqual(ids(await poll(start.cursor)), ["one", "two"]);
  assert.deepEqual(ids(await poll(start.cursor, { repo: "/repo/b" })), ["two"]);
});

test("a restarted client misses nothing and drops repeats by eventId", async (t) => {
  const { dir, emit } = setup(t);
  const first = await connect(t, dir);
  const { cursor: stored } = await first.poll(null);
  emit("one");
  const seen = new Set((await first.poll(stored)).events.map((event) => event.eventId));
  // It dies before it stores the cursor of that page.
  await first.client.close();
  emit("two");

  const second = await connect(t, dir);
  const page = await second.poll(stored);
  assert.deepEqual(ids(page), ["one", "two"]);
  assert.deepEqual(page.events.filter((event) => !seen.has(event.eventId)).map((event) => event.data.id), ["two"]);
});

test("a restarted server serves the same cursor", async (t) => {
  const { dir, emit } = setup(t);
  const first = await connect(t, dir);
  const { cursor } = await first.poll(null);
  await first.client.close();
  emit("one");
  const page = await (await connect(t, dir)).poll(cursor);
  assert.deepEqual(ids(page), ["one"]);
  assert.equal(page.truncated, false);
});

test("a cursor older than what the outbox keeps gives truncated", async (t) => {
  const { dir, outbox, emit } = setup(t);
  const { poll } = await connect(t, dir);
  const { cursor } = await poll(null);
  emit("one");
  emit("two");
  outbox.prune(1);
  const page = await poll(cursor);
  assert.equal(page.truncated, true);
  assert.deepEqual(ids(page), ["two"]);
  outbox.prune(0);
  const empty = await poll(cursor);
  assert.equal(empty.truncated, true);
  assert.equal((await poll(empty.cursor)).truncated, false);
});

for (const delivery of ["poll", "push"] as const) {
  test(`${delivery}: the SDK client receives an event that emit.ts appends`, { timeout: 10_000 }, async (t) => {
    const { dir } = setup(t);
    const { events } = await connect(t, dir);
    const subscription = await events.subscribe({ name: "order.blocked", delivery });
    const data = JSON.stringify({ repo: "/repo/a", id: "emitted", title: "t", state: "blocked", reason: "r" });
    execFileSync(process.execPath, ["emit.ts", "--dir", dir, "--name", "order.blocked", "--data", data], { cwd: root });
    for await (const event of subscription) {
      assert.equal((event.data as { id: string }).id, "emitted");
      break;
    }
  });
}
