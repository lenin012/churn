// R3: pi-durable runs `migrate` for a parked task when its definition has a higher version.
import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai";
import { createRegistry, defineExtension, defineSignal, defineTask, Harness, type Task } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { obj, str } from "@earendil-works/pi-schema";
import { tempDir } from "./fake.ts";

const Go = defineSignal({ name: "test.go", version: 1, schema: obj({ text: str() }) });
const done = (result: string) => ({ status: "terminal", outcome: { status: "completed", result } }) as const;
const abort = () => Promise.resolve();

const version1 = defineTask<{ name: string }, { phase: "park" } | { phase: "finish" }, string>({
	name: "test.task",
	version: 1,
	initial: () => ({ phase: "park" }),
	phases: {
		park: (_task, runtime, ctx) =>
			runtime.commit(() => ({ status: "sleeping", signals: [Go.key("go")], checkpoint: { phase: "finish" } }), ctx),
		finish: (_task, runtime, ctx) => runtime.commit(() => done("old"), ctx),
	},
	abort,
});

const version2 = defineTask<{ title: string }, { phase: "complete"; from: number }, string>({
	name: "test.task",
	version: 2,
	initial: () => ({ phase: "complete", from: 2 }),
	migrate: (input, _checkpoint, fromVersion) => ({
		input: { title: (input as { name: string }).name },
		checkpoint: { phase: "complete", from: fromVersion },
	}),
	phases: {
		complete: (task, runtime, ctx) =>
			runtime.commit(() => done(`${task.input.title} from ${task.state.checkpoint.from}`), ctx),
	},
	abort,
});

async function open<I, S extends { phase: string }>(file: string, task: Task<I, S, string, object>) {
	const registry = createRegistry();
	registry.install(defineExtension({ name: "test", tasks: [task] }));
	const harness = await Harness.open(await openNodeSqliteStorage(file), { models: createModels(), registry }, context);
	harness.resume();
	return harness;
}

test("R3: a task parked at version 1 is migrated and finished by version 2", async () => {
	const file = join(tempDir(), "sf.sqlite");
	const first = await open(file, version1);
	const root = await first.root(context);
	const id = await first.commit(
		(tx) => tx.createTask(version1, { name: "kept" }, { ownership: { kind: "conversation" }, conversationId: root.id }),
		context,
	);
	while ((await first.getTask(id, context))!.state.status !== "sleeping") await new Promise((r) => setTimeout(r, 5));
	await first.close(context);

	const second = await open(file, version2);
	await second.signal(id, Go, "go", { text: "" }, context);
	const settled = await second.waitForTask(id, context);
	assert.deepEqual(settled.state.outcome, { status: "completed", result: "kept from 1" });
	await second.close(context);
});
