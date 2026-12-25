import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai";
import {
	createRegistry,
	defineExtension,
	Harness,
	type CommitPublication,
	type ConversationId,
	type Tx,
} from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import {
	PROMPT_KEYS,
	type Command,
	type CommandResult,
	type Effects,
	type Engine,
	type FactoryId,
	type ItemCheckpoint,
	type ItemId,
	type JournalEvent,
	type Live,
	type RoomEntry,
	type WorkItem,
} from "@sf/contracts";
import { HELP, parse } from "./commands.ts";
import {
	CheckDone,
	Control,
	copy,
	DaemonDoc,
	FactoryDoc,
	GateAnswer,
	ItemDoc,
	ItemStateDoc,
	RunDone,
	runKey,
	type DaemonState,
	type Message,
} from "./docs.ts";
import { branchName, failRunning, saveRecords } from "./flow.ts";
import { releaseSlot } from "./slots.ts";
import { defineWorkItemTask, type Phase } from "./task.ts";

export interface EngineOptions {
	file: string;
	effects: Effects;
	now(): number;
	/** Workers across all factories, from user config. */
	maxWorkers?: number;
	/** Test seam: runs before each phase. The crash test kills the process here. */
	beforePhase?(phase: Phase): void;
}

type Failure = Extract<CommandResult, { ok: false }>;
const fail = (error: Failure["error"], message: string): Failure => ({ ok: false, error, message });
const closed = (item: WorkItem) => item.status === "done" || item.status === "cancelled";

const roomEntry = (id: number, { at, from, text, item }: Message): RoomEntry => ({
	id,
	at,
	from,
	text,
	...(item ? { item } : {}),
});

