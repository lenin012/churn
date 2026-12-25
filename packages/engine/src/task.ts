import { isDeepStrictEqual } from "node:util";
import type { Context } from "@earendil-works/chord/context";
import { defineTask, type NextTaskState, type RunningTask, type TaskRuntime, type Tx } from "@earendil-works/pi-durable";
import type {
	CheckRecord,
	Effects,
	FactoryDefinition,
	ItemCheckpoint,
	ItemControl,
	ItemId,
	JournalEvent,
	WorkItem,
} from "@sf/contracts";
import {
	CheckDone,
	Control,
	copy,
	DaemonDoc,
	GateAnswer,
	ItemDoc,
	ItemStateDoc,
	RunDone,
	runKey,
	SlotGranted,
	type ItemState,
} from "./docs.ts";
import {
	allowedOutcomes,
	failRunning,
	implementingStage,
	latestRun,
	nextRound,
	passedOn,
	RESERVED,
	roundRecords,
	saveRecords,
	sessionId,
	setupCommands,
	statusOf,
} from "./flow.ts";
import { claimSlot, releaseSlot } from "./slots.ts";

export type Phase = ItemCheckpoint["phase"];
type Checkpoint<P extends Phase> = Extract<ItemCheckpoint, { phase: P }>;
export type TaskInput = { item: ItemId; start: ItemCheckpoint };

export interface Deps {
	effects: Effects;
	maxWorkers: number;
	now(): number;
	record(item: ItemId, event: JournalEvent): Promise<void>;
	/** Posts to the item's thread; a repeat of the request id posts nothing. */
	say(item: WorkItem, requestId: string, text: string): Promise<void>;
	beforePhase?(phase: Phase): void;
}

type Runtime = TaskRuntime<TaskInput, ItemCheckpoint, null, object>;
type Sleeping = Extract<NextTaskState<ItemCheckpoint, null>, { status: "sleeping" }>;
type CommandOf = (check: string) => { line: string; timeoutMinutes: number };
type SignalKey = NonNullable<Sleeping["signals"]>[number];

interface Ctx<C extends ItemCheckpoint = ItemCheckpoint> {
	cp: C;
	task: RunningTask<TaskInput, ItemCheckpoint, null>;
	runtime: Runtime;
	context: Context;
	item: WorkItem;
	state: ItemState;
	definition: FactoryDefinition;
	/** Set while a control is being carried out, so that a failure still consumes it. */
	handling?: boolean;
}

const DEFAULT_TIMEOUT_MINUTES = 15;
const merges = new Map<string, Promise<unknown>>();

/** Merges are serial per factory. In memory: a restart drops the lock and the phase takes it again. */
function withMergeLock<T>(factory: string, work: () => Promise<T>): Promise<T> {
	const turn = (merges.get(factory) ?? Promise.resolve()).then(work, work);
	merges.set(factory, turn.catch(() => {}));
	return turn;
}

