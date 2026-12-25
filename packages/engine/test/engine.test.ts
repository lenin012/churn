import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import type { Live, WorkItem } from "@sf/contracts";
import {
	control,
	create,
	createFake,
	drive,
	isBlocked,
	isDone,
	open,
	step,
	tempDir,
	threadHas,
	until,
	type Fake,
} from "./fake.ts";

const stages = (item: WorkItem) => item.runs.map((run) => `${run.stage}/${run.attempt}`);
const position = (fake: Fake, prefix: string) => fake.state.calls.findIndex((call) => call.startsWith(prefix));

test("the golden path of the example definition ends in done", async () => {
	const fake = createFake();
	const engine = await open(fake);
	const id = await create(engine);
	const item = await drive(engine, fake, id);

	assert.deepEqual(stages(item), ["plan/1", "implement/1", "review/1"]);
	assert.equal(item.mergedAs, "merged-sf-1");
	assert.equal(item.branch, "sf/sf-1-add-a-thing");
	assert.equal(item.worktree, "/wt/sf-1");
	assert.equal(fake.called("ensureWorktree").length, 1);
	assert.deepEqual(
		item.checks.map((c) => [c.id, c.status]),
		[
			["sf-1/checks/0/setup-1", "passed"],
			["sf-1/checks/1/typecheck", "passed"],
			["sf-1/checks/1/test", "passed"],
		],
	);
	const types = Object.values(fake.state.journal).map((event) => event.type);
	for (const type of ["item.created", "run.started", "run.ended", "commit", "gate.opened", "gate.answered", "merged"]) {
		assert.ok(types.includes(type as never), type);
	}
	await engine.close();
});

test("stopWorker comes before commit and before the next launch", async () => {
	const fake = createFake();
	const engine = await open(fake);
	await drive(engine, fake, await create(engine));

	const calls = fake.state.calls.filter((call) => /^(ensureRun|stopWorker|commit) /.test(call)).map((c) => c.split(" ")[0]);
	for (const [index, call] of calls.entries()) {
		if (call === "commit") assert.equal(calls[index - 1], "stopWorker");
		if (call === "ensureRun" && index > 0) assert.notEqual(calls[index - 1], "ensureRun");
	}
	await engine.close();
});

test("a failed check returns to implement with feedback, whatever outcome was reported", async () => {
	const fake = createFake();
	// A second edge, so that the reported outcome would choose another stage.
	fake.definition.stages.implement!.to.push({ to: "end", outcomes: ["skip"] });
	fake.state.outcomes.implement = ["skip", "done"];
	fake.state.checks.test = ["failed"];
	const engine = await open(fake);
	const item = await drive(engine, fake, await create(engine));

	assert.deepEqual(stages(item), ["plan/1", "implement/1", "implement/2", "review/1"]);
	const second = fake.state.requests.find((r) => r.runId.endsWith("implement/2"))!;
	assert.match(second.feedback!, /Check test failed \(exit 1\)\.\n\ntail of sf-1\/checks\/1\/test/);
	assert.equal(second.sessionId, fake.state.requests.find((r) => r.runId.endsWith("implement/1"))!.sessionId);
	await engine.close();
});

test("the attempt limit blocks, and retry starts the count again", async () => {
	const fake = createFake();
	fake.state.checks.test = ["failed", "failed", "failed"];
	const engine = await open(fake);
	const id = await create(engine);
	const blocked = await drive(engine, fake, id, isBlocked);

	assert.deepEqual(blocked.attention, { kind: "blocked", reason: "stage implement reached its limit of 3 attempts" });
	assert.equal(blocked.tries.implement, 3);
	await control(engine, id, { type: "retry", note: "try harder" });
	const waiting = await drive(engine, fake, id, (item) => item.status === "waiting");
	assert.equal(waiting.tries.implement, 1);
	await drive(engine, fake, id);
	assert.equal(fake.state.requests.find((r) => r.runId.endsWith("implement/4"))!.feedback, "try harder");
	await engine.close();
});

