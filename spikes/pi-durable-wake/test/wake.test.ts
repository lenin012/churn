import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { context, database, openForeman, readOrder } from "../foreman.ts";
import type { Event } from "../wake.ts";

const script = fileURLToPath(new URL("../wake.ts", import.meta.url));

function home(t: TestContext) {
	const directory = mkdtempSync(join(tmpdir(), "pi-durable-wake-"));
	t.after(() => rmSync(directory, { recursive: true, force: true }));
	return directory;
}

/** One wake in its own process, with no credential in its environment. */
function start(directory: string, event: Event, hang?: string) {
	const child = spawn(process.execPath, [script, JSON.stringify(event)], {
		env: { PATH: process.env.PATH, WAKE_HOME: directory, ...(hang ? { WAKE_HANG: hang } : {}) },
		stdio: ["ignore", "inherit", "inherit"],
		timeout: 30_000,
	});
	return { child, exited: once(child, "exit").then(([code, signal]) => ({ code, signal })) };
}

async function wake(directory: string, event: Event) {
	assert.deepEqual(await start(directory, event).exited, { code: 0, signal: null });
}

async function reached(directory: string, point: string) {
	const deadline = Date.now() + 20_000;
	while (!existsSync(join(directory, `at-${point}`))) {
		assert.ok(Date.now() < deadline, `no wake reached ${point}`);
		await delay(10);
	}
}

/** Run a wake up to `point`, then SIGKILL it there. */
async function killAt(directory: string, event: Event, point: string) {
	const { child, exited } = start(directory, event, point);
	await reached(directory, point);
	child.kill("SIGKILL");
	assert.equal((await exited).signal, "SIGKILL");
	rmSync(join(directory, `at-${point}`));
}

const lines = (directory: string, file: string) =>
	existsSync(join(directory, file)) ? readFileSync(join(directory, file), "utf8").trim().split("\n") : [];
const spooled = (directory: string) => readdirSync(join(directory, "spool"));
const attempts = async (directory: string) => Object.entries((await readOrder(directory))!.attempts);

const call = (name: string, args: object) => ({ name, arguments: args });
const startCall = (task: string) => call("start_attempt", { role: "worker", task });
const input = (id: string, ...calls: object[]): Event => ({ kind: "input", id, text: JSON.stringify(calls) });
const ended = (attempt: string, proofs: Record<string, boolean> = {}): Event => ({
	kind: "attempt-ended",
	attempt,
	result: "passed",
	proofs,
});

/** The stored transcript and submissions, read once no wake is running. */
async function transcript(directory: string) {
	const { harness, root } = await openForeman(directory);
	try {
		const page = await root.entries({ order: "ascending" }, 1000, undefined, context);
		const messages = page.items.flatMap((entry) => entry.model ?? []);
		const textOf = (message: (typeof messages)[number]) =>
			typeof message.content === "string"
				? message.content
				: message.content.map((part) => ("text" in part ? part.text : "")).join("");
		return {
			tasks: (await harness.inspect(context)).tasks,
			results: messages.filter((m) => m.role === "toolResult").map((m) => ({ text: textOf(m), isError: m.isError })),
			said: messages.filter((m) => m.role === "user").map(textOf),
			answers: messages.filter((m) => m.role === "assistant" && m.stopReason === "stop").map(textOf),
		};
	} finally {
		await harness.close(context);
	}
}

test("1, 2: a wake parks and exits; another process finds the task by attempt id and finishes it", async (t) => {
	const directory = home(t);
	await wake(directory, input("go", startCall("build")));
	assert.equal(lines(directory, "side-effects").length, 1);
	const [[id, attempt]] = await attempts(directory);
	assert.equal(attempt.state, "running");
	// What the first process saved for the second: the attempt id it launched with maps to the parked task.
	assert.equal(id, lines(directory, "side-effects")[0]);
	assert.equal(typeof attempt.taskId, "number");
	assert.deepEqual(spooled(directory), []);

	await wake(directory, ended(id));
	assert.equal((await attempts(directory))[0]![1].state, "ended");
	const after = await transcript(directory);
	assert.deepEqual(after.answers, ["done"]);
	assert.deepEqual(after.tasks, []);
	assert.equal(lines(directory, "side-effects").length, 1);
});

