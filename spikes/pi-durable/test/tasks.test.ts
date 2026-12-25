import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { createModels } from "@earendil-works/pi-ai";
import { createRegistry, defineExtension, defineTask, Harness, type TaskId } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { context, Done, MidPhase, open, start, tempDir, until, untilStatus, WorkItem } from "./fixtures.ts";

const childScript = fileURLToPath(new URL("./child.ts", import.meta.url));

/** Start a host with an environment holding no credential, run `ready`, then SIGKILL it. */
async function runAndKill(scenario: string, file: string, argument: object = {}, ready?: () => Promise<void>) {
	const child = spawn(process.execPath, ["--import", "tsx", childScript, scenario, file, JSON.stringify(argument)], {
		env: { PATH: process.env.PATH, HANG: "1" },
		stdio: ["ignore", "pipe", "inherit"],
	});
	const exited = once(child, "exit");
	try {
		const line = await Promise.race([
			once(createInterface({ input: child.stdout }), "line").then(([text]) => text as string),
			exited.then(() => Promise.reject(new Error("child exited before it was ready"))),
		]);
		await ready?.();
		return JSON.parse(line).id as TaskId<any>;
	} finally {
		child.kill("SIGKILL");
		await exited;
	}
}

const lines = (file: string) => (existsSync(file) ? readFileSync(file, "utf8").trim().split("\n") : []);

test("1: opens with no credential and an empty createModels()", async () => {
	const file = join(tempDir(), "db.sqlite");
	await runAndKill("resume-only", file);
});

test("2, 6: a parked task survives SIGKILL, lists after restart, and completes on the signal", async () => {
	const file = join(tempDir(), "db.sqlite");
	const id = await runAndKill("work-item", file);

	const harness = await open(file);
	const before = await harness.inspect(context);
	console.log("inspect before resume:", JSON.stringify(before));
	assert.equal(before.scheduling, "paused");
	assert.equal(before.tasks.length, 1);
	assert.equal(before.tasks[0]?.record.state.status, "sleeping");
	assert.deepEqual(before.tasks[0]?.record.input, { title: "item" });
	const graph = await harness.watchTaskGraph(context);
	console.log("task graph:", JSON.stringify(graph.value));
	await graph.stop();

	harness.resume();
	assert.equal(await harness.signal(id, Done, "done", { text: "agent finished" }, context), "delivered");
	const settled = await harness.waitForTask(id, context);
	assert.equal(settled.state.outcome.status, "completed");
	const result = settled.state.outcome.result as { text: string; memo: string };
	assert.equal(result.text, "agent finished");
	assert.match(result.memo, /^[0-9a-f-]{36}$/);
	const root = await harness.root(context);
	const entries = await root.entries({}, 50, undefined, context);
	assert.equal(entries.items.filter((entry) => entry.kind === "spike.started").length, 1);
	assert.deepEqual((await harness.inspect(context)).tasks, []);
	await harness.close(context);
});

for (const advance of [false, true]) {
	test(`3: killed mid-phase, ${advance ? "after" : "before"} the phase committed its next checkpoint`, async () => {
		const directory = tempDir();
		const file = join(directory, "db.sqlite");
		const log = join(directory, "log");
		const id = await runAndKill("mid-phase", file, { task: { log, hang: true, advance } }, () =>
			until(() => lines(log).some((line) => line.startsWith("memo:"))).then(() => delay(200)),
		);

		const harness = await open(file);
		const record = await harness.getTask(id, context);
		console.log("after reopen:", JSON.stringify({ state: record?.state, restarts: record?.restarts }));
		harness.resume();
		assert.equal((await harness.waitForTask(id, context)).state.outcome.status, "completed");
		const ran = lines(log);
		console.log("log:", ran);
		const memos = ran.filter((line) => line.startsWith("memo:"));
		if (advance) {
			// The rest of `slow` never runs again: recovery goes straight to the stored checkpoint.
			assert.deepEqual(ran, ["slow:top", memos[0], "next"]);
		} else {
			// `slow` runs again from its first line; the memo returns the first value.
			assert.deepEqual(ran, ["slow:top", memos[0], "slow:top", memos[0], "slow:after-delay", "next"]);
		}
		await harness.close(context);
	});
}

test("3: a task cut off restartLimit times without a new checkpoint is faulted", async () => {
	const directory = tempDir();
	const file = join(directory, "db.sqlite");
	const log = join(directory, "log");
	const settings = { restartLimit: 2 };
	const hung = (count: number) => () =>
		until(() => lines(log).filter((line) => line === "slow:top").length === count);
	const id = await runAndKill("mid-phase", file, { settings, task: { log, hang: true, advance: false } }, hung(1));
	await runAndKill("resume-only", file, { settings }, hung(2));

	const harness = await open(file, settings);
	harness.resume();
	const { outcome } = (await harness.waitForTask(id, context)).state;
	console.log("crash loop outcome:", JSON.stringify(outcome));
	assert.equal(outcome.status, "faulted");
	await harness.close(context);
});