test("a lost run gets a new launch number and a new signal key; twice in a row blocks", async () => {
	const fake = createFake();
	const engine = await open(fake);
	const id = await create(engine);
	const launched = (launch: number) => () => fake.state.started[`run ${id}/plan/1#${launch}`];
	const lose = async (launch: number) => {
		await drive(engine, fake, id, (item) => item.status === "running" && !!launched(launch)());
		await engine.signalRun(id, { runId: `${id}/plan/1`, launch, ended: "lost" });
	};

	await lose(1);
	await until(launched(2));
	assert.equal(fake.state.requests.at(-1)!.message, "continue");
	assert.ok(position(fake, "stopWorker") < position(fake, `ensureRun ${id}/plan/1#2`));
	await engine.signalRun(id, { runId: `${id}/plan/1`, launch: 2, ended: "lost" });
	const blocked = await until(async () => isBlocked((await engine.item(id))!) && engine.item(id));
	assert.match((blocked.attention as { reason: string }).reason, /lost twice/);

	await control(engine, id, { type: "resume" });
	assert.equal((await drive(engine, fake, id)).runs[0]!.launch, 3);
	await engine.close();
});

test("a lost run with a turn in between goes on", async () => {
	const fake = createFake();
	const engine = await open(fake);
	const id = await create(engine);
	const runId = `${id}/plan/1`;
	const running = (launch: number) =>
		until(async () => fake.state.started[`run ${runId}#${launch}`] && (await engine.item(id))!.status === "running");

	await drive(engine, fake, id, (item) => item.status === "running");
	await running(1);
	await engine.signalRun(id, { runId, launch: 1, ended: "lost" });
	await running(2);
	await engine.noteWorker(id, runId);
	await engine.signalRun(id, { runId, launch: 2, ended: "lost" });
	await running(3);
	await drive(engine, fake, id);
	await engine.close();
});

test("no report: the worker is asked once, then the item blocks", async () => {
	const fake = createFake();
	// An outcome the stage does not allow counts as no report.
	fake.state.outcomes.plan = ["nonsense"];
	const engine = await open(fake);
	const id = await create(engine);
	await drive(engine, fake, id, () => !!fake.state.started[`run ${id}/plan/1#2`]);
	assert.equal(fake.state.requests.at(-1)!.message, "report");
	await engine.signalRun(id, { runId: `${id}/plan/1`, launch: 2, ended: "no_report" });
	const blocked = await until(async () => isBlocked((await engine.item(id))!) && engine.item(id));
	assert.match((blocked.attention as { reason: string }).reason, /did not report/);
	await engine.close();
});

test("needs_input blocks with the worker's text, and retry passes the note on", async () => {
	const fake = createFake();
	fake.state.outcomes.plan = ["needs_input"];
	const engine = await open(fake);
	const id = await create(engine);
	const blocked = await drive(engine, fake, id, isBlocked);
	assert.match((blocked.attention as { reason: string }).reason, /needs_input: plan says needs_input/);
	await control(engine, id, { type: "retry", note: "use the blue one" });
	await drive(engine, fake, id);
	assert.equal(fake.state.requests.find((r) => r.runId.endsWith("plan/2"))!.feedback, "use the blue one");
	await engine.close();
});

test("a read role's loose changes are not committed, and resume goes on once they are gone", async () => {
	const fake = createFake();
	const engine = await open(fake);
	const id = await create(engine);
	fake.state.loose[id] = true;
	const blocked = await drive(engine, fake, id, isBlocked);
	const reason = "planner may only read, but left changes in /wt/sf-1";
	assert.deepEqual(blocked.attention, { kind: "blocked", reason });
	assert.equal(fake.called("commit").length, 0);

	await control(engine, id, { type: "resume" });
	await until(async () => fake.called("isDirty").length === 2 && isBlocked((await engine.item(id))!));
	assert.equal(fake.called("commit").length, 0);
	fake.state.loose[id] = false;
	await control(engine, id, { type: "resume" });
	const done = await drive(engine, fake, id);
	assert.deepEqual(stages(done), ["plan/1", "implement/1", "review/1"]);
	await engine.close();
});