test("3: killed after the signal and before the answer is stored, a wake with no event finishes the run", async (t) => {
	const directory = home(t);
	await wake(directory, input("go", startCall("build")));
	const [[id]] = await attempts(directory);
	// The model request is in flight: the signal and the tool result are stored, the answer is not.
	await killAt(directory, ended(id), "answer");
	const before = await transcript(directory);
	assert.equal(before.results.length, 1);
	assert.deepEqual(before.answers, []);

	const started = Date.now();
	await wake(directory, { kind: "recover" });
	console.log(`recovery wake took ${Date.now() - started} ms`);
	const after = await transcript(directory);
	assert.deepEqual(after.answers, ["done"]);
	assert.equal(after.results.length, 1);
	assert.deepEqual(after.tasks, []);
	assert.equal(lines(directory, "side-effects").length, 1);
});

test("3: killed after delivery and before the spool file is removed, the redelivery changes nothing", async (t) => {
	const directory = home(t);
	await killAt(directory, input("go", startCall("build")), "delivered");
	assert.equal(spooled(directory).length, 1);
	await wake(directory, { kind: "recover" });
	const [[id]] = await attempts(directory);
	await killAt(directory, ended(id), "delivered");
	assert.equal(spooled(directory).length, 1);
	await wake(directory, { kind: "recover" });

	const after = await transcript(directory);
	assert.equal(after.said.length, 1);
	assert.equal(after.results.length, 1);
	assert.deepEqual(after.answers, ["done"]);
	assert.deepEqual(spooled(directory), []);
	assert.equal(lines(directory, "side-effects").length, 1);
	console.log("deliveries:", lines(directory, "deliveries"));
});

test("3: killed between the launch and the park, the rerun finds the launch by its attempt id", async (t) => {
	const directory = home(t);
	await killAt(directory, input("go", startCall("build")), "launched");
	await wake(directory, { kind: "recover" });
	assert.equal(lines(directory, "side-effects").length, 1);
	const [[id]] = await attempts(directory);
	await wake(directory, ended(id));
	assert.deepEqual((await transcript(directory)).answers, ["done"]);
	assert.equal(lines(directory, "side-effects").length, 1);
});

test("4: five wakes at once deliver five signals once each", async (t) => {
	const directory = home(t);
	await wake(directory, input("go", ...["a", "b", "c", "d", "e"].map(startCall)));
	const ids = (await attempts(directory)).map(([id]) => id);
	assert.equal(ids.length, 5);
	rmSync(join(directory, "deliveries"));

	await Promise.all(ids.map((id) => wake(directory, ended(id))));

	assert.deepEqual(lines(directory, "deliveries"), Array(5).fill("attempt-ended delivered"));
	assert.deepEqual(spooled(directory), []);
	assert.deepEqual((await attempts(directory)).map(([, a]) => a.state), Array(5).fill("ended"));
	const after = await transcript(directory);
	assert.equal(after.results.length, 5);
	assert.deepEqual(after.answers, ["done"]);
	assert.deepEqual(after.tasks, []);
	assert.equal(lines(directory, "side-effects").length, 5);
});

test("4: an event spooled after the holder's last look, before it unlocks, is not stranded", async (t) => {
	const directory = home(t);
	const holder = start(directory, input("first"), "release");
	await reached(directory, "release");
	await wake(directory, input("second")); // finds the lock taken and leaves at once
	assert.equal(spooled(directory).length, 1);
	writeFileSync(join(directory, "go"), "");
	assert.equal((await holder.exited).code, 0);
	assert.deepEqual(spooled(directory), []);
	assert.equal((await transcript(directory)).said.length, 2);
});

