// The foreman: its document, its tools, its gate, and the scripted model that stands in for Claude.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { createModels, type TranscriptContext } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import {
	createRegistry,
	defineDoc,
	defineExtension,
	defineSignal,
	defineTool,
	Harness,
	hook,
	ToolTask,
} from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { bool, map, obj, str } from "@earendil-works/pi-schema";

export { context };

export type Attempt = { taskId: number; role: string; task: string; state: "running" | "ended"; result?: string };

export const Order = defineDoc<{
	id: string;
	required: string[];
	proofs: Record<string, boolean>;
	attempts: Record<string, Attempt>;
	merged: boolean;
}>({
	kind: "sf.order",
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "initial",
	initial: () => ({ id: "order-1", required: ["test", "review"], proofs: {}, attempts: {}, merged: false }),
	checkpointWhen: () => true,
});

export const AttemptEnded = defineSignal({
	name: "sf.attempt-ended",
	version: 1,
	schema: obj({ result: str(), proofs: map(bool()) }),
});

/** A test stops a process here: `WAKE_HANG=<point>` writes `<home>/at-<point>` and waits for `<home>/go`. */
export async function pause(home: string, point: string) {
	if (process.env.WAKE_HANG !== point) return;
	writeFileSync(join(home, `at-${point}`), "");
	while (!existsSync(join(home, "go"))) await delay(10);
}

const text = (value: string) => ({ output: [{ type: "text" as const, text: value }] });

/** Stands in for `hc run`. The attempt id is the idempotency key: a launch that already happened is found, not repeated. */
function launch(home: string, attempt: string) {
	const file = join(home, "side-effects");
	if (existsSync(file) && readFileSync(file, "utf8").includes(`${attempt}\n`)) return;
	appendFileSync(file, `${attempt}\n`);
}

function foreman(home: string) {
	const startAttempt = defineTool({
		name: "start_attempt",
		description: "Start one attempt of a task and wait until it ends",
		parameters: obj({ role: str(), task: str() }),
		replay: "safe",
		async execute({ role, task }, api, context) {
			const id = `attempt-${api.taskId}`;
			const ended = await api.readSignal(AttemptEnded, "ended", context);
			if (ended?.kind === "value") {
				await api.commit(async (tx) => {
					const order = await tx.doc(Order, api.conversationId);
					Object.assign(order.attempts[id]!, { state: "ended", result: ended.value.result });
					Object.assign(order.proofs, ended.value.proofs);
				}, context);
				return text(JSON.stringify(ended.value));
			}
			// Recorded before the launch: whoever reports the end must be able to find this task.
			await api.commit(async (tx) => {
				(await tx.doc(Order, api.conversationId)).attempts[id] = { taskId: api.taskId, role, task, state: "running" };
			}, context);
			if (!(await api.memo<boolean>("launched", context))) {
				launch(home, id);
				await pause(home, "launched");
				await api.memo("launched", true, context);
			}
			return { kind: "sleep", signals: [AttemptEnded.key("ended")] };
		},
	});
	const merge = defineTool({
		name: "merge",
		description: "Merge the work order",
		parameters: obj({ order: str() }),
		replay: "safe",
		async execute(_args, api, context) {
			await api.commit(async (tx) => {
				(await tx.doc(Order, api.conversationId)).merged = true;
			}, context);
			return text("merged");
		},
	});
	return defineExtension({
		name: "foreman",
		tools: [startAttempt, merge],
		hooks: [
			hook(ToolTask, {
				beforeTool: async (call, api, context) => {
					if (call.name !== "merge") return undefined;
					const order = (await api.snapshot(Order, api.conversationId, context)) ?? Order.definition.initial();
					const missing = order.required.filter((proof) => order.proofs[proof] !== true);
					return missing.length === 0 ? undefined : { block: `Missing proofs: ${missing.join(", ")}` };
				},
			}),
		],
	});
}

type Call = { name: string; arguments: Record<string, string> };

/**
 * A model with no memory of its own, so every process scripts it alike: an owner message holding a JSON list of tool
 * calls makes those calls; after their results, it answers.
 */
function scripted(home: string) {
	const faux = fauxProvider();
	const respond = async ({ messages }: TranscriptContext) => {
		faux.appendResponses([respond]);
		const last = messages.findLast((message) => message.role !== "system")!;
		if (last.role === "toolResult") {
			await pause(home, "answer");
			return fauxAssistantMessage("done");
		}
		const said = typeof last.content === "string" ? last.content : last.content.map((part) => (part.type === "text" ? part.text : "")).join("");
		if (!said.startsWith("[")) return fauxAssistantMessage("noted");
		const calls = (JSON.parse(said) as Call[]).map((call) => fauxToolCall(call.name, call.arguments));
		return fauxAssistantMessage(calls, { stopReason: "toolUse" });
	};
	faux.setResponses([respond]);
	return faux;
}

export const database = (home: string) => join(home, "foreman.sqlite");

export async function openForeman(home: string) {
	const faux = scripted(home);
	const models = createModels();
	models.setProvider(faux.provider);
	const registry = createRegistry();
	registry.install(foreman(home));
	const harness = await Harness.open(await openNodeSqliteStorage(database(home)), { models, registry }, context);
	const root = await harness.root(context);
	const { provider, id } = faux.getModel();
	await root.configure({ model: { provider, modelId: id } }, context);
	return { harness, root };
}

/** The roster's read, beside whatever process is writing. The storage open is read-write: see the report. Open, read, close. */
export async function readOrder(home: string) {
	const storage = await openNodeSqliteStorage(database(home));
	const harness = await Harness.open(storage, { models: createModels(), registry: createRegistry(), readOnly: true }, context);
	try {
		const root = await harness.root(context);
		return await harness.snapshot(Order, root.id, context);
	} finally {
		await harness.close(context);
	}
}
