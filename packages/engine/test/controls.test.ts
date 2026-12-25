import assert from "node:assert/strict";
import test from "node:test";
import type { WorkItem } from "@sf/contracts";
import { control, create, createFake, drive, isDone, open, step, threadHas, until, type Fake } from "./fake.ts";

const PHASES = ["awaitSetup", "claimSlot", "awaitRun", "awaitChecks", "awaitGate", "hold"] as const;
type Waiting = (typeof PHASES)[number];

/** An item parked in the phase. `finish` drives it, and any item in its way, to done. */
async function parkedIn(phase: Waiting) {
	const fake = createFake();
	const engine = await open(fake, { maxWorkers: 1 });
	const blocker = phase === "claimSlot" ? await create(engine, "blocker") : undefined;
	const started = (id: string) => () => fake.state.started[`run ${id}/plan/1#1`];
	if (blocker) await drive(engine, fake, blocker, () => !!started(blocker)());
	const id = await create(engine);
	const item = async () => (await engine.item(id))!;
	const setup = (i: WorkItem) => i.checks.some((c) => c.status === "running" && c.check === "setup-1");

	if (phase === "awaitSetup") await until(async () => setup(await item()));
	else if (phase === "claimSlot") await drive(engine, fake, id, (i) => i.runs.length === 1);
	else if (phase === "awaitRun" || phase === "hold") await drive(engine, fake, id, () => !!started(id)());
	else if (phase === "awaitChecks") {
		await drive(engine, fake, id, (i) => i.checks.some((c) => c.status === "running" && c.check === "test"));
	} else await drive(engine, fake, id, (i) => i.status === "waiting");
	if (phase === "hold") {
		await control(engine, id, { type: "pause" });
		await until(async () => (await item()).status === "paused");
	}

	const finish = async () => {
		await until(async () => {
			const items = await engine.items("sf", { closed: true });
			if (items.every((i) => isDone(i) || i.status === "cancelled")) return true;
			for (const i of items) await step(engine, fake, i);
			return false;
		});
		await engine.close();
	};
	return { engine, fake, id, item, finish };
}

const steered = (fake: Fake) => fake.called("steer").length;

for (const phase of PHASES) {
	test(`${phase}: steer`, async () => {
		const { engine, fake, id, finish } = await parkedIn(phase);
		assert.ok((await control(engine, id, { type: "steer", text: "left a bit" })).ok);
		if (phase === "awaitRun") await until(() => steered(fake) === 1);
		else await until(() => threadHas(engine, id, /Not typed.*\/retry/));
		if (phase === "hold") await control(engine, id, { type: "resume" });
		await finish();
		assert.equal(steered(fake), phase === "awaitRun" ? 1 : 0);
	});

	test(`${phase}: pause and resume`, async () => {
		const { engine, fake, id, item, finish } = await parkedIn(phase);
		if (phase !== "hold") {
			const early = await control(engine, id, { type: "resume" });
			assert.equal(!early.ok && early.error, "not_allowed");
			await control(engine, id, { type: "pause" });
			await until(async () => (await item()).status === "paused");
		}
		assert.ok((await control(engine, id, { type: "resume" })).ok);
		await until(async () => (await item()).status !== "paused");
		await finish();
		assert.ok(fake.state.started[`merge ${id}`]);
		if (phase === "awaitRun") {
			assert.equal(fake.state.requests.find((r) => r.runId === `${id}/plan/1` && r.launch === 2)!.message, "continue");
		}
	});

	test(`${phase}: retry`, async () => {
		const { engine, fake, id, item, finish } = await parkedIn(phase);
		const before = (await item()).runs.length;
		assert.ok((await control(engine, id, { type: "retry", note: "again" })).ok);
		if (phase === "awaitSetup") await until(() => threadHas(engine, id, /setup is still running/));
		else await until(async () => (await item()).runs.length === before + 1);
		await finish();
		if (phase !== "awaitSetup") assert.ok(fake.state.requests.some((r) => r.feedback === "again"));
	});

	test(`${phase}: cancel`, async () => {
		const { engine, fake, id, item, finish } = await parkedIn(phase);
		assert.ok((await control(engine, id, { type: "cancel" })).ok);
		await until(async () => (await item()).status === "cancelled");
		await finish();
		assert.equal(fake.state.started[`merge ${id}`], undefined);
	});
}

test("two controls sent before either is read both count", async () => {
	const fake = createFake();
	const engine = await open(fake);
	const id = await create(engine);
	await drive(engine, fake, id, () => !!fake.state.started[`run ${id}/plan/1#1`]);
	await Promise.all([
		control(engine, id, { type: "steer", text: "one" }),
		control(engine, id, { type: "steer", text: "two" }),
	]);
	await until(() => fake.called("steer").length === 2);
	await drive(engine, fake, id);
	await engine.close();
});
