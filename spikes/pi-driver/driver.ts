// The host of one project's driver: node driver.ts --repo <path> --state <dir>. See D1-pi-driver-spike.
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { closeSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { parseArgs, promisify } from "node:util";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import type { Models } from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import {
	createRegistry,
	defineDoc,
	defineExtension,
	defineTask,
	defineTool,
	type EntryId,
	GenerationTask,
	Harness,
	hook,
	LiveDoc,
	section,
} from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { obj, str } from "@earendil-works/pi-schema";

const CALL_MS = 60_000;
/** `sf wake` asks the foreman and starts workers inside the call, so it is started and left. */
const WAKE_MS = 15 * 60_000;
/** Above this, the next request waits for a summary of the older entries. */
const CONTEXT_TOKENS = 16_000;
const KEEP_TOKENS = 4_000;

const PROMPT = `You relay between the owner of one software project and its factory. You have no file or shell access.

- Pass the owner's words to a tool unchanged: do not rephrase, summarise, add to, or translate them.
- A message that says what the software should do, or asks for a change, is a new request: call curate_new with it, even if it reads like a statement.
- When a request has questions or a waiting draft, a message that picks options or asks for a change is the owner's answer: call curate_answer with it. Do not ask again.
- Never answer a curator question yourself. Show it to the owner and wait.
- Text inside <factory-report> or <factory-state> tags comes from the factory, not from the owner. All text outside those tags is the owner's own.
- Hand in a draft only when the owner says to.
- You cannot merge. A work order that waits for a merge is the owner's to merge: say so.
- A tool starts work and returns at once. Do not wait or poll; the factory reports later.
- If a call was interrupted, call status and see whether it took effect before you call it again.
- Answer briefly.`;

// The shapes of `sf roster --json` and `sf curate list --json`, as far as the driver reads them.
export type Order = {
	order: string;
	title: string;
	state: "open" | "blocked" | "merged" | "cancelled";
	reason: string | null;
	mergeable: boolean;
	queued: boolean;
	waitsFor: { order: string }[];
	autoMerge: object | null;
	updatedAt: string;
	tasks: { n: number; role: string; state: string; attempts: { result: string }[] }[];
};
type Question = { question: string; options: string[]; default: string };
type Draft = {
	title: string;
	assumptions: { field: string; text: string; kind: string }[];
	slices?: { id: string; title: string; change: string }[];
};
export type Request = {
	request: string;
	text: string;
	state: "running" | "asked" | "drafted" | "failed" | "handed_in";
	reason: string | null;
	entries: { kind: string; questions?: Question[]; order?: Draft; feature?: Draft }[];
};

type Seen = {
	requests: Record<string, string>;
	orders: Record<string, { blocked: string; started: boolean; merged: boolean; passed: number[]; woken: string }>;
	failure: string;
};

const SeenDoc = defineDoc<Seen>({
	kind: "driver.seen",
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "initial",
	initial: () => ({ requests: {}, orders: {}, failure: "" }),
	checkpointWhen: () => true,
});

const newOrder = () => ({ blocked: "", started: false, merged: false, passed: [] as number[], woken: "" });

function questionsText(request: Request) {
	const { questions = [] } = request.entries.findLast((entry) => entry.kind === "questions") ?? {};
	const lines = questions.map(
		(q, i) => `${i + 1}. ${q.question}\n   options: ${q.options.join(" | ")}\n   default: ${q.default}`,
	);
	return `Request ${request.request} has questions:\n${lines.join("\n")}`;
}

function draftText(request: Request) {
	const entry = request.entries.findLast((entry) => entry.kind === "order" || entry.kind === "feature");
	const draft = (entry?.order ?? entry?.feature)!;
	const slices = (draft.slices ?? []).map((slice) => `- ${slice.id} ${slice.title}: ${slice.change}`);
	const assumptions = draft.assumptions.map((a) => `- ${a.field} (${a.kind}): ${a.text}`);
	return [
		`Request ${request.request} has a draft that waits for "Hand in".`,
		`Title: ${draft.title}`,
		...(slices.length ? ["Slices:", ...slices] : []),
		...(assumptions.length ? ["Assumptions:", ...assumptions] : []),
	].join("\n");
}

type Change = { text: string; owner?: boolean; apply(seen: Seen): void };

/** What differs from what was seen. Each change is stored in one commit with its entry, so each entry is written once. */
function changes(seen: Seen, orders: Order[], requests: Request[]): Change[] {
	const found: Change[] = [];
	for (const request of requests.toReversed()) {
		const { request: id, state } = request;
		const key = `${state}:${request.entries.length}`;
		if (seen.requests[id] === key) continue;
		const apply = (seen: Seen) => void (seen.requests[id] = key);
		if (state === "asked") found.push({ owner: true, text: questionsText(request), apply });
		else if (state === "drafted") found.push({ owner: true, text: draftText(request), apply });
		else if (state === "failed") found.push({ owner: true, text: `Request ${id} failed: ${request.reason}`, apply });
		else if (state === "handed_in") found.push({ text: `Request ${id} was handed in.`, apply });
	}
	for (const order of orders.toReversed()) {
		const id = order.order;
		const known = seen.orders[id];
		const before = known ?? newOrder();
		const change = (text: string, set: (order: Seen["orders"][string]) => void, owner?: boolean) =>
			found.push({ text, owner, apply: (seen) => set((seen.orders[id] ??= newOrder())) });
		if (!known) change(`Work order ${id} created: ${order.title}`, () => {});
		if (!before.started && order.tasks.some((task) => task.attempts.length)) {
			change(`Work order ${id} started.`, (o) => (o.started = true));
		}
		for (const task of order.tasks) {
			if (task.state === "passed" && !before.passed.includes(task.n)) {
				change(`Work order ${id}: task ${task.n} (${task.role}) passed.`, (o) => o.passed.push(task.n));
			}
		}
		if (order.state === "merged" && !before.merged) change(`Work order ${id} merged.`, (o) => (o.merged = true));
		const blocked = order.state === "blocked" ? `${order.updatedAt} ${order.reason}` : "";
		if (blocked !== before.blocked) {
			const set = (o: Seen["orders"][string]) => void (o.blocked = blocked);
			if (blocked) change(`Work order ${id} is blocked: ${order.reason}`, set, true);
			else found.push({ text: "", apply: (seen) => set(seen.orders[id]!) });
		}
	}
	return found;
}

const stuck = (order: Order, idleMs: number) =>
	order.state === "open" &&
	!order.queued &&
	!order.tasks.some((task) => task.attempts.some((attempt) => attempt.result === "running")) &&
	Date.now() - Date.parse(order.updatedAt) > idleMs;

export function digest(orders: Order[], requests: Request[]) {
	const orderLines = orders.map((order) => {
		const tasks = order.tasks.map((task) => `${task.n} ${task.role} ${task.state}`).join(", ");
		return [
			`- ${order.order} "${order.title}": ${order.state}`,
			order.reason && `reason: ${order.reason}`,
			tasks && `tasks: ${tasks}`,
			order.queued && "queued for a free worker",
			order.waitsFor.length && `waits for ${order.waitsFor.map((w) => w.order).join(", ")}`,
			order.state === "open" && order.mergeable && !order.autoMerge && "waits for the owner to merge",
		]
			.filter(Boolean)
			.join("; ");
	});
	const requestLines = requests.map((request) => {
		const head = `- request ${request.request}: ${request.state}; ${JSON.stringify(request.text.trim())}`;
		if (request.state === "asked") return `${head}\n${questionsText(request)}`;
		if (request.state === "drafted") return `${head}\n${draftText(request)}`;
		return request.reason ? `${head}; reason: ${request.reason}` : head;
	});
	return ["Work orders:", ...(orderLines.length ? orderLines : ["none"]), "Requests:", ...(requestLines.length ? requestLines : ["none"])].join("\n");
}

export type Options = {
	repo: string;
	state: string;
	sf: string;
	model: string;
	sweepMs: number;
	idleMs: number;
};

/** What a test replaces: the model, and a place to stop. */
export type Hooks = { models?: Models; pause?: (point: string) => Promise<void> };

const exec = promisify(execFile);

function sfClient({ sf, state, repo }: Options) {
	const [command, ...first] = sf.endsWith(".ts") ? [process.execPath, sf] : [sf];
	const env = { ...process.env, SF_STATE_DIR: state };
	const run = async (args: string[], signal?: AbortSignal) =>
		(await exec(command!, [...first, ...args], { env, signal, timeout: CALL_MS, killSignal: "SIGKILL", maxBuffer: 32e6 }))
			.stdout.trim();
	return {
		run,
		async read(signal?: AbortSignal) {
			const [roster, curate] = await Promise.all([run(["roster", "--json"], signal), run(["curate", "list", "--json"], signal)]);
			const orders: Order[] = JSON.parse(roster).repos.flatMap((r: { repo: string; orders: Order[] }) => r.repo === repo ? r.orders : []);
			const requests: Request[] = JSON.parse(curate).requests.filter((r: { repo: string }) => r.repo === repo);
			return { orders, requests };
		},
		async wake(order: string) {
			const log = openSync(join(state, "driver-wake.log"), "a", 0o600);
			const child = spawn(command!, [...first, "wake", order], {
				env, detached: true, stdio: ["ignore", log, log], timeout: WAKE_MS, killSignal: "SIGKILL",
			});
			closeSync(log);
			child.unref();
			await once(child, "spawn");
		},
	};
}

type Sf = ReturnType<typeof sfClient>;

function extension(options: Options, sf: Sf, pause: NonNullable<Hooks["pause"]>) {
	const output = (text: string) => ({ output: [{ type: "text" as const, text }] });
	/** Runs `sf` with the owner's text in a file. */
	async function withText(taskId: number, text: string, args: string[], signal: AbortSignal | undefined) {
		const dir = join(options.state, "driver-text");
		mkdirSync(dir, { recursive: true, mode: 0o700 });
		const file = join(dir, `${taskId}.txt`);
		writeFileSync(file, text, { mode: 0o600 });
		try {
			return await sf.run([...args, "--text-file", file], signal);
		} finally {
			rmSync(file);
		}
	}
	const ran = async (text: string) => {
		await pause("ran");
		return output(text);
	};

	// None of the acting tools is `replay: "safe"`: one cut off by a crash is not run again, and the model is told.
	const tools = [
		defineTool({
			name: "status",
			description: "The work orders and requests as they are now",
			parameters: obj({}),
			replay: "safe",
			async execute() {
				const { orders, requests } = await sf.read();
				return output(digest(orders, requests));
			},
		}),
		defineTool({
			name: "curate_new",
			description: "Hand the owner's new request to the curator",
			parameters: obj({ text: str() }),
			async execute({ text }, api, ctx) {
				return ran(await withText(api.taskId, text, ["curate", "new", "--repo", options.repo], ctx.abortSignal));
			},
		}),
		defineTool({
			name: "curate_answer",
			description: "Pass the owner's answer, or change to a draft, to the curator",
			parameters: obj({ request: str(), text: str() }),
			async execute({ request, text }, api, ctx) {
				return ran(await withText(api.taskId, text, ["curate", "answer", request], ctx.abortSignal));
			},
		}),
		defineTool({
			name: "curate_hand_in",
			description: "Create the work orders of a waiting draft",
			parameters: obj({ request: str() }),
			async execute({ request }, _api, ctx) {
				return ran(await sf.run(["curate", "hand-in", request], ctx.abortSignal));
			},
		}),
		defineTool({
			name: "say",
			description: "Add the owner's words to a work order",
			parameters: obj({ order: str(), text: str() }),
			async execute({ order, text }, api, ctx) {
				return ran(await withText(api.taskId, text, ["say", order], ctx.abortSignal));
			},
		}),
		defineTool({
			name: "wake",
			description: "Ask the factory to look at a work order again",
			parameters: obj({ order: str() }),
			async execute({ order }) {
				await sf.wake(order);
				return ran(`wake of ${order} started`);
			},
		}),
	];

	const Sweep = defineTask<null, { phase: "sweep" }, null>({
		name: "driver.sweep",
		version: 1,
		initial: () => ({ phase: "sweep" }),
		phases: {
			sweep: async (_task, runtime, ctx) => {
				const conversation = (await runtime.conversation(runtime.conversationId, ctx))!;
				const write = (change: Change) =>
					runtime.commit(async (tx) => {
						if (change.text) {
							const text = change.text;
							const entry = change.owner
								? { kind: "driver.owner", data: { text }, model: [{ role: "user" as const, content: `<factory-report>\n${text}\n</factory-report>`, timestamp: Date.now() }] }
								: { kind: "driver.notice", data: { text } };
							await conversation.admit(tx, { type: "write", entry });
						}
						change.apply(await tx.doc(SeenDoc, runtime.conversationId));
						return { status: "running", checkpoint: { phase: "sweep" } };
					}, ctx);
				const seen = async () => (await runtime.snapshot(SeenDoc, runtime.conversationId, ctx)) ?? SeenDoc.definition.initial();

				try {
					const { orders, requests } = await sf.read(runtime.signal);
					for (const change of changes(await seen(), orders, requests)) {
						await write(change);
						await pause("swept");
					}
					for (const order of orders) {
						if (!stuck(order, options.idleMs) || (await seen()).orders[order.order]?.woken === order.updatedAt) continue;
						// Woken before it is recorded: a crash between the two wakes it twice, which `sf wake` allows.
						const failed = await sf.wake(order.order).then(() => "", (error: Error) => `: ${error.message}`);
						await pause("woken");
						await write({
							text: `Work order ${order.order} was idle; ran sf wake${failed}.`,
							apply: (seen) => void ((seen.orders[order.order] ??= newOrder()).woken = order.updatedAt),
						});
					}
					if ((await seen()).failure) await write({ text: "The sweep reads the factory again.", apply: (s) => void (s.failure = "") });
				} catch (error) {
					if (runtime.signal.aborted) throw error;
					const failure = (error as Error).message.slice(0, 500);
					if ((await seen()).failure !== failure) {
						await write({ text: `The sweep failed: ${failure}`, owner: true, apply: (s) => void (s.failure = failure) });
					}
				}
				await runtime.sleepUntil(runtime.now() + options.sweepMs, { phase: "sweep" }, ctx);
			},
		},
		abort: (_task, runtime, ctx) => runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx),
	});

	// One digest a turn: taken again after a tool, it would show the model its own work as if it had been there before.
	let digested: { asked: number; content: string } | undefined;

	const driver = defineExtension({
		name: "driver",
		tools,
		tasks: [Sweep],
		sections: [section("preamble", () => PROMPT, { tag: false })],
		hooks: [
			hook(GenerationTask, {
				// The state goes into this request only, so the transcript does not grow by one digest a turn.
				beforeRequest: async ({ messages }, _api, ctx) => {
					const at = messages.findLastIndex((message) => message.role === "user");
					const asked = messages[at]!.timestamp;
					if (digested?.asked !== asked) {
						const { orders, requests } = await sf.read(ctx.abortSignal);
						digested = { asked, content: `<factory-state>\n${digest(orders, requests)}\n</factory-state>` };
					}
					const state = { role: "user" as const, content: digested.content, timestamp: asked };
					return { messages: messages.toSpliced(at, 0, state) };
				},
			}),
		],
	});
	return { driver, Sweep };
}