test("5: the gate refuses a merge with a missing proof, and allows it once all passed", async (t) => {
	const directory = home(t);
	const merge = call("merge", { order: "order-1" });
	await wake(directory, input("go", startCall("build")));
	const [[first]] = await attempts(directory);
	await wake(directory, ended(first, { test: true }));
	await wake(directory, input("early", merge));
	const refused = (await transcript(directory)).results.at(-1)!;
	assert.equal(refused.isError, true);
	assert.match(refused.text, /Missing proofs: review/);
	assert.equal((await readOrder(directory))!.merged, false);

	await wake(directory, input("review", startCall("review")));
	const [second] = (await attempts(directory)).find(([, a]) => a.state === "running")!;
	await wake(directory, ended(second, { review: true }));
	await wake(directory, input("late", merge));
	assert.deepEqual((await transcript(directory)).results.at(-1), { text: "merged", isError: false });
	assert.equal((await readOrder(directory))!.merged, true);
});

// Pinned so that a version that fixes it is noticed.
test("6: the library's read-only SQLite mode cannot open a storage", async (t) => {
	const directory = home(t);
	await wake(directory, { kind: "recover" });
	await assert.rejects(openNodeSqliteStorage(database(directory), { mode: "read-only" }), /readonly database/);
});

test("6: a read-only Harness reads the roster beside a writer and does not disturb it", async (t) => {
	const directory = home(t);
	await wake(directory, input("go", startCall("build")));
	const [[id]] = await attempts(directory);
	const writer = start(directory, ended(id, { test: true }), "answer");
	await reached(directory, "answer");
	// The writer holds the database open, mid-run.
	for (let i = 0; i < 50; i++) assert.equal((await readOrder(directory))!.attempts[id]!.state, "ended");
	// Also works, but leans on the library's private schema: the latest revision is whole because of `checkpointWhen`.
	const plain = new DatabaseSync(database(directory), { readOnly: true });
	const row = plain
		.prepare(
			`SELECT r.content FROM documents d JOIN document_revisions r ON r.document_id = d.id
			 WHERE d.kind = 'sf.order' AND d.retired_at IS NULL ORDER BY r.seq DESC LIMIT 1`,
		)
		.get() as { content: string };
	plain.close();
	assert.match(row.content, /"state":"ended"/);
	writeFileSync(join(directory, "go"), "");
	assert.equal((await writer.exited).code, 0);
	assert.deepEqual((await transcript(directory)).answers, ["done"]);
});

test("6: reads that race a writer's commits all succeed", async (t) => {
	const directory = home(t);
	await wake(directory, input("go", ...["a", "b", "c", "d", "e"].map(startCall)));
	const ids = (await attempts(directory)).map(([id]) => id);
	let done = false;
	// One after another, so the reads have each commit to see.
	const writers = (async () => {
		for (const id of ids) await wake(directory, ended(id));
	})().finally(() => (done = true));
	const seen = new Set<number>();
	let reads = 0;
	while (!done) {
		seen.add((await attempts(directory)).filter(([, a]) => a.state === "ended").length);
		reads++;
		await delay(1);
	}
	await writers;
	console.log(`${reads} reads during five writing wakes, ended counts seen: ${[...seen].join(",")}`);
	assert.equal((await transcript(directory)).results.length, 5);
});

// The pattern's limit, pinned down: a parked call keeps its run open, so the foreman does not think until it ends.
test("an owner input sent while an attempt is parked waits for the attempt to end", async (t) => {
	const directory = home(t);
	await wake(directory, input("go", startCall("build")));
	await wake(directory, { kind: "input", id: "question", text: "how is it going?" });
	assert.deepEqual(spooled(directory), []);
	assert.equal((await transcript(directory)).said.length, 1);
	const [[id]] = await attempts(directory);
	await wake(directory, ended(id));
	const after = await transcript(directory);
	assert.equal(after.said.length, 2);
	assert.deepEqual(after.answers, ["done", "noted"]);
});