for (const paused of [false, true]) {
	const when = paused ? "after /pause in awaitChecks" : "in awaitChecks";
	test(`/retry ${when} stops the old checks before the new worker starts`, async () => {
		const fake = createFake();
		const engine = await open(fake);
		const id = await create(engine);
		const checking = (item: WorkItem) => item.checks.some((c) => c.check === "test" && fake.state.started[`check ${c.id}`]);
		await drive(engine, fake, id, checking);
		if (paused) {
			await control(engine, id, { type: "pause" });
			await until(async () => (await engine.item(id))!.status === "paused");
		}
		await control(engine, id, { type: "retry" });
		await until(() => fake.state.started[`run ${id}/implement/2#1`]);

		assert.ok(position(fake, "stopChecks") < position(fake, `ensureRun ${id}/implement/2#1`));
		const old = (await engine.item(id))!.checks.filter((c) => c.id.startsWith(`${id}/checks/1/`));
		assert.deepEqual(
			old.map((c) => [c.status, c.exitCode]),
			[
				["failed", undefined],
				["failed", undefined],
			],
		);
		await drive(engine, fake, id);
		await engine.close();
	});
}

test("after a check of a round fails to start, a pass from the old round does not count", async () => {
	const fake = createFake();
	const engine = await open(fake);
	// The calls are setup-1, then typecheck, then test.
	fake.fail("ensureCheck", "no terminal", 2);
	const id = await create(engine);
	await drive(engine, fake, id, isBlocked);
	const first = `${id}/checks/1/typecheck`;
	await engine.signalCheck(id, { id: first, status: "passed", exitCode: 0 });

	fake.state.checks.typecheck = ["failed"];
	await control(engine, id, { type: "retry" });
	await drive(engine, fake, id);
	const third = fake.state.requests.find((r) => r.runId === `${id}/implement/3`);
	assert.match(third?.feedback ?? "no third attempt: the old pass counted", /Check typecheck failed/);
	await engine.close();
});

test("a check record holds the absolute log path", async () => {
	const fake = createFake();
	const engine = await open(fake);
	const item = await drive(engine, fake, await create(engine));
	for (const check of item.checks) assert.equal(check.logPath, `/logs/${check.id}.log`);
	await engine.close();
});

for (const way of ["prompt.answer", "/keys"]) {
	test(`${way} presses the keys once, and refuses a foreman, an unknown key, and an old prompt`, async () => {
		const fake = createFake();
		const engine = await open(fake);
		const id = await create(engine);
		const run = `${id}/plan/1`;
		await drive(engine, fake, id, () => !!fake.state.started[`run ${run}#1`]);
		await until(async () => (await engine.item(id))!.status === "running");
		let n = 0;
		const answer = async (keys: string[], options: { by?: "foreman"; key?: string; id?: string } = {}) => {
			const commandId = options.id ?? `keys-${++n}`;
			const key = options.key ?? `${run}#1/1/permission`;
			const command =
				way === "/keys"
					? ({ type: "room.say", factory: "sf", item: id, text: `/keys ${keys.join(" ")}` } as const)
					: ({ type: "prompt.answer", item: id, run, key, keys } as const);
			const result = await engine.execute(commandId, command, options.by ?? "owner");
			return result.ok ? "ok" : result.error;
		};

		assert.equal(await answer(["1"]), "stale");
		await engine.noteWorker(id, run, { key: `${run}#1/1/permission`, kind: "permission", screen: "Allow?" });
		assert.equal(await answer(["1"], { by: "foreman" }), "not_allowed");
		assert.equal(await answer(["x"]), "invalid");
		assert.equal(await answer([]), "invalid");
		if (way === "prompt.answer") assert.equal(await answer(["1"], { key: `${run}#1/0/permission` }), "stale");
		assert.equal(fake.called("sendKeys").length, 0);

		assert.equal(await answer(["down", "enter"], { id: "once" }), "ok");
		assert.equal(await answer(["down", "enter"], { id: "once" }), "ok");
		assert.deepEqual(fake.called("sendKeys"), [`sendKeys ${id} ${run}#1/1/permission down enter`]);
		assert.ok(await threadHas(engine, id, /^Sent keys: down enter$/));
		assert.equal((await engine.item(id))!.attention?.kind, "prompt");

		fake.state.pressed = [false];
		assert.equal(await answer(["1"]), "stale");
		fake.fail("sendKeys", "hc is gone");
		assert.equal(await answer(["1"], { id: "rejected" }), "not_allowed");
		assert.equal(await answer(["1"], { id: "rejected" }), "not_allowed");
		assert.equal(fake.called("sendKeys").length, 3);
		assert.equal((await engine.item(id))!.status, "running");
		await drive(engine, fake, id);
		await engine.close();
	});
}