export function defineWorkItemTask(deps: Deps) {
	const { effects } = deps;
	const stamp = () => new Date(deps.now()).toISOString();
	const event = (key: string) => ({ v: 1, at: stamp(), key }) as const;

	async function load<C extends ItemCheckpoint = ItemCheckpoint>(
		task: RunningTask<TaskInput, ItemCheckpoint, null>,
		runtime: Runtime,
		context: Context,
	): Promise<Ctx<C>> {
		const item = copy((await runtime.snapshot(ItemDoc, runtime.conversationId, context))!) as WorkItem;
		const state = copy((await runtime.snapshot(ItemStateDoc, runtime.conversationId, context))!);
		const cp = task.state.checkpoint as C;
		// The guard loads the definition, where a failure can block the item.
		return { cp, task, runtime, context, item, state, definition: undefined as unknown as FactoryDefinition };
	}

	/** Changes the documents and leaves the task where it is. */
	function change(c: Ctx, edit: (item: WorkItem, state: ItemState, tx: Tx) => void | Promise<void>) {
		return c.runtime.commit(async (tx) => {
			const item = (await tx.doc(ItemDoc, c.runtime.conversationId)) as WorkItem;
			await edit(item, await tx.doc(ItemStateDoc, c.runtime.conversationId), tx);
			item.updatedAt = stamp();
			return undefined;
		}, c.context);
	}

	async function move(c: Ctx, next: ItemCheckpoint, edit?: (item: WorkItem, state: ItemState) => void) {
		const status = statusOf(next) ?? c.item.status;
		if (status !== c.item.status) {
			const recorded = deps.record(c.item.id, {
				...event(`status:${c.item.id}:${c.state.seq}`),
				type: "item.status",
				status,
				...(c.item.stage ? { stage: c.item.stage } : {}),
				...(next.phase === "hold" ? { reason: next.reason } : {}),
			});
			// A broken journal must not keep the item from being held.
			await (next.phase === "hold" ? recorded.catch(() => {}) : recorded);
		}
		await c.runtime.commit(async (tx) => {
			const item = (await tx.doc(ItemDoc, c.runtime.conversationId)) as WorkItem;
			const state = await tx.doc(ItemStateDoc, c.runtime.conversationId);
			item.status = status;
			delete item.attention;
			if (next.phase === "hold" && next.status === "blocked") item.attention = { kind: "blocked", reason: next.reason };
			edit?.(item, state);
			state.seq++;
			item.updatedAt = stamp();
			// pi-durable faults a phase that commits an equal checkpoint; an immediate sleep runs it again.
			return isDeepStrictEqual(next, c.cp)
				? { status: "sleeping", until: deps.now(), checkpoint: next }
				: { status: "running", checkpoint: next };
		}, c.context);
	}

	const release = (c: Ctx) => change(c, (item, _state, tx) => releaseSlot(tx, item.id, deps.maxWorkers));

	function sleep(c: Ctx, keys: SignalKey[], edit?: (item: WorkItem) => void) {
		return c.runtime.commit(async (tx) => {
			const item = (await tx.doc(ItemDoc, c.runtime.conversationId)) as WorkItem;
			edit?.(item);
			return {
				status: "sleeping",
				signals: [...keys, Control.key(`c${item.controlSeq}`)],
				checkpoint: c.task.state.checkpoint,
			};
		}, c.context);
	}

	const wokeByControl = (c: Ctx) => {
		const wake = c.task.state.wake;
		return wake?.reason === "signal" && wake.signal === "sf.control" && wake.key === `c${c.item.controlSeq}`;
	};

	/**
	 * One wait: for the event, or for the owner's next control. A sleep consumes the key that woke it, and pi-durable
	 * rejects a second sleep on it, so the control that woke the task is handled before the event is looked at.
	 */
	async function wait<T>(
		c: Ctx,
		options: { keys: () => SignalKey[]; read: () => Promise<T | undefined>; then: (value: T) => Promise<void> },
	) {
		if (!wokeByControl(c)) {
			const value = await options.read();
			if (value !== undefined) return options.then(value);
		}
		const signal = await c.runtime.readSignal(Control, `c${c.item.controlSeq}`, c.context);
		if (signal?.kind === "value") return onControl(c, signal.value.control, options.keys());
		await sleep(c, options.keys());
	}

	async function onControl(c: Ctx, control: ItemControl, keys: SignalKey[]) {
		const { cp, item } = c;
		c.handling = true;
		const id = `control:${item.id}:c${item.controlSeq}`;
		const consume = (doc: WorkItem) => void doc.controlSeq++;
		const refuse = async (text: string) => {
			await deps.say(item, id, text);
			await sleep(c, keys, consume);
		};
		switch (control.type) {
			case "cancel":
				await effects.stopWorker(item);
				await release(c);
				return move(c, { phase: "cleanup", outcome: "cancelled" }, consume);
			case "pause": {
				if (cp.phase === "hold") return refuse(`Not paused: the item is already ${cp.status}.`);
				await effects.stopWorker(item);
				await release(c);
				const resumeAt: ItemCheckpoint =
					cp.phase === "awaitRun"
						? { phase: "claimSlot", stage: cp.stage, attempt: cp.attempt, launch: cp.launch + 1, message: "continue" }
						: cp.phase === "awaitGate"
							? { phase: "gate", stage: cp.stage, attempt: cp.attempt }
							: cp;
				return move(c, { phase: "hold", status: "paused", reason: "paused by the owner", resumeAt }, consume);
			}
			case "resume":
				if (cp.phase !== "hold") return refuse("Nothing to resume: the item is not paused.");
				// The hold released the slot, so a phase that needs one claims it first. `dispatch` adopts a launch it made.
				const { resumeAt } = cp;
				return move(
					c,
					resumeAt.phase === "dispatch" || resumeAt.phase === "awaitRun" ? { ...resumeAt, phase: "claimSlot" } : resumeAt,
					consume,
				);
			case "retry": {
				if (cp.phase === "awaitSetup") return refuse("Nothing to retry: setup is still running.");
				await effects.stopWorker(item);
				await effects.stopChecks(item);
				const stopped = failRunning(item, stamp());
				for (const record of stopped) {
					await deps.record(item.id, { ...event(`check:${record.id}:ended`), type: "check.ended", check: record });
				}
				await release(c);
				const next: ItemCheckpoint = item.stage
					? { phase: "enter", stage: item.stage, ...(control.note ? { feedback: control.note } : {}) }
					: { phase: "prepare" };
				return move(c, next, (doc) => {
					saveRecords(doc, stopped);
					doc.tries = {};
					consume(doc);
				});
			}
			case "steer":
				if (cp.phase !== "awaitRun") {
					return refuse("Not typed: no worker is working. Use /retry <note> to start another attempt.");
				}
				await steer(c, control.text);
				return sleep(c, keys, consume);
		}
	}

	/** Typed at most once: after a crash between typing and recording, the owner is told instead. */
	async function steer(c: Ctx, text: string) {
		const id = `message:${c.item.id}:c${c.item.controlSeq}`;
		const message = (delivery: "sending" | "sent" | "refused" | "unconfirmed") =>
			deps.record(c.item.id, {
				...event(`${id}:${delivery}`),
				type: "message",
				from: "owner",
				to: "worker",
				text,
				delivery,
			});
		if (await c.runtime.memo<boolean>(id, c.context)) {
			await message("unconfirmed");
			await deps.say(c.item, id, "Delivery not confirmed: the daemon stopped while sending the message.");
			return;
		}
		await c.runtime.memo(id, true, c.context);
		await message("sending");
		const typed = await effects.steer(c.item, text);
		await message(typed ? "sent" : "refused");
		if (!typed) await deps.say(c.item, id, "Not typed: the worker is not working. Use /retry <note>.");
	}

	async function block(
		c: Ctx,
		reason: string,
		resumeAt: ItemCheckpoint,
		edit?: (item: WorkItem, state: ItemState) => void,
	) {
		await release(c);
		await deps.say(c.item, `blocked:${c.item.id}:${c.state.seq}`, `Blocked: ${reason}`);
		await move(c, { phase: "hold", status: "blocked", reason, resumeAt }, edit);
	}

	/** An effect rejected. The item waits for the owner, and resume tries the same phase again. */
	async function blockOnError(c: Ctx, error: unknown, handling: boolean) {
		const resumeAt = c.cp.phase === "hold" ? c.cp.resumeAt : c.cp;
		if (handling || wokeByControl(c)) await change(c, (item) => void item.controlSeq++);
		await block(c, error instanceof Error ? error.message : String(error), resumeAt);
	}

	/** The records of a new round. They are committed before any of them starts, so a round belongs to one commit. */
	function newRound(item: WorkItem, round: number, checks: { check: string; required: boolean }[]): CheckRecord[] {
		return checks.map(({ check, required }) => ({
			id: `${item.id}/checks/${round}/${check}`,
			check,
			commit: item.head!,
			required,
			status: "running",
			logPath: "",
			startedAt: stamp(),
		}));
	}

	/** Starts each check of the round that is still running. A repeat starts nothing. */
	async function ensureRound(c: Ctx, round: number, command: CommandOf) {
		for (const record of roundRecords(c.item, round).filter((r) => r.status === "running")) {
			const { line, timeoutMinutes } = command(record.check);
			const { logPath } = await effects.ensureCheck({ item: c.item, id: record.id, line, timeoutMinutes });
			if (record.logPath) continue;
			record.logPath = logPath;
			await deps.record(c.item.id, { ...event(`check:${record.id}:started`), type: "check.started", check: record });
			await change(c, (item) => saveRecords(item, [record]));
		}
	}

	/** Records the results that arrived. A recorded check is never slept on again. */
	async function collect(c: Ctx, round: number): Promise<CheckRecord[]> {
		const records = roundRecords(c.item, round);
		const ended: CheckRecord[] = [];
		for (const record of records.filter((r) => r.status === "running")) {
			const signal = await c.runtime.readSignal(CheckDone, record.id, c.context);
			if (signal?.kind !== "value") continue;
			record.status = signal.value.status;
			if (signal.value.exitCode !== undefined) record.exitCode = signal.value.exitCode;
			record.endedAt = stamp();
			await deps.record(c.item.id, { ...event(`check:${record.id}:ended`), type: "check.ended", check: record });
			ended.push(record);
		}
		if (ended.length > 0) await change(c, (item) => saveRecords(item, ended));
		return records;
	}

	async function waitForRound(
		c: Ctx,
		round: number,
		command: CommandOf,
		then: (records: CheckRecord[]) => Promise<void>,
	) {
		await ensureRound(c, round, command);
		const running = () => roundRecords(c.item, round).filter((record) => record.status === "running");
		let pending = running();
		return wait(c, {
			keys: () => pending.map((record) => CheckDone.key(record.id)),
			read: async () => {
				const records = await collect(c, round);
				pending = records.filter((record) => record.status === "running");
				return pending.length === 0 ? records : undefined;
			},
			then,
		});
	}

	const phases: { [P in Phase]: (c: Ctx<Checkpoint<P>>) => Promise<void> } = {
		async prepare(c) {
			const { item } = c;
			if (!item.worktree) {
				await deps.record(item.id, { ...event(`item:${item.id}:created`), type: "item.created", title: item.title });
				await deps.say(item, `created:${item.id}`, `Created ${item.id}: ${item.title}`);
				const worktree = await effects.ensureWorktree(item);
				return move(c, { phase: "prepare" }, (doc) => {
					doc.worktree = worktree.path;
					doc.head = worktree.head;
				});
			}
			const records = newRound(
				item,
				nextRound(item, 0),
				setupCommands(c.definition).map((_line, index) => ({ check: `setup-${index + 1}`, required: true })),
			);
			await move(c, { phase: "awaitSetup", pending: records.map((r) => r.id) }, (doc) => {
				doc.checks.push(...copy(records));
			});
		},

		async awaitSetup(c) {
			const [first] = c.cp.pending;
			const finish = async (records: CheckRecord[]) => {
				const failed = records.find((record) => record.status !== "passed");
				if (failed) return block(c, `setup command ${failed.check} ${failed.status}`, { phase: "prepare" });
				await move(c, { phase: "enter", stage: c.definition.start });
			};
			if (!first) return finish([]);
			const lines = setupCommands(c.definition);
			const command = (check: string) => ({
				line: lines[Number(check.slice("setup-".length)) - 1]!,
				timeoutMinutes: DEFAULT_TIMEOUT_MINUTES,
			});
			await waitForRound(c, Number(first.split("/")[2]), command, finish);
		},

		async enter(c) {
			const { cp, item, definition } = c;
			const stage = definition.stages[cp.stage]!;
			const setFeedback = (state: ItemState) => {
				delete state.lostLaunch;
				if (cp.feedback) state.feedback = cp.feedback;
				else delete state.feedback;
			};
			if (stage.action === "merge") {
				return move(c, { phase: "integrate", stage: cp.stage, attempt: 1 }, (doc, state) => {
					doc.stage = cp.stage;
					setFeedback(state);
				});
			}
			if ((item.tries[cp.stage] ?? 0) >= stage.attempts) {
				return block(c, `stage ${cp.stage} reached its limit of ${stage.attempts} attempts`, cp);
			}
			const attempt = item.runs.filter((run) => run.stage === cp.stage).length + 1;
			await move(c, { phase: "claimSlot", stage: cp.stage, attempt, launch: 1, message: "start" }, (doc, state) => {
				doc.stage = cp.stage;
				doc.tries[cp.stage] = (doc.tries[cp.stage] ?? 0) + 1;
				doc.runs.push({
					id: `${doc.id}/${cp.stage}/${attempt}`,
					stage: cp.stage,
					attempt,
					role: stage.role,
					launch: 1,
					sessionId: sessionId(doc.id, cp.stage),
					startedAt: stamp(),
				});
				setFeedback(state);
			});
		},

		async claimSlot(c) {
			const { cp, item } = c;
			await change(c, async (doc, state, tx) => {
				const runId = latestRun(doc, cp.stage, cp.attempt).id;
				const key = state.queued === 0 ? runId : `${runId}#${state.queued}`;
				const limit = c.definition.limits.workers;
				const request = { item: doc.id, factory: doc.factory, limit, key };
				if (await claimSlot(tx, request, deps.maxWorkers)) state.queued++;
			});
			const daemon = copy((await c.runtime.snapshot(DaemonDoc, c.context))!);
			const queued = daemon.queue.find((entry) => entry.item === item.id);
			await wait(c, {
				keys: () => (queued ? [SlotGranted.key(queued.key)] : []),
				read: async () => (daemon.holders.some((entry) => entry.item === item.id) ? true : undefined),
				then: () => move(c, { ...cp, phase: "dispatch" }),
			});
		},

		async dispatch(c) {
			const { cp, item, state } = c;
			const run = latestRun(item, cp.stage, cp.attempt);
			run.launch = cp.launch;
			const started = await effects.ensureRun({
				item,
				runId: run.id,
				stage: cp.stage,
				attempt: cp.attempt,
				launch: cp.launch,
				message: cp.message,
				sessionId: run.sessionId,
				...(state.feedback ? { feedback: state.feedback } : {}),
			});
			await deps.record(item.id, {
				...event(`run:${runKey(run.id, cp.launch)}:started`),
				type: "run.started",
				run: run.id,
				launch: cp.launch,
				role: run.role,
				terminal: started.terminal.name,
				...(started.transcriptPath ? { transcriptPath: started.transcriptPath } : {}),
			});
			await move(c, { ...cp, phase: "awaitRun" }, (doc) => {
				const record = latestRun(doc, cp.stage, cp.attempt);
				record.launch = cp.launch;
				record.terminal = copy(started.terminal);
				if (started.transcriptPath) record.transcriptPath = started.transcriptPath;
			});
		},

		async awaitRun(c) {
			const { cp, item } = c;
			const runId = latestRun(item, cp.stage, cp.attempt).id;
			const key = runKey(runId, cp.launch);
			const relaunch = (message: "report" | "continue") =>
				({ ...cp, phase: "dispatch", launch: cp.launch + 1, message }) as const;
			const resumeAt = { ...cp, phase: "claimSlot", launch: cp.launch + 1, message: "continue" } as const;

			await wait(c, {
				keys: () => [RunDone.key(key)],
				read: async () => {
					const signal = await c.runtime.readSignal(RunDone, key, c.context);
					return signal?.kind === "value" ? signal.value : undefined;
				},
				then: async ({ ended }) => {
					if (ended === "reported") {
						const result = await effects.readResult(item, runId);
						if (result && allowedOutcomes(c.definition.stages[cp.stage]!).includes(result.outcome)) {
							await deps.record(item.id, { ...event(`run:${runId}:ended`), type: "run.ended", run: runId, ...result });
							return move(c, { phase: "commitWork", stage: cp.stage, attempt: cp.attempt }, (doc) => {
								const run = latestRun(doc, cp.stage, cp.attempt);
								run.result = { outcome: result.outcome, text: result.text };
								run.endedAt = stamp();
							});
						}
					}
					await effects.stopWorker(item);
					if (ended === "lost") {
						if (c.state.lostLaunch === cp.launch - 1) {
							return block(c, "the worker was lost twice in a row", resumeAt, (_item, state) => delete state.lostLaunch);
						}
						return move(c, relaunch(cp.message === "report" ? "report" : "continue"), (_doc, state) => {
							state.lostLaunch = cp.launch;
						});
					}
					if (cp.message === "report") return block(c, "the worker did not report an allowed outcome", resumeAt);
					await move(c, relaunch("report"));
				},
			});
		},

		async commitWork(c) {
			const { cp, item, definition } = c;
			await effects.stopWorker(item);
			await release(c);
			const run = latestRun(item, cp.stage, cp.attempt);
			const { outcome, text } = run.result!;
			const again: ItemCheckpoint = { phase: "enter", stage: cp.stage };
			if (RESERVED.includes(outcome)) return block(c, `${run.role} reported ${outcome}: ${text}`, again);
			if (definition.roles[run.role]!.permissions.access === "read" && (await effects.isDirty(item))) {
				return block(c, `${run.role} may only read, but left changes in ${item.worktree}`, cp);
			}
			const message = `${item.id}: ${item.title} (${cp.stage} ${cp.attempt})`;
			const { head } = await effects.commit(item, message);
			if (head !== item.head) {
				await deps.record(item.id, { ...event(`commit:${item.id}:${head}`), type: "commit", head, message });
			}
			await move(c, { phase: "startChecks", stage: cp.stage, attempt: cp.attempt, then: "gate" }, (doc) => {
				doc.head = head;
			});
		},

		async startChecks(c) {
			const { cp, item, definition } = c;
			// Before a merge every required check of the factory must have passed on the head.
			const names =
				cp.then === "integrate"
					? Object.keys(definition.checks).filter((name) => definition.checks[name]!.required)
					: definition.stages[cp.stage]!.checks;
			const missing = names.filter((name) => !passedOn(item, name, item.head!));
			if (missing.length === 0) return move(c, { phase: cp.then, stage: cp.stage, attempt: cp.attempt });
			const round = nextRound(item, 1);
			const records = newRound(
				item,
				round,
				missing.map((check) => ({ check, required: definition.checks[check]!.required })),
			);
			await move(c, { ...cp, phase: "awaitChecks", round }, (doc) => void doc.checks.push(...copy(records)));
		},

		async awaitChecks(c) {
			const { cp, item, definition } = c;
			const command = (check: string) => {
				const { run, timeoutMinutes } = definition.checks[check]!;
				return { line: run, timeoutMinutes };
			};
			await waitForRound(c, cp.round, command, async (records) => {
				const failed = records.filter((record) => record.required && record.status !== "passed");
				if (failed.length === 0) return move(c, { phase: cp.then, stage: cp.stage, attempt: cp.attempt });
				const reports: string[] = [];
				for (const record of failed) {
					const exit = record.exitCode === undefined ? "" : ` (exit ${record.exitCode})`;
					reports.push(`Check ${record.check} ${record.status}${exit}.\n\n${await effects.checkTail(item, record.id, 200)}`);
				}
				const stage = cp.then === "integrate" ? implementingStage(item, definition) : cp.stage;
				await move(c, { phase: "enter", stage, feedback: reports.join("\n\n") });
			});
		},

		async gate(c) {
			const { cp, item, definition } = c;
			const { gate } = definition.stages[cp.stage]!;
			const { outcome } = latestRun(item, cp.stage, cp.attempt).result!;
			if (!gate?.openOn.includes(outcome)) return move(c, { ...cp, phase: "route", outcome });
			const key = `${cp.stage}/${cp.attempt}/${gate.name}`;
			const protectedPaths = await effects.protectedChanges(item);
			await deps.record(item.id, {
				...event(`gate:${key}:opened`),
				type: "gate.opened",
				gate: gate.name,
				prompt: gate.prompt,
				protectedPaths,
			});
			await deps.say(item, `gate:${key}`, `${gate.prompt} (${gate.answers.join(" or ")})`);
			await move(c, { ...cp, phase: "awaitGate", key }, (doc) => {
				doc.attention = {
					kind: "gate",
					key,
					stage: cp.stage,
					gate: gate.name,
					prompt: gate.prompt,
					answers: [...gate.answers],
					commit: doc.head!,
					protectedPaths,
				};
			});
		},

		async awaitGate(c) {
			const { cp, item, definition } = c;
			await wait(c, {
				keys: () => [GateAnswer.key(cp.key)],
				read: async () => {
					const signal = await c.runtime.readSignal(GateAnswer, cp.key, c.context);
					return signal?.kind === "value" ? signal.value : undefined;
				},
				then: async ({ answer, note }) => {
					await deps.record(item.id, {
						...event(`gate:${cp.key}:answered`),
						type: "gate.answered",
						gate: definition.stages[cp.stage]!.gate!.name,
						answer,
						...(note ? { note } : {}),
					});
					const route = { phase: "route", stage: cp.stage, attempt: cp.attempt, outcome: answer } as const;
					await move(c, note ? { ...route, note } : route, (doc) => void (doc.tries = {}));
				},
			});
		},

		async route(c) {
			const { cp, item, definition } = c;
			const edge = definition.stages[cp.stage]!.to.find((e) => e.outcomes.includes(cp.outcome));
			if (!edge) return block(c, `stage ${cp.stage} has no edge for "${cp.outcome}"`, cp);
			if (edge.to === "end") return move(c, { phase: "cleanup", outcome: "done" });
			const ranBefore = item.runs.some((run) => run.stage === edge.to);
			const feedback = cp.note ?? (ranBefore ? latestRun(item, cp.stage, cp.attempt)?.result?.text : undefined);
			await move(c, { phase: "enter", stage: edge.to, ...(feedback ? { feedback } : {}) });
		},

		async integrate(c) {
			const { cp, item, definition } = c;
			await withMergeLock(item.factory, async () => {
				const rebased = await effects.rebase(item);
				if (rebased.status === "conflict") {
					const feedback = `Rebasing onto ${definition.merge.target} conflicted in:\n${rebased.files.join("\n")}`;
					return move(c, { phase: "enter", stage: implementingStage(item, definition), feedback });
				}
				const check = { phase: "startChecks", stage: cp.stage, attempt: cp.attempt, then: "integrate" } as const;
				const unchecked = Object.entries(definition.checks).some(
					([name, spec]) => spec.required && !passedOn(item, name, rebased.head),
				);
				if (unchecked) return move(c, check, (doc) => void (doc.head = rebased.head));
				const merged = await effects.merge(item, `${item.title} (${item.id})`);
				if (merged.status === "failed") return block(c, merged.message, cp);
				// Through startChecks, which rebases and checks again only what the new head lacks.
				if (merged.status === "target_moved") return move(c, check);
				await deps.record(item.id, {
					...event(`merged:${item.id}`),
					type: "merged",
					target: definition.merge.target,
					commit: merged.targetHead,
				});
				await move(c, { phase: "route", stage: cp.stage, attempt: cp.attempt, outcome: "done" }, (doc) => {
					doc.mergedAs = merged.targetHead;
				});
			});
		},

		async cleanup(c) {
			const { cp, item } = c;
			await release(c);
			await effects.cleanup(item);
			if (cp.outcome === "cancelled") {
				const kept = item.worktree ? ` Its worktree ${item.worktree} is kept.` : "";
				await deps.say(item, `cancelled:${item.id}`, `Cancelled. Branch ${item.branch} is kept.${kept}`);
			} else {
				await deps.say(item, `done:${item.id}`, "Done.");
			}
			await deps.record(item.id, { ...event(`status:${item.id}:${c.state.seq}`), type: "item.status", status: cp.outcome });
			await c.runtime.commit(async (tx) => {
				const doc = (await tx.doc(ItemDoc, c.runtime.conversationId)) as WorkItem;
				doc.status = cp.outcome;
				delete doc.attention;
				doc.updatedAt = stamp();
				return { status: "terminal", outcome: { status: "completed", result: null } };
			}, c.context);
		},

		async hold(c) {
			await wait<never>(c, { keys: () => [], read: async () => undefined, then: async () => {} });
		},
	};

	function guard<P extends Phase>(name: P) {
		return async (task: RunningTask<TaskInput, ItemCheckpoint, null>, runtime: Runtime, context: Context) => {
			deps.beforePhase?.(name);
			const c = await load<Checkpoint<P>>(task, runtime, context);
			try {
				// Neither needs it, and a definition that cannot be loaded must not stop a cancel.
				if (name !== "hold" && name !== "cleanup") c.definition = await effects.loadDefinition(c.item.definition);
				await (phases[name] as (c: Ctx<Checkpoint<P>>) => Promise<void>)(c);
			} catch (error) {
				// Closing or aborting: the phase runs again later.
				if (runtime.signal.aborted) throw error;
				await blockOnError(await load(task, runtime, context), error, c.handling ?? false);
			}
		};
	}
	return defineTask<TaskInput, ItemCheckpoint, null>({
		name: "sf.work-item",
		version: 1,
		initial: (input) => input.start,
		phases: Object.fromEntries((Object.keys(phases) as Phase[]).map((name) => [name, guard(name)])) as Record<
			Phase,
			ReturnType<typeof guard>
		>,
		abort: (_task, runtime, context) =>
			runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
	});
}

export type WorkItemTask = ReturnType<typeof defineWorkItemTask>;