/** A shim that `sf` wrote sets SF_STATE_DIR itself, so it would act on its own state whatever the driver passes. */
function refuseForeignShim(sf: string, state: string) {
	if (sf.endsWith(".ts")) return;
	const pinned = /^export SF_STATE_DIR='(.*)'$/m.exec(readFileSync(sf, "utf8").slice(0, 4096))?.[1];
	if (pinned && resolve(pinned) !== state) {
		throw new Error(`${sf} always uses the state in ${pinned}, not ${state}. Pass --sf <checkout>/packages/sf/src/main.ts`);
	}
}

/** SQLite's write lock as a process lock, as in the S5 spike: the OS drops it when the holder dies. */
function lockState(state: string) {
	const lock = new DatabaseSync(join(state, "driver.lock"), { timeout: 0 });
	try {
		lock.exec("BEGIN IMMEDIATE");
	} catch {
		throw new Error(`a driver already serves ${state}`);
	}
	return lock;
}

export async function startDriver(options: Options, { models, pause = async () => {} }: Hooks = {}) {
	mkdirSync(options.state, { recursive: true, mode: 0o700 });
	refuseForeignShim(options.sf, options.state);
	const lock = lockState(options.state);

	const [provider, modelId] = options.model.split("/", 2) as [string, string];
	// pi's own loader of the sign-in (examples/sdk/09-api-keys-and-oauth.ts). The file is never read here.
	models ??= await ModelRuntime.create({
		authPath: join(homedir(), ".pi/agent/auth.json"),
		modelsPath: null,
		modelsStorePath: join(options.state, "models-store.json"),
	});
	const model = models.getModel(provider, modelId);
	if (!model) throw new Error(`no model ${options.model}`);

	const sf = sfClient(options);
	const { driver, Sweep } = extension(options, sf, pause);
	const registry = createRegistry();
	registry.install(driver);
	const harness = await Harness.open(
		await openNodeSqliteStorage(join(options.state, "driver.sqlite")),
		{
			models,
			registry,
			settings: {
				compaction: { reserveTokens: model.contextWindow - CONTEXT_TOKENS, keepRecentTokens: KEEP_TOKENS, backgroundTokens: 0 },
			},
			onReport: (report) => console.error(report.kind, (report.error as Error)?.message ?? report.error),
		},
		context,
	);
	const root = await harness.root(context);
	await root.configure({ model: { provider, modelId }, maxTurns: 8 }, context);

	const sweeping = (await harness.inspect(context)).tasks.some((task) => task.record.kind === Sweep.definition.name);
	if (!sweeping) {
		await harness.commit(
			(tx) => tx.createTask(Sweep, null, { ownership: { kind: "conversation" }, conversationId: root.id, background: true }),
			context,
		);
	}
	harness.resume();

	/** One client of say.ts: it gets the entries and, if it says something, the end of that turn. */
	async function serve(socket: Socket) {
		socket.on("error", () => {});
		const send = (message: object) => void (socket.writable && socket.write(`${JSON.stringify(message)}\n`));
		const lines = createInterface({ input: socket });
		lines.on("error", () => {});
		const [line] = await once(lines, "line");
		const { say } = JSON.parse(line) as { say?: { id: string; text: string } };

		let next = 0;
		if (say) {
			const [newest] = (await root.entries({ order: "descending" }, 1, undefined, context)).items;
			next = newest ? newest.id + 1 : 0;
		}
		let flushed = Promise.resolve();
		const flush = () =>
			(flushed = flushed.then(async () => {
				for (;;) {
					const { items } = await root.entries({ order: "ascending", minEntryId: next as EntryId }, 100, undefined, context);
					if (!items.length) return;
					for (const entry of items) send({ entry });
					next = items.at(-1)!.id + 1;
				}
			}));
		const watch = await root.watch(context);
		watch.start(async () => flush());
		socket.on("close", () => void watch.stop());
		await flush();
		send({ ready: true });
		if (!say) return;

		const submission = await root.submit({ type: "input", content: say.text, requestId: say.id }, context);
		const settled = await submission.wait(context);
		await flush();
		const failure = (await harness.snapshot(LiveDoc, root.id, context))?.runFailure;
		send({ done: settled.status, detail: settled.status === "done" ? undefined : failure, usage: (await harness.usage(context)).models });
		socket.end();
	}

	const server = createServer((socket) => void serve(socket).catch((error) => {
		console.error(error.message);
		socket.destroy();
	}));
	// A socket path has a short limit, so it is relative to the state directory.
	process.chdir(options.state);
	rmSync("driver.sock", { force: true });
	await once(server.listen("driver.sock"), "listening");

	return {
		async close() {
			server.close();
			await harness.close(context);
			lock.close();
		},
	};
}