test("a gate opens only on its outcomes; revise goes back with the note", async () => {
	const fake = createFake();
	fake.state.outcomes.review = ["changes_requested", "approve", "approve"];
	const engine = await open(fake);
	const id = await create(engine);
	const waiting = await drive(engine, fake, id, (item) => item.status === "waiting");
	assert.deepEqual(stages(waiting), ["plan/1", "implement/1", "review/1", "implement/2", "review/2"]);
	assert.equal(fake.state.requests.find((r) => r.runId.endsWith("implement/2"))!.feedback, "review says changes_requested");

	const gate = waiting.attention as { key: string };
	assert.equal(gate.key, "review/2/merge_approval");
	const answer = { type: "gate.answer", item: id, key: gate.key, answer: "revise", note: "rename it" } as const;
	assert.ok((await engine.execute("revise", answer, "owner")).ok);
	// The answer reset the counts, so only the round after it is counted.
	const next = "review/3/merge_approval";
	const again = await drive(engine, fake, id, (i) => i.attention?.kind === "gate" && i.attention.key === next);
	assert.deepEqual(again.tries, { implement: 1, review: 1 });
	assert.equal(fake.state.requests.find((r) => r.runId.endsWith("implement/3"))!.feedback, "rename it");
	assert.deepEqual((await drive(engine, fake, id)).tries, {});
	await engine.close();
});

test("a gate answered twice counts once, and only the owner answers", async () => {
	const fake = createFake();
	const engine = await open(fake);
	const id = await create(engine);
	const { attention } = await drive(engine, fake, id, (item) => item.status === "waiting");
	const answer = { type: "gate.answer", item: id, key: (attention as { key: string }).key, answer: "merge" } as const;

	const foreman = await engine.execute("by-foreman", answer, "foreman");
	assert.equal(!foreman.ok && foreman.error, "not_allowed");
	const bad = await engine.execute("bad", { ...answer, answer: "yes" }, "owner");
	assert.equal(!bad.ok && bad.error, "invalid");
	const [first, second] = await Promise.all([
		engine.execute("first", answer, "owner"),
		engine.execute("second", answer, "owner"),
	]);
	assert.ok(first.ok);
	assert.equal(!second.ok && second.error, "stale");
	await drive(engine, fake, id);
	assert.equal(Object.values(fake.state.journal).filter((e) => e.type === "gate.answered").length, 1);
	await engine.close();
});

test("the same command id creates one item, also after a reopen", async () => {
	const fake = createFake();
	const file = join(tempDir(), "sf.sqlite");
	const engine = await open(fake, {}, file);
	const command = { type: "work.create", factory: "sf", title: "once", body: "" } as const;
	const [first, second] = await Promise.all([engine.execute("c", command, "owner"), engine.execute("c", command, "owner")]);
	assert.deepEqual(first, second);
	await engine.close();
	const reopened = await open(fake, {}, file);
	assert.deepEqual(await reopened.execute("c", command, "owner"), first);
	assert.equal((await reopened.items()).length, 1);
	await reopened.close();
});