test("3: close() reruns the phase too but does not count toward restartLimit", async () => {
	const directory = tempDir();
	const log = join(directory, "log");
	const file = join(directory, "db.sqlite");
	process.env.HANG = "1";
	let harness = await open(file, { restartLimit: 1 });
	harness.resume();
	const id = await start(harness, MidPhase, { log, hang: true, advance: false });
	await until(() => lines(log).some((line) => line.startsWith("memo:")));
	await harness.close(context);
	delete process.env.HANG;

	harness = await open(file, { restartLimit: 1 });
	harness.resume();
	assert.equal((await harness.waitForTask(id, context)).state.outcome.status, "completed");
	assert.equal(lines(log).filter((line) => line === "slow:top").length, 2);
	await harness.close(context);
});

test("3: a phase that returns without committing anything faults the task", async () => {
	const Idle = defineTask<null, { phase: "idle" }, null>({
		name: "spike.idle",
		version: 1,
		initial: () => ({ phase: "idle" }),
		phases: { idle: async () => {} },
		abort: async () => {},
	});
	const registry = createRegistry();
	registry.install(defineExtension({ name: "idle", tasks: [Idle] }));
	const storage = await openNodeSqliteStorage(join(tempDir(), "db.sqlite"));
	const harness = await Harness.open(storage, { models: createModels(), registry }, context);
	harness.resume();
	const id = await start(harness, Idle, null);
	const { outcome } = (await harness.waitForTask(id, context)).state;
	console.log("no-progress outcome:", JSON.stringify(outcome));
	assert.equal(outcome.status, "faulted");
	await harness.close(context);
});

test("4: signal results, and an early signal is kept", async () => {
	const file = join(tempDir(), "db.sqlite");
	let harness = await open(file);
	// Not resumed and the task not yet run: the earliest a signal can arrive.
	const id = await start(harness, WorkItem, { title: "early" });
	assert.equal((await harness.getTask(id, context))?.state.status, "pending");
	assert.equal(await harness.signal(id, Done, "done", { text: "first" }, context), "delivered");
	// signal() turned scheduling on; the task consumes the value without a second delivery.
	const settled = await harness.waitForTask(id, context);
	assert.equal((settled.state.outcome as { result: { text: string } }).result.text, "first");
	assert.equal(await harness.signal(id, Done, "done", { text: "again" }, context), "closed");
	assert.equal(await harness.signal(999_999 as TaskId, Done, "done", { text: "x" }, context), "not_found");

	const parked = await start(harness, WorkItem, { title: "parked" });
	await untilStatus(harness, parked, "sleeping");
	assert.equal(await harness.signal(parked, Done, "done", { text: 1 as never }, context), "invalid");
	// A key nobody sleeps on keeps its value, so the task stays parked and a retry is visible.
	assert.equal(await harness.signal(parked, Done, "other", { text: "kept" }, context), "delivered");
	assert.equal(await harness.signal(parked, Done, "other", { text: "retry" }, context), "duplicate");
	await harness.close(context);

	harness = await open(file);
	assert.equal(await harness.signal(parked, Done, "other", { text: "after restart" }, context), "duplicate");
	const both = await Promise.all([
		harness.signal(parked, Done, "done", { text: "one" }, context),
		harness.signal(parked, Done, "done", { text: "two" }, context),
	]);
	console.log("concurrent deliveries:", both);
	assert.equal(both[0], "delivered");
	assert.notEqual(both[1], "delivered");
	const done = await harness.waitForTask(parked, context);
	assert.equal((done.state.outcome as { result: { text: string } }).result.text, "one");
	const root = await harness.root(context);
	const entries = await root.entries({}, 50, undefined, context);
	assert.equal(entries.items.filter((entry) => entry.kind === "spike.started").length, 2);
	await harness.close(context);
});

for (const overdue of [false, true]) {
	test(`5: a sleeper wakes after a restart, wake time ${overdue ? "passed while down" : "still ahead"}`, async () => {
		const file = join(tempDir(), "db.sqlite");
		const at = Date.now() + 2000;
		const id = await runAndKill("sleeper", file, { at });
		if (overdue) await delay(at - Date.now() + 200);
		else assert.ok(Date.now() < at, "child startup used up the sleep");

		const harness = await open(file);
		assert.equal((await harness.getTask(id, context))?.state.status, "sleeping");
		harness.resume();
		await untilStatus(harness, id, "terminal");
		const { outcome } = (await harness.waitForTask(id, context)).state;
		assert.ok((outcome as { result: number }).result >= at);
		await harness.close(context);
	});
}

test("5: without resume() an overdue sleeper stays asleep", async () => {
	const file = join(tempDir(), "db.sqlite");
	const id = await runAndKill("sleeper", file, { at: Date.now() + 1000 });
	await delay(1100);
	const harness = await open(file);
	await delay(200);
	assert.equal((await harness.getTask(id, context))?.state.status, "sleeping");
	await harness.close(context);
});

test("9: abortTask on a parked task runs its abort handler and ends aborted", async () => {
	const file = join(tempDir(), "db.sqlite");
	const id = await runAndKill("work-item", file);
	const harness = await open(file);
	assert.equal(await harness.abortTask(id, context), "marked");
	const settled = await harness.waitForTask(id, context);
	assert.deepEqual(settled.state.outcome, { status: "aborted" });
	const root = await harness.root(context);
	const entries = await root.entries({}, 50, undefined, context);
	assert.equal(entries.items.filter((entry) => entry.kind === "spike.abort-handler").length, 1);
	assert.equal(await harness.abortTask(id, context), "terminal");
	assert.equal(await harness.signal(id, Done, "done", { text: "late" }, context), "closed");
	await harness.close(context);
});
