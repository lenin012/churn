import { randomUUID } from "node:crypto";
import { appendFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai";
import {
	createRegistry,
	defineExtension,
	defineSignal,
	defineTask,
	Harness,
	type HarnessSettings,
	type Task,
	type TaskId,
} from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { obj, str } from "@earendil-works/pi-schema";

export { context };

export const Done = defineSignal({ name: "spike.done", version: 1, schema: obj({ text: str() }) });

const aborted = { status: "terminal", outcome: { status: "aborted" } } as const;
const completed = <R>(result: R) => ({ status: "terminal", outcome: { status: "completed", result } }) as const;

export const WorkItem = defineTask<{ title: string }, { phase: "start" } | { phase: "wait" } | { phase: "finish" }, { text: string; memo: string }>({
	name: "spike.work-item",
	version: 1,
	initial: () => ({ phase: "start" }),
	phases: {
		start: async (task, runtime, ctx) => {
			await runtime.memo("start.id", randomUUID(), ctx);
			// One commit: the effect and the phase change are both stored, or neither.
			await runtime.commit(async (tx) => {
				await tx.appendEntry(runtime.conversationId, { kind: "spike.started", data: task.input.title });
				return { status: "running", checkpoint: { phase: "wait" } };
			}, ctx);
		},
		wait: (_task, runtime, ctx) =>
			runtime.commit(() => ({ status: "sleeping", signals: [Done.key("done")], checkpoint: { phase: "finish" } }), ctx),
		finish: async (_task, runtime, ctx) => {
			const state = await runtime.readSignal(Done, "done", ctx);
			const memo = await runtime.memo<string>("start.id", ctx);
			await runtime.commit(() => completed({ text: state?.kind === "value" ? state.value.text : "", memo: memo ?? "" }), ctx);
		},
	},
	abort: async (task, runtime, ctx) => {
		await runtime.commit(async (tx) => {
			await tx.appendEntry(runtime.conversationId, { kind: "spike.abort-handler", data: task.state.checkpoint.phase });
			return aborted;
		}, ctx);
	},
});

/** Phase `slow` stops at a delay the test kills it in; `log` records every step that really ran. */
export const MidPhase = defineTask<
	{ log: string; hang: boolean; advance: boolean },
	{ phase: "slow" } | { phase: "next" },
	string
>({
	name: "spike.mid-phase",
	version: 1,
	initial: () => ({ phase: "slow" }),
	phases: {
		slow: async (task, runtime, ctx) => {
			const { log, hang, advance } = task.input;
			appendFileSync(log, "slow:top\n");
			const first = await runtime.memo("id", randomUUID(), ctx);
			appendFileSync(log, `memo:${first}\n`);
			if (advance) await runtime.commit(() => ({ status: "running", checkpoint: { phase: "next" } }), ctx);
			// In the killed process this never ends; after the restart it ends at once.
			await delay(hang && process.env.HANG ? 60_000 : 10, undefined, { signal: runtime.signal });
			appendFileSync(log, "slow:after-delay\n");
			if (!advance) await runtime.commit(() => ({ status: "running", checkpoint: { phase: "next" } }), ctx);
		},
		next: async (task, runtime, ctx) => {
			appendFileSync(task.input.log, "next\n");
			await runtime.commit(() => completed("ok"), ctx);
		},
	},
	abort: (_task, runtime, ctx) => runtime.commit(() => aborted, ctx),
});

export const Sleeper = defineTask<{ at: number }, { phase: "wait" } | { phase: "woke" }, number>({
	name: "spike.sleeper",
	version: 1,
	initial: () => ({ phase: "wait" }),
	phases: {
		wait: (task, runtime, ctx) => runtime.sleepUntil(task.input.at, { phase: "woke" }, ctx),
		woke: (_task, runtime, ctx) => runtime.commit(() => completed(runtime.now()), ctx),
	},
	abort: (_task, runtime, ctx) => runtime.commit(() => aborted, ctx),
});

export function registry() {
	const installed = createRegistry();
	installed.install(defineExtension({ name: "spike", tasks: [WorkItem, MidPhase, Sleeper] }));
	return installed;
}

export async function open(file: string, settings?: HarnessSettings) {
	return Harness.open(
		await openNodeSqliteStorage(file),
		{ models: createModels(), registry: registry(), ...(settings ? { settings } : {}) },
		context,
	);
}

export function tempDir() {
	return mkdtempSync(join(tmpdir(), "pi-durable-spike-"));
}

export async function start<I, S extends { phase: string }, R>(harness: Harness, task: Task<I, S, R, object>, input: I) {
	const root = await harness.root(context);
	return harness.commit(
		(tx) => tx.createTask(task, input, { ownership: { kind: "conversation" }, conversationId: root.id }),
		context,
	);
}

export async function until(condition: () => boolean | Promise<boolean>) {
	const deadline = Date.now() + 10_000;
	while (!(await condition())) {
		if (Date.now() > deadline) throw new Error("condition not met in 10s");
		await delay(10);
	}
}

export async function untilStatus(harness: Harness, id: TaskId, status: string) {
	await until(async () => (await harness.getTask(id, context))?.state.status === status);
}