for (const limit of ["maxWorkers", "limits.workers"]) {
	test(`two items with one slot (${limit}) run one after the other`, async () => {
		const fake = createFake();
		if (limit === "limits.workers") fake.definition.limits.workers = 1;
		const engine = await open(fake, limit === "maxWorkers" ? { maxWorkers: 1 } : {});
		await create(engine, "a", "first");
		const second = await create(engine, "b", "second");
		let most = 0;
		await until(async () => {
			const items = await engine.items("sf", { closed: true });
			most = Math.max(most, items.filter((item) => item.status === "running").length);
			if (items.every(isDone)) return true;
			for (const item of items) await step(engine, fake, item);
			return false;
		});
		assert.equal(most, 1);
		assert.equal(second, "sf-2");
		// Every launch ends with its worker stopped before the other item launches.
		let holder: string | undefined;
		for (const call of fake.state.calls) {
			const [effect, id] = call.split(" ");
			if (effect === "ensureRun") {
				assert.ok(holder === undefined || holder === id!.split("/")[0], call);
				holder = id!.split("/")[0];
			}
			if (effect === "stopWorker" && id === holder) holder = undefined;
		}
		await engine.close();
	});
}

test("items: open only, or open and closed together", async () => {
	const fake = createFake();
	const engine = await open(fake);
	await drive(engine, fake, await create(engine, "a"));
	await create(engine, "b");
	const ids = async (closed?: boolean) =>
		(await engine.items("sf", closed === undefined ? undefined : { closed })).map((item) => item.id);
	assert.deepEqual(await ids(), ["sf-2"]);
	assert.deepEqual(await ids(false), ["sf-2"]);
	assert.deepEqual(await ids(true), ["sf-1", "sf-2"]);
	await engine.close();
});

test("the room holds its items' entries, each with the item id, unique per item", async () => {
	const fake = createFake();
	const engine = await open(fake);
	const live: Live[] = [];
	engine.subscribe((message) => live.push(message));
	const id = await create(engine);
	await drive(engine, fake, id, (item) => item.status === "waiting");

	const room = await engine.entries({ factory: "sf" }, 50);
	assert.ok(room.some((entry) => entry.item === id && /Merge into main\?/.test(entry.text)));
	assert.equal(new Set(room.map((entry) => `${entry.item}#${entry.id}`)).size, room.length);
	assert.deepEqual(room.filter((entry) => entry.item === id), await engine.entries({ item: id }, 50));
	assert.equal((await engine.entries({ factory: "sf" }, 1)).length, 1);
	await until(() => live.some((m) => m.type === "entry" && m.entry.item === id));
	assert.ok(live.some((m) => m.type === "item" && m.item.status === "waiting"));
	assert.ok(live.some((m) => m.type === "event" && m.event.type === "gate.opened"));
	await engine.close();
});

test("slash commands in a room and a thread", async () => {
	const fake = createFake();
	const engine = await open(fake);
	let n = 0;
	const say = (text: string, item?: string) =>
		engine.execute(`say-${++n}`, { type: "room.say", factory: "sf", ...(item ? { item } : {}), text }, "owner");
	const last = async (item?: string) =>
		(await engine.entries(item ? { item } : { factory: "sf" }, 100)).at(-1)!.text;

	assert.deepEqual(await say("/work Fix the bug\nIt is in the parser."), { ok: true, item: "sf-1" });
	assert.equal((await engine.item("sf-1"))!.body, "It is in the parser.");
	await drive(engine, fake, "sf-1", (item) => item.status === "running" && !!fake.state.started["run sf-1/plan/1#1"]);

	await say("hello there");
	assert.match(await last(), /\/work <title>/);
	await say("/ls");
	assert.match(await last(), /sf-1 running: Fix the bug/);
	await say("/show sf-1");
	assert.match(await last(), /stage plan/);
	await say("look at the parser", "sf-1");
	await until(() => fake.called("steer").includes("steer sf-1 look at the parser"));
	await say("/say sf-1 and the lexer");
	await until(() => fake.called("steer").includes("steer sf-1 and the lexer"));
	await say("/pause", "sf-1");
	await until(async () => (await engine.item("sf-1"))!.status === "paused");
	await say("/resume sf-1");
	await drive(engine, fake, "sf-1", (item) => item.status === "waiting");
	await say("/answer sf-1 merge looks good");
	await drive(engine, fake, "sf-1");

	const unknown = await say("/nope sf-1");
	assert.equal(!unknown.ok && unknown.error, "invalid");
	const keys = await say("/keys sf-1 enter");
	assert.equal(!keys.ok && keys.error, "stale");
	const late = await say("/pause sf-1");
	assert.equal(!late.ok && late.error, "not_allowed");
	await engine.close();
});