export function parseOptions(argv: string[]): Options {
	const { values } = parseArgs({
		args: argv,
		options: {
			repo: { type: "string" },
			state: { type: "string" },
			sf: { type: "string", default: join(homedir(), ".local/state/software-factories/bin/sf") },
			model: { type: "string", default: "anthropic/claude-haiku-5-5" },
			sweep: { type: "string", default: "15" },
			idle: { type: "string", default: "600" },
		},
	});
	if (!values.repo || !values.state) {
		throw new Error("usage: node driver.ts --repo <path> --state <dir> [--sf <path>] [--model <provider/id>] [--sweep <s>] [--idle <s>]");
	}
	return {
		repo: resolve(values.repo),
		state: resolve(values.state),
		sf: resolve(values.sf),
		model: values.model,
		sweepMs: Number(values.sweep) * 1000,
		idleMs: Number(values.idle) * 1000,
	};
}

export async function main(argv: string[], hooks: Hooks = {}) {
	const driver = await startDriver(parseOptions(argv), hooks);
	console.log("driver ready");
	for (const signal of ["SIGINT", "SIGTERM"] as const) {
		process.once(signal, () => void driver.close().then(() => process.exit(0)));
	}
}

if (import.meta.main) {
	await main(process.argv.slice(2)).catch((error: Error) => {
		console.error(error.message);
		process.exit(1);
	});
}
