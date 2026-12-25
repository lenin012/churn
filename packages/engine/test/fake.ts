import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { Effects, Engine, FactoryDefinition, JournalEvent, Role, RunRequest, Stage, WorkItem } from "@sf/contracts";
import { openEngine, type EngineOptions } from "../src/index.ts";

const role = (name: string, access: "read" | "write"): Role => ({
	name,
	kind: "custom",
	instructions: "",
	harness: { type: "stub", model: "none" },
	guidance: [],
	secrets: [],
	permissions: { access, unlisted: "deny", allow: [], deny: [] },
	mcpServers: {},
	skills: [],
	setupCommands: ["npm ci"],
});

const stage = (name: string, role: string, to: Stage["to"], more: Partial<Stage> = {}): Stage => ({
	name,
	action: "work",
	role,
	prompt: name,
	checks: [],
	attempts: 3,
	to,
	...more,
});

/** The factory of PLAN.md section 3. */
export function exampleDefinition(): FactoryDefinition {
	return {
		id: "sf",
		name: "software-factories",
		account: "personal",
		repository: { owner: "SocialSystemsLabs", name: "software-factories" },
		merge: { policy: "manual", target: "main" },
		limits: { workers: 3, attempts: 3 },
		protectedPaths: [".factory/**"],
		checks: {
			typecheck: { run: "npm run typecheck", timeoutMinutes: 5, required: true },
			test: { run: "npm test", timeoutMinutes: 15, required: true },
		},
		roles: {
			foreman: role("foreman", "read"),
			planner: role("planner", "read"),
			implementer: role("implementer", "write"),
			reviewer: role("reviewer", "read"),
		},
		foreman: "foreman",
		start: "plan",
		stages: {
			plan: stage("plan", "planner", [{ to: "implement", outcomes: ["done"] }]),
			implement: stage("implement", "implementer", [{ to: "review", outcomes: ["done"] }], {
				checks: ["typecheck", "test"],
			}),
			review: stage(
				"review",
				"reviewer",
				[
					{ to: "implement", outcomes: ["changes_requested", "revise"] },
					{ to: "merge", outcomes: ["merge"] },
				],
				{
					gate: { name: "merge_approval", openOn: ["approve"], prompt: "Merge into main?", answers: ["merge", "revise"] },
				},
			),
			merge: stage("merge", "foreman", [{ to: "end", outcomes: ["done"] }], { action: "merge" }),
		},
		suites: {},
	};
}

interface FakeState {
	calls: string[];
	/** What was started, by the id it was started under. */
	started: Record<string, true>;
	results: Record<string, { outcome: string; text: string }>;
	dirty: Record<string, boolean>;
	/** Changes a read role left, per item: what `isDirty` reports. */
	loose: Record<string, boolean>;
	/** What the next `sendKeys` calls return. */
	pressed: boolean[];
	commits: number;
	journal: Record<string, JournalEvent>;
	failures: { effect: string; skip: number; message: string }[];
	outcomes: Record<string, string[]>; // per stage, consumed in order
	checks: Record<string, ("passed" | "failed" | "timed_out")[]>;
	rebases: ({ status: "conflict"; files: string[] } | { status: "rebased"; head: string })[];
	merges: ({ status: "target_moved" } | { status: "failed"; message: string })[];
	requests: Omit<RunRequest, "item">[];
}

export type Fake = ReturnType<typeof createFake>;

export function createFake(options: { file?: string; hook?: (when: "during" | "after", effect: string) => void } = {}) {
	const state: FakeState =
		options.file && existsSync(options.file)
			? JSON.parse(readFileSync(options.file, "utf8"))
			: {
					calls: [],
					started: {},
					results: {},
					dirty: {},
					loose: {},
					pressed: [],
					commits: 0,
					journal: {},
					failures: [],
					outcomes: {},
					checks: {},
					rebases: [],
					merges: [],
					requests: [],
				};
	const definition = exampleDefinition();
	const save = () => options.file && writeFileSync(options.file, JSON.stringify(state));

	async function effect<T>(name: string, id: string, work: () => T): Promise<T> {
		state.calls.push(id ? `${name} ${id}` : name);
		const failure = state.failures.find((f) => f.effect === name);
		if (failure && failure.skip-- <= 0) {
			state.failures.splice(state.failures.indexOf(failure), 1);
			save();
			throw new Error(failure.message);
		}
		options.hook?.("during", name);
		const result = work();
		save();
		options.hook?.("after", name);
		return result;
	}
	const start = (id: string) => void (state.started[id] = true);

	const effects: Effects = {
		loadDefinition: () => effect("loadDefinition", "", () => definition),
		targetHead: () => effect("targetHead", "", () => "base"),
		ensureWorktree: (item) =>
			effect("ensureWorktree", item.id, () => {
				assert.equal(item.worktree, undefined, "ensureWorktree would remove a finished worktree");
				start(`worktree ${item.id}`);
				return { branch: item.branch, path: `/wt/${item.id}`, head: item.base, dirty: false };
			}),
		ensureRun: ({ item: _item, ...request }) =>
			effect("ensureRun", `${request.runId}#${request.launch}`, () => {
				const id = `run ${request.runId}#${request.launch}`;
				if (!state.started[id]) state.requests.push(request);
				start(id);
				return { terminal: { name: `${request.runId}-${request.launch}`, address: "a" } };
			}),
		steer: (item, text) => effect("steer", `${item.id} ${text}`, () => true),
		stopWorker: (item) => effect("stopWorker", item.id, () => {}),
		readResult: (_item, runId) => effect("readResult", runId, () => state.results[runId]),
		sendKeys: (item, _run, key, keys) =>
			effect("sendKeys", `${item.id} ${key} ${keys.join(" ")}`, () => state.pressed.shift() ?? true),
		stopChecks: (item) => effect("stopChecks", item.id, () => {}),
		isDirty: (item) => effect("isDirty", item.id, () => state.loose[item.id] ?? false),
		ensureCheck: (request) =>
			effect("ensureCheck", request.id, () => {
				start(`check ${request.id}`);
				return { logPath: `/logs/${request.id}.log` };
			}),
		checkTail: (_item, id) => effect("checkTail", id, () => `tail of ${id}`),
		commit: (item) =>
			effect("commit", item.id, () => {
				if (state.dirty[item.id]) {
					state.dirty[item.id] = false;
					start(`commit ${item.id} ${++state.commits}`);
					return { head: `c${state.commits}` };
				}
				return { head: state.commits && state.started[`commit ${item.id} ${state.commits}`] ? `c${state.commits}` : item.head! };
			}),
		protectedChanges: () => effect("protectedChanges", "", () => []),
		rebase: (item) =>
			effect("rebase", item.id, () => state.rebases.shift() ?? { status: "unchanged" as const, head: item.head! }),
		merge: (item) =>
			effect("merge", item.id, () => {
				const refused = state.merges.shift();
				if (refused) return refused;
				start(`merge ${item.id}`);
				return { status: "merged" as const, targetHead: `merged-${item.id}` };
			}),
		cleanup: (item) => effect("cleanup", item.id, () => {}),
		record: (_item, event) => effect("record", event.key, () => void (state.journal[event.key] ??= event)),
	};

	return {
		state,
		effects,
		definition,
		save,
		fail(name: string, message = `${name} broke`, skip = 0) {
			state.failures.push({ effect: name, skip, message });
		},
		called: (name: string) => state.calls.filter((call) => call === name || call.startsWith(`${name} `)),
	};
}