test("noteWorker sets and clears the prompt attention", async () => {
	const fake = createFake();
	const engine = await open(fake);
	const id = await create(engine);
	await drive(engine, fake, id, (item) => item.status === "running");
	await until(() => fake.state.started[`run ${id}/plan/1#1`]);
	await until(async () => (await engine.item(id))!.status === "running");

	await engine.noteWorker(id, `${id}/plan/1`, { key: "k", kind: "permission", screen: "Allow?" });
	assert.deepEqual((await engine.item(id))!.attention, {
		kind: "prompt",
		run: `${id}/plan/1`,
		key: "k",
		promptKind: "permission",
		screen: "Allow?",
	});
	await engine.noteWorker(id, `${id}/plan/1`);
	assert.equal((await engine.item(id))!.attention, undefined);
	await engine.close();
});

test("a rebase conflict goes to the implementing stage", async () => {
	const fake = createFake();
	fake.state.rebases.push({ status: "conflict", files: ["a.ts"] });
	const engine = await open(fake);
	const item = await drive(engine, fake, await create(engine));
	assert.match(fake.state.requests.find((r) => r.runId.endsWith("implement/2"))!.feedback!, /conflicted in:\na\.ts/);
	assert.equal(item.status, "done");
	await engine.close();
});

test("a moved head is checked again before the merge", async () => {
	const fake = createFake();
	fake.state.rebases.push({ status: "rebased", head: "moved" });
	const engine = await open(fake);
	const item = await drive(engine, fake, await create(engine));
	assert.deepEqual(
		item.checks.filter((c) => c.commit === "moved").map((c) => c.check),
		["typecheck", "test"],
	);
	await engine.close();
});

test("target_moved rebases again", async () => {
	const fake = createFake();
	fake.state.merges.push({ status: "target_moved" });
	const engine = await open(fake);
	await drive(engine, fake, await create(engine));
	assert.equal(fake.called("rebase").length, 2);
	assert.equal(fake.called("merge").length, 2);
	await engine.close();
});

test("a failed merge blocks, and resume tries it again", async () => {
	const fake = createFake();
	fake.state.merges.push({ status: "failed", message: "the worktree is dirty" });
	const engine = await open(fake);
	const id = await create(engine);
	const blocked = await drive(engine, fake, id, isBlocked);
	assert.deepEqual(blocked.attention, { kind: "blocked", reason: "the worktree is dirty" });
	await control(engine, id, { type: "resume" });
	await drive(engine, fake, id);
	await engine.close();
});

const effects: [effect: string, skip: number][] = [
	["loadDefinition", 2],
	["ensureWorktree", 0],
	["ensureCheck", 0],
	["ensureCheck", 1],
	["ensureRun", 0],
	["readResult", 0],
	["stopWorker", 0],
	["commit", 0],
	["isDirty", 0],
	["checkTail", 0],
	["protectedChanges", 0],
	["rebase", 0],
	["merge", 0],
	["cleanup", 0],
	["record", 0],
	["record", 6],
];

for (const [effect, skip] of effects) {
	test(`a rejected ${effect} (call ${skip + 1}) blocks with its message, and resume tries it again`, async () => {
		const fake = createFake();
		if (effect === "checkTail") fake.state.checks.test = ["failed"];
		const engine = await open(fake);
		// loadDefinition is also called by work.create; the failure must land in a phase.
		fake.fail(effect, "boom", effect === "loadDefinition" ? 1 : skip);
		const id = await create(engine);
		const blocked = await drive(engine, fake, id, isBlocked);
		assert.deepEqual(blocked.attention, { kind: "blocked", reason: "boom" });
		assert.ok((await control(engine, id, { type: "resume" })).ok);
		await drive(engine, fake, id);
		assert.equal(fake.state.failures.length, 0);
		await engine.close();
	});
}

