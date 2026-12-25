import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { openNodeSqliteDatabase } from "@earendil-works/chord/sqlite/node";
import { createModels } from "@earendil-works/pi-ai";
import { Harness, type EntryRecord } from "@earendil-works/pi-durable";
import { SqliteStorage } from "@earendil-works/pi-durable/storage/sqlite";
import { context, open, registry, start, tempDir, until, untilStatus, WorkItem } from "./fixtures.ts";

test("7: chat entries without a model turn, read back, watched live, kept across reopen", async () => {
	const file = join(tempDir(), "db.sqlite");
	let harness = await open(file);
	const chat = await harness.createConversation({ ownership: { kind: "ownerless" } }, context);
	const human = {
		type: "write",
		requestId: "msg-1",
		entry: { kind: "spike.human", model: [{ role: "user", content: "ship it", timestamp: Date.now() }] },
	} as const;
	const first = await chat.submit(human, context);
	assert.equal((await first.wait(context)).status, "done");
	assert.equal((await chat.submit(human, context)).id, first.id);
	await chat.submit({ type: "write", entry: { kind: "spike.system", data: { text: "tests started" } } }, context);

	const page = await chat.entries({ order: "ascending" }, 50, undefined, context);
	console.log("entries:", JSON.stringify(page.items));
	assert.deepEqual(page.items.map((entry) => entry.kind), ["spike.human", "spike.system"]);

	const watch = await chat.watch(context);
	assert.equal(watch.value.entries.length, 2);
	const seen: EntryRecord[][] = [];
	watch.start(async (call) => {
		if (call.kind === "value") seen.push([...call.value.entries]);
	});
	await chat.submit({ type: "write", entry: { kind: "spike.system", data: { text: "tests passed" } } }, context);
	await until(() => seen.at(-1)?.length === 3);
	await watch.stop();

	assert.deepEqual((await harness.inspect(context)).tasks, []);
	await harness.close(context);
	harness = await open(file);
	const reopened = await harness.conversation(chat.id, context);
	assert.equal((await reopened?.entries({}, 50, undefined, context))?.items.length, 3);
	await harness.close(context);
});

test("8: host tables share the file and the connection", async () => {
	const file = join(tempDir(), "db.sqlite");
	let db = await openNodeSqliteDatabase(file);
	let harness = await Harness.open(await SqliteStorage.open(db), { models: createModels(), registry: registry() }, context);
	await db.exec("CREATE TABLE host_items (task_id INTEGER PRIMARY KEY, title TEXT)");
	harness.resume();
	const ids = await Promise.all(
		Array.from({ length: 20 }, async (_, index) => {
			const id = await start(harness, WorkItem, { title: `item ${index}` });
			await db.run("INSERT INTO host_items VALUES (?, ?)", id, `item ${index}`);
			return id;
		}),
	);
	await Promise.all(ids.map((id) => untilStatus(harness, id, "sleeping")));
	// Closes `db` too.
	await harness.close(context);

	db = await openNodeSqliteDatabase(file);
	harness = await Harness.open(await SqliteStorage.open(db), { models: createModels(), registry: registry() }, context);
	assert.equal((await db.get<{ n: number }>("SELECT count(*) AS n FROM host_items"))?.n, 20);
	assert.equal((await harness.inspect(context)).tasks.length, 20);
	await harness.close(context);
});

test("8: a second connection to the file stalls when it writes during a pi-durable transaction", async () => {
	const file = join(tempDir(), "db.sqlite");
	const db = await openNodeSqliteDatabase(file);
	const host = new DatabaseSync(file, { timeout: 500 });
	host.exec("CREATE TABLE host_log (n INTEGER)");
	const started = Date.now();
	// pi-durable commits like this: BEGIN IMMEDIATE, then awaited statements, then COMMIT.
	await db.transaction(async () => {
		await Promise.resolve();
		assert.throws(() => host.exec("INSERT INTO host_log VALUES (1)"), /database is locked/);
	});
	assert.ok(Date.now() - started >= 500, "the synchronous wait blocked the event loop");
	host.close();
	await db.close();
});