export async function openEngine(options: EngineOptions): Promise<Engine> {
	const { effects, now, maxWorkers = 3 } = options;
	const listeners = new Set<(message: Live) => void>();
	const publish = (message: Live) => {
		for (const listener of listeners) queueMicrotask(() => listener(message));
	};
	const stamp = () => new Date(now()).toISOString();

	async function record(item: ItemId, event: JournalEvent) {
		await effects.record(item, event);
		publish({ type: "event", item, event });
	}

	const task = defineWorkItemTask({
		effects,
		maxWorkers,
		now,
		record,
		say: async (item, requestId, text) => {
			const { thread } = (await daemon()).items[item.id]!;
			await post(thread, requestId, { from: "daemon", text, factory: item.factory, item: item.id });
		},
		...(options.beforePhase ? { beforePhase: options.beforePhase } : {}),
	});
	const registry = createRegistry();
	registry.install(defineExtension({ name: "sf", tasks: [task] }));
	const harness = await Harness.open(
		await openNodeSqliteStorage(options.file),
		{ models: createModels(), registry, now },
		context,
	);

	async function daemon(): Promise<DaemonState> {
		return copy((await harness.snapshot(DaemonDoc, context)) ?? DaemonDoc.definition.initial()) as DaemonState;
	}

	async function read(id: ItemId): Promise<WorkItem | undefined> {
		const entry = (await daemon()).items[id];
		if (!entry) return undefined;
		return copy(await harness.snapshot(ItemDoc, entry.thread, context)) as WorkItem;
	}

	async function post(conversation: ConversationId, requestId: string, message: Omit<Message, "at">) {
		const handle = (await harness.conversation(conversation, context))!;
		const data = { at: stamp(), ...message };
		await handle.submit({ type: "write", requestId, entry: { kind: "sf.message", data } }, context);
	}

	function commit<T>(change: (tx: Tx) => Promise<T>) {
		return harness.commit(change, context);
	}

	/** An item whose task ended without finishing it is blocked until the owner retries or cancels. */
	async function repair() {
		const { items } = await daemon();
		for (const [id, entry] of Object.entries(items)) {
			const record = await harness.getTask(entry.task, context);
			if (record?.state.status !== "terminal" || record.state.outcome.status === "completed") continue;
			const reason = `the work item's task ended ${record.state.outcome.status}`;
			await commit(async (tx) => {
				const item = (await tx.doc(ItemDoc, entry.thread)) as WorkItem;
				if (closed(item) || item.attention?.kind === "blocked") return;
				item.status = "blocked";
				item.attention = { kind: "blocked", reason };
				item.updatedAt = stamp();
				await releaseSlot(tx, id, maxWorkers);
			});
		}
	}

	let detached = false;
	const observation = harness.observeCommits({
		advance(publication: CommitPublication) {
			for (const change of publication.changes) {
				if (change.type === "document" && change.kind === "change" && change.record.kind === "sf.item") {
					publish({ type: "item", item: copy(change.value) as unknown as WorkItem });
				} else if (change.type === "entry" && change.value.kind === "sf.message") {
					const message = change.value.data as unknown as Message;
					publish({ type: "entry", factory: message.factory, entry: roomEntry(change.value.id, message) });
				} else if (change.type === "task" && change.value.state.status === "terminal") {
					if (change.value.state.outcome.status !== "completed") {
						setImmediate(() => {
							if (!detached) repair().catch((error) => console.error("sf engine repair failed", error));
						});
					}
				}
			}
		},
		end() {},
	});
	await repair();

	async function applyDefinition(id: FactoryId, hash: string) {
		await registerFactory(id);
		const { room } = (await daemon()).factories[id]!;
		await commit(async (tx) => {
			(await tx.doc(FactoryDoc, room)).applied = hash;
		});
	}

	async function registerFactory(id: FactoryId) {
		await commit(async (tx) => {
			const state = await tx.doc(DaemonDoc);
			if (state.factories[id]) return;
			const { id: room } = await tx.createConversation({ ownership: { kind: "ownerless" } });
			state.factories[id] = { room };
			await tx.doc(FactoryDoc, room);
		});
	}

	const applied = async (room: ConversationId) => (await harness.snapshot(FactoryDoc, room, context))?.applied;

	/** Stores the command's result in the commit that carries out the command, so a repeat changes nothing. */
	async function once(id: string, change: (tx: Tx) => Promise<CommandResult>): Promise<CommandResult> {
		return commit(async (tx) => {
			const result = await change(tx);
			(await tx.doc(DaemonDoc)).commands[id] = copy(result);
			return result;
		});
	}

	async function createItem(id: string, command: Extract<Command, { type: "work.create" }>): Promise<CommandResult> {
		const factory = (await daemon()).factories[command.factory];
		if (!factory) return fail("not_found", `No factory ${command.factory}.`);
		const hash = await applied(factory.room);
		if (!hash) return fail("invalid", `Factory ${command.factory} has no applied definition.`);
		if (!command.title.trim()) return fail("invalid", "A work item needs a title.");
		await effects.loadDefinition(hash);
		const base = await effects.targetHead(command.factory);
		return once(id, async (tx) => {
			const count = await tx.doc(FactoryDoc, factory.room);
			const itemId = `${command.factory}-${++count.items}`;
			const { id: thread } = await tx.createConversation({ ownership: { kind: "ownerless" } });
			Object.assign(await tx.doc(ItemDoc, thread), {
				id: itemId,
				factory: command.factory,
				definition: hash,
				title: command.title,
				body: command.body,
				status: "queued",
				branch: branchName(itemId, command.title),
				base,
				tries: {},
				runs: [],
				checks: [],
				controlSeq: 0,
				createdAt: stamp(),
				updatedAt: stamp(),
			} satisfies WorkItem);
			await tx.doc(ItemStateDoc, thread);
			const state = await tx.doc(DaemonDoc);
			const taskId = await tx.createTask(
				task,
				{ item: itemId, start: { phase: "prepare" } },
				{ ownership: { kind: "conversation" }, conversationId: thread },
			);
			state.items[itemId] = { factory: command.factory, thread, task: taskId };
			return { ok: true, item: itemId };
		});
	}

	async function control(id: string, command: Extract<Command, { type: "item.control" }>): Promise<CommandResult> {
		const item = await read(command.item);
		if (!item) return fail("not_found", `No work item ${command.item}.`);
		if (closed(item)) return fail("not_allowed", `${item.id} is ${item.status}.`);
		const { type } = command.control;
		if (type === "resume" && item.status !== "paused" && item.status !== "blocked") {
			return fail("not_allowed", `${item.id} is not paused or blocked.`);
		}
		const entry = (await daemon()).items[item.id]!;
		const ended = await harness.getTask(entry.task, context);
		const dead = ended?.state.status === "terminal";
		if (dead && type !== "retry" && type !== "cancel") {
			return fail("not_allowed", `${item.id} lost its task. Use /retry or /cancel.`);
		}
		const result: CommandResult = { ok: true, item: item.id };
		if (dead && type === "retry") {
			try {
				await effects.stopWorker(item);
				await effects.stopChecks(item);
			} catch (error) {
				return fail("not_allowed", error instanceof Error ? error.message : String(error));
			}
		}
		const stopped = dead && type === "retry" ? failRunning(item, stamp()) : [];
		for (const check of stopped) {
			const key = `check:${check.id}:ended`;
			await record(item.id, { v: 1, at: stamp(), key, type: "check.ended", check });
		}
		return once(id, async (tx) => {
			if (!dead) {
				// A control the task has not read yet holds its key; take the next one.
				let seq = item.controlSeq;
				const send = () => tx.signal(entry.task, Control, `c${seq}`, { control: command.control });
				let sent = await send();
				for (; sent === "duplicate"; sent = await send()) seq++;
				return sent === "delivered" ? result : fail("stale", `${item.id} has ended.`);
			}
			const doc = (await tx.doc(ItemDoc, entry.thread)) as WorkItem;
			const note = command.control.type === "retry" ? command.control.note : undefined;
			const start: ItemCheckpoint =
				type === "cancel"
					? { phase: "cleanup", outcome: "cancelled" }
					: doc.stage
						? { phase: "enter", stage: doc.stage, ...(note ? { feedback: note } : {}) }
						: { phase: "prepare" };
			saveRecords(doc, stopped);
			doc.status = "queued";
			doc.tries = {};
			delete doc.attention;
			const state = await tx.doc(DaemonDoc);
			state.items[item.id]!.task = await tx.createTask(
				task,
				{ item: item.id, start },
				{ ownership: { kind: "conversation" }, conversationId: entry.thread },
			);
			return result;
		});
	}

	async function answerGate(id: string, command: Extract<Command, { type: "gate.answer" }>): Promise<CommandResult> {
		const item = await read(command.item);
		if (!item) return fail("not_found", `No work item ${command.item}.`);
		const gate = item.attention;
		if (gate?.kind !== "gate" || gate.key !== command.key) return fail("stale", "That question is no longer open.");
		if (!gate.answers.includes(command.answer)) return fail("invalid", `Answer ${gate.answers.join(" or ")}.`);
		const { task: taskId } = (await daemon()).items[item.id]!;
		const value = { answer: command.answer, ...(command.note ? { note: command.note } : {}) };
		return once(id, async (tx) => {
			const sent = await tx.signal(taskId, GateAnswer, command.key, value);
			return sent === "delivered" ? { ok: true, item: item.id } : fail("stale", "That question was already answered.");
		});
	}

	/** Handled here and not by the task, which goes on waiting for the run. */
	async function answerPrompt(id: string, command: Extract<Command, { type: "prompt.answer" }>): Promise<CommandResult> {
		const { run: runId, key, keys } = command;
		if (keys.length === 0 || !keys.every((k) => PROMPT_KEYS.includes(k))) {
			return fail("invalid", `Keys are ${PROMPT_KEYS.join(", ")}.`);
		}
		const item = await read(command.item);
		if (!item) return fail("not_found", `No work item ${command.item}.`);
		const prompt = item.attention;
		if (prompt?.kind !== "prompt" || prompt.run !== runId || prompt.key !== key) {
			return fail("stale", "That prompt is no longer open.");
		}
		const remember = (result: CommandResult) =>
			commit(async (tx) => {
				(await tx.doc(DaemonDoc)).commands[id] = copy(result);
				return result;
			});
		// Stored before the keys are pressed, so that a repeat of the id never presses them again.
		await remember(fail("stale", "Not confirmed whether the keys were pressed. Look at the screen."));
		let pressed: boolean;
		try {
			pressed = await effects.sendKeys(item, runId, prompt.key!, keys);
		} catch (error) {
			return remember(fail("not_allowed", error instanceof Error ? error.message : String(error)));
		}
		if (!pressed) return remember(fail("stale", "That prompt is no longer on the screen. Nothing was pressed."));
		const { thread } = (await daemon()).items[item.id]!;
		const text = `Sent keys: ${keys.join(" ")}`;
		await post(thread, `keys:${id}`, { from: "daemon", text, factory: item.factory, item: item.id });
		return remember({ ok: true, item: item.id });
	}

	async function say(id: string, command: Extract<Command, { type: "room.say" }>, by: "owner" | "foreman") {
		const state = await daemon();
		const factory = state.factories[command.factory];
		if (!factory) return fail("not_found", `No factory ${command.factory}.`);
		const thread = command.item ? state.items[command.item] : undefined;
		if (command.item && thread?.factory !== command.factory) return fail("not_found", `No work item ${command.item}.`);
		const text = command.text.trim();
		if (!text) return fail("invalid", "Nothing to say.");

		const conversation = thread?.thread ?? factory.room;
		const where = { factory: command.factory, ...(command.item ? { item: command.item } : {}) };
		await post(conversation, id, { from: by, text, ...where });
		const reply = async (answer: string): Promise<CommandResult> => {
			await post(conversation, `${id}:reply`, { from: "daemon", text: answer, ...where });
			return { ok: true };
		};

		// The foreman is a later package; until then plain text in a room gets the commands.
		if (!command.item && !text.startsWith("/")) return reply(HELP);
		const parsed = parse(text, command.factory, command.item);
		if ("error" in parsed) return fail("invalid", parsed.error);
		if ("command" in parsed) return run(id, parsed.command, by);
		if ("show" in parsed) {
			if (parsed.show === "help") return reply(HELP);
			if (parsed.show === "ls") {
				const open = (await items(command.factory)).map((item) => `${item.id} ${item.status}: ${item.title}`);
				return reply(open.join("\n") || "No open work.");
			}
			const item = await read(parsed.show);
			if (!item) return fail("not_found", `No work item ${parsed.show}.`);
			const attention = item.attention?.kind === "gate" ? item.attention.prompt : item.attention?.kind;
			return reply(
				[`${item.id} ${item.status}: ${item.title}`, item.stage && `stage ${item.stage}`, attention]
					.filter(Boolean)
					.join("\n"),
			);
		}
		if ("keys" in parsed) {
			const attention = (await read(parsed.keys.item))?.attention;
			const prompt = attention?.kind === "prompt" ? attention : undefined;
			const open = { run: prompt?.run ?? "", ...(prompt?.key ? { key: prompt.key } : {}) };
			return run(id, { type: "prompt.answer", ...parsed.keys, ...open }, by);
		}
		const { item: target, answer, note } = parsed.answer;
		const attention = (await read(target))?.attention;
		if (attention?.kind !== "gate") return fail("stale", `${target} has no open question.`);
		return run(id, { type: "gate.answer", item: target, key: attention.key, answer, ...(note ? { note } : {}) }, by);
	}

	async function run(id: string, command: Command, by: "owner" | "foreman"): Promise<CommandResult> {
		const ownerOnly = ["gate.answer", "prompt.answer", "definition.apply"];
		if (by !== "owner" && ownerOnly.includes(command.type)) return fail("not_allowed", "Only the owner can do that.");
		switch (command.type) {
			case "work.create":
				return createItem(id, command);
			case "item.control":
				return control(id, command);
			case "gate.answer":
				return answerGate(id, command);
			case "room.say":
				return say(id, command, by);
			case "definition.apply":
				await applyDefinition(command.factory, command.hash);
				return { ok: true };
			case "prompt.answer":
				return answerPrompt(id, command);
		}
	}

	async function items(factory?: FactoryId, filter?: { closed?: boolean }): Promise<WorkItem[]> {
		const found: WorkItem[] = [];
		for (const [id, entry] of Object.entries((await daemon()).items)) {
			if (factory && entry.factory !== factory) continue;
			const item = (await read(id))!;
			if (filter?.closed || !closed(item)) found.push(item);
		}
		return found;
	}

	async function signal<T>(item: ItemId, send: (taskId: DaemonState["items"][string]["task"]) => Promise<T>) {
		const entry = (await daemon()).items[item];
		if (entry) await send(entry.task);
	}

	// Commands run one at a time, so what one checks still holds when it commits.
	let queue: Promise<unknown> = Promise.resolve();

	return {
		registerFactory,
		applyDefinition,
		execute(id, command, by) {
			const turn = queue.then(async () => {
				const first = (await daemon()).commands[id];
				if (first) return first as CommandResult;
				const result = await run(id, command, by);
				await commit(async (tx) => {
					(await tx.doc(DaemonDoc)).commands[id] ??= copy(result);
				});
				return result;
			});
			queue = turn.catch(() => {});
			return turn;
		},
		signalRun: (item, value) =>
			signal(item, (taskId) => harness.signal(taskId, RunDone, runKey(value.runId, value.launch), value, context)),
		signalCheck: (item, value) =>
			signal(item, (taskId) => harness.signal(taskId, CheckDone, value.id, value, context)),
		async noteWorker(id, runId, prompt) {
			const entry = (await daemon()).items[id];
			if (!entry) return;
			await commit(async (tx) => {
				const item = (await tx.doc(ItemDoc, entry.thread)) as WorkItem;
				if (item.status !== "running" || item.runs.at(-1)?.id !== runId) return;
				if (prompt) {
					const { key, kind, screen } = prompt;
					item.attention = { kind: "prompt", run: runId, key, promptKind: kind, screen };
				} else {
					delete (await tx.doc(ItemStateDoc, entry.thread)).lostLaunch;
					if (item.attention?.kind === "prompt") delete item.attention;
				}
				item.updatedAt = stamp();
			});
		},
		async factories() {
			const found = [];
			for (const [id, { room }] of Object.entries((await daemon()).factories)) {
				const hash = await applied(room);
				found.push({ id, ...(hash ? { applied: hash } : {}) });
			}
			return found;
		},
		items,
		item: read,
		async entries(where, limit) {
			const state = await daemon();
			// A factory's room also holds the entries of its items.
			const ids =
				"item" in where
					? [state.items[where.item]?.thread]
					: [
							state.factories[where.factory]?.room,
							...Object.values(state.items)
								.filter((item) => item.factory === where.factory)
								.map((item) => item.thread),
						];
			const found: RoomEntry[] = [];
			for (const id of ids) {
				if (id === undefined) continue;
				const conversation = (await harness.conversation(id, context))!;
				const page = await conversation.entries({}, limit, undefined, context);
				for (const entry of page.items) found.push(roomEntry(entry.id, entry.data as unknown as Message));
			}
			return found.sort((a, b) => a.at.localeCompare(b.at) || a.id - b.id).slice(-limit);
		},
		subscribe(listener) {
			listeners.add(listener);
			return () => void listeners.delete(listener);
		},
		resume: () => harness.resume(),
		async close() {
			detached = true;
			observation.detach();
			await queue;
			await harness.close(context);
		},
	};
}