test("a rejected steer blocks, types nothing again, and resume goes on with the same launch", async () => {
	const fake = createFake();
	const engine = await open(fake);
	const id = await create(engine);
	await drive(engine, fake, id, () => !!fake.state.started[`run ${id}/plan/1#1`]);
	fake.fail("steer", "hc is gone");
	await control(engine, id, { type: "steer", text: "hi" });
	await until(async () => isBlocked((await engine.item(id))!));
	await control(engine, id, { type: "resume" });
	const done = await drive(engine, fake, id);
	assert.equal(done.runs[0]!.launch, 1);
	assert.equal(fake.called("steer").length, 1);
	await engine.close();
});

test("a rejected stopWorker while cancelling blocks, and cancel works again", async () => {
	const fake = createFake();
	const engine = await open(fake);
	const id = await create(engine);
	await drive(engine, fake, id, () => !!fake.state.started[`run ${id}/plan/1#1`]);
	for (let failing = 0; failing < 2; failing++) {
		fake.fail("stopWorker", `no ${failing}`);
		await control(engine, id, { type: "cancel" });
		await until(async () => {
			const { attention } = (await engine.item(id))!;
			return attention?.kind === "blocked" && attention.reason === `no ${failing}`;
		});
	}
	await control(engine, id, { type: "cancel" });
	await until(async () => (await engine.item(id))!.status === "cancelled");
	await engine.close();
});

test("a task that ended is blocked at start, and retry creates a new one", async () => {
	const fake = createFake();
	const file = join(tempDir(), "sf.sqlite");
	let broken = true;
	const beforePhase = (phase: string) => {
		if (broken && phase === "dispatch") throw new Error("bug");
	};
	const engine = await open(fake, { beforePhase }, file);
	const id = await create(engine);
	await drive(engine, fake, id, isBlocked);
	await engine.close();

	broken = false;
	const reopened = await open(fake, { beforePhase, maxWorkers: 1 }, file);
	assert.match(((await reopened.item(id))!.attention as { reason: string }).reason, /task ended faulted/);
	const refused = await control(reopened, id, { type: "pause" });
	assert.equal(!refused.ok && refused.error, "not_allowed");
	assert.ok((await control(reopened, id, { type: "retry" })).ok);
	assert.equal(fake.called("stopWorker").at(0), `stopWorker ${id}`);
	assert.equal(fake.called("stopChecks").length, 1);
	await drive(reopened, fake, id);
	await reopened.close();
});

test("retry of an ended task records its running checks as failed", async () => {
	const fake = createFake();
	const file = join(tempDir(), "sf.sqlite");
	let broken = true;
	const beforePhase = (phase: string) => {
		if (broken && phase === "awaitChecks") throw new Error("bug");
	};
	const engine = await open(fake, { beforePhase }, file);
	const id = await create(engine);
	await drive(engine, fake, id, isBlocked);
	await engine.close();

	broken = false;
	const reopened = await open(fake, { beforePhase }, file);
	assert.ok((await control(reopened, id, { type: "retry" })).ok);
	const done = await drive(reopened, fake, id);
	const old = done.checks.filter((c) => c.id.startsWith(`${id}/checks/1/`));
	assert.deepEqual(old.map((c) => c.status), ["failed", "failed"]);
	await reopened.close();
});

test("cancel keeps the branch and says where", async () => {
	const fake = createFake();
	const engine = await open(fake);
	const id = await create(engine);
	await drive(engine, fake, id, (item) => item.status === "waiting");
	await control(engine, id, { type: "cancel" });
	await until(async () => (await engine.item(id))!.status === "cancelled");
	assert.ok(await threadHas(engine, id, /Branch sf\/sf-1-add-a-thing is kept\. Its worktree \/wt\/sf-1 is kept\./));
	assert.equal(fake.called("merge").length, 0);
	await engine.close();
});