export const tempDir = () => mkdtempSync(join(tmpdir(), "sf-engine-"));

export async function open(fake: Fake = createFake(), options: Partial<EngineOptions> = {}, file?: string) {
	const engine = await openEngine({
		file: file ?? join(tempDir(), "sf.sqlite"),
		effects: fake.effects,
		now: Date.now,
		...options,
	});
	await engine.applyDefinition("sf", "hash");
	engine.resume();
	return engine;
}

export async function create(engine: Engine, id = "create", title = "Add a thing") {
	const result = await engine.execute(id, { type: "work.create", factory: "sf", title, body: "" }, "owner");
	assert.ok(result.ok, JSON.stringify(result));
	return result.item!;
}

export async function until<T>(read: () => Promise<T | undefined | false> | T | undefined | false, what = "condition") {
	const deadline = Date.now() + 15_000;
	for (;;) {
		const value = await read();
		if (value) return value;
		if (Date.now() > deadline) throw new Error(`${what} not met`);
		await delay(5);
	}
}

const DEFAULT_OUTCOME: Record<string, string> = { plan: "done", implement: "done", review: "approve" };

/** Does what the world would do next for an item: ends checks, reports runs, and answers the gate. */
export async function step(engine: Engine, fake: Fake, item: WorkItem) {
	const { state } = fake;
	// Only checks that were started can end.
	for (const check of item.checks.filter((c) => c.status === "running" && state.started[`check ${c.id}`])) {
		const status = state.checks[check.check]?.shift() ?? "passed";
		fake.save();
		await engine.signalCheck(item.id, { id: check.id, status, exitCode: status === "passed" ? 0 : 1 });
	}
	const run = item.runs.at(-1);
	if (item.status === "running" && run && state.started[`run ${run.id}#${run.launch}`]) {
		if (!state.results[run.id] || run.result) {
			const outcome = state.outcomes[run.stage]?.shift() ?? DEFAULT_OUTCOME[run.stage]!;
			state.results[run.id] ??= { outcome, text: `${run.stage} says ${outcome}` };
			if (run.stage === "implement") state.dirty[item.id] = true;
			fake.save();
		}
		await engine.signalRun(item.id, { runId: run.id, launch: run.launch, ended: "reported" });
	}
	if (item.attention?.kind === "gate") {
		const { key } = item.attention;
		await engine.execute(`gate ${item.id} ${key}`, { type: "gate.answer", item: item.id, key, answer: "merge" }, "owner");
	}
}

export async function drive(engine: Engine, fake: Fake, id: string, stop: (item: WorkItem) => boolean = isDone) {
	return until(async () => {
		const item = (await engine.item(id))!;
		if (stop(item)) return item;
		await step(engine, fake, item);
		return false;
	}, `driving ${id}: ${JSON.stringify(await engine.item(id))}`);
}

export const isDone = (item: WorkItem) => item.status === "done";
export const isBlocked = (item: WorkItem) => item.status === "blocked";

let commands = 0;
export function control(
	engine: Engine,
	item: string,
	value: Extract<Parameters<Engine["execute"]>[1], { type: "item.control" }>["control"],
) {
	return engine.execute(`control-${++commands}`, { type: "item.control", item, control: value }, "owner");
}

export const threadHas = async (engine: Engine, item: string, pattern: RegExp) =>
	(await engine.entries({ item }, 100)).some((entry) => pattern.test(entry.text));
