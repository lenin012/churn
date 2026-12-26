import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { addOrder, ask, blockOrder, calls, draft, idleOrder, mergeOrder, startOrder } from "../fake-sf.ts";
import { type Entry, type Message, render, talk } from "../say.ts";

const child = fileURLToPath(new URL("./child.ts", import.meta.url));
const fake = fileURLToPath(new URL("../fake-sf.ts", import.meta.url));
const REPO = "/projects/demo";

function directory(t: TestContext) {
	const state = mkdtempSync(join(tmpdir(), "pd-"));
	t.after(() => rmSync(state, { recursive: true, force: true }));
	return state;
}

/** A driver in its own process, over the fake `sf`. */
async function drive(t: TestContext, state: string, env: Record<string, string> = {}, idle = 3600) {
	const process_ = spawn(
		process.execPath,
		[child, "--repo", REPO, "--state", state, "--sf", fake, "--sweep", "0.2", "--idle", String(idle)],
		{ env: { PATH: process.env.PATH, ...env }, stdio: ["ignore", "pipe", "inherit"], timeout: 60_000 },
	);
	const exited = once(process_, "exit");
	t.after(() => process_.kill("SIGKILL"));
	await Promise.race([once(process_.stdout, "data"), exited.then(() => assert.fail("the driver did not start"))]);
	return {
		async stop() {
			process_.kill("SIGTERM");
			assert.equal((await exited)[0], 0);
		},
		async kill() {
			process_.kill("SIGKILL");
			assert.equal((await exited)[1], "SIGKILL");
		},
	};
}

/** The whole transcript, read through the driver. */
async function transcript(state: string): Promise<Entry[]> {
	const cwd = process.cwd();
	process.chdir(state);
	const socket = connect("driver.sock");
	process.chdir(cwd);
	const entries: Entry[] = [];
	const lines = createInterface({ input: socket });
	socket.write("{}\n");
	for await (const line of lines) {
		const message = JSON.parse(line) as Message;
		if (message.ready) break;
		entries.push(message.entry!);
	}
	socket.destroy();
	return entries;
}

async function until<T>(found: () => T | Promise<T>, what: string): Promise<T> {
	for (const deadline = Date.now() + 20_000; Date.now() < deadline; await delay(50)) {
		const value = await found();
		if (value) return value;
	}
	assert.fail(`timed out waiting for ${what}`);
}

const lines = async (state: string) => (await transcript(state)).map(render).filter((line) => line !== undefined);
const written = (state: string, part: string) =>
	until(async () => (await lines(state)).find((line) => line.includes(part)), JSON.stringify(part));
const count = async (state: string, part: string) => (await lines(state)).filter((line) => line.includes(part)).length;

/** The calls that act on the factory; the two reads are left out. */
const acts = (state: string) =>
	calls(state).map((c) => c.args).filter((args) => args[0] !== "roster" && args[1] !== "list");
const ran = (state: string, command: string) => acts(state).filter((args) => args.join(" ").startsWith(command)).length;
const modelCalls = (state: string) =>
	existsSync(join(state, "model-calls")) ? readFileSync(join(state, "model-calls"), "utf8").trim().split("\n").length : 0;

async function say(state: string, text: string) {
	let done: string | undefined;
	await talk(state, text, (message) => (done ??= message.done));
	assert.equal(done, "done");
}

const question = { question: "Show the date or the age?", options: ["Date", "Age"], default: "Date" };
const feature = {
	title: "Show hand-in times",
	assumptions: [{ field: "scope", text: "Only the roster changes.", kind: "placement" }],
	slices: [
		{ id: "s1", title: "Store the time", change: "Add a column." },
		{ id: "s2", title: "Show the time", change: "Print it." },
	],
};

test("1. two projects do not share anything", async (t) => {
	const [a, b] = [directory(t), directory(t)];
	await drive(t, a);
	await drive(t, b);
	await say(a, "build the thing");
	await written(a, "<- curate_new");

	for (const state of [a, b]) {
		assert.ok(existsSync(join(state, "driver.sqlite")));
		assert.deepEqual([...new Set(calls(state).map((c) => c.state))], [state]);
	}
	assert.equal(ran(a, "curate new"), 1);
	assert.deepEqual(acts(b), []);
	assert.deepEqual(await lines(b), []);
});

test("2. intake: request, questions, answer, draft, hand in", async (t) => {
	const state = directory(t);
	await drive(t, state);

	await say(state, "build a roster column for hand-in times");
	assert.equal(ran(state, "curate new"), 1);
	const [, , ...newArgs] = acts(state)[0]!;
	assert.deepEqual(newArgs.slice(0, 2), ["--repo", REPO]);

	let model = modelCalls(state);
	ask(state, "r1", [question]);
	const asked = await written(state, "has questions");
	assert.equal(asked, "!  Request r1 has questions:\n1. Show the date or the age?\n   options: Date | Age\n   default: Date");
	assert.equal(modelCalls(state), model);

	await say(state, "answer: the date");
	assert.equal(ran(state, "curate answer r1"), 1);
	const received = JSON.parse(readFileSync(join(state, "fake.json"), "utf8")).requests[0];
	assert.equal(received.text, "build a roster column for hand-in times");
	assert.equal(received.entries.at(-1).text, "answer: the date");

	model = modelCalls(state);
	draft(state, "r1", feature);
	const drafted = await written(state, "waits for \"Hand in\"");
	for (const word of ["Show hand-in times", "s1 Store the time: Add a column.", "Only the roster changes."]) {
		assert.ok(drafted!.includes(word), word);
	}
	assert.equal(modelCalls(state), model);
	assert.equal(ran(state, "curate hand-in"), 0);

	await say(state, "hand it in");
	assert.equal(ran(state, "curate hand-in r1"), 1);
	await written(state, ".  Work order fake/r1-s2 created: Show the time");
	await written(state, ".  Request r1 was handed in.");

	model = modelCalls(state);
	startOrder(state, "fake/r1-s1");
	await written(state, ".  Work order fake/r1-s1 started.");
	mergeOrder(state, "fake/r1-s1");
	await written(state, ".  Work order fake/r1-s1: task 1 (implementer) passed.");
	await written(state, ".  Work order fake/r1-s1 merged.");
	assert.equal(modelCalls(state), model);

	// The model sees the reports for the owner and not the notices, and the digest is in no transcript.
	const seen = readFileSync(join(state, "model-calls"), "utf8").trim().split("\n").at(-1)!;
	assert.ok(seen.includes("<factory-report>\\nRequest r1 has questions"));
	assert.ok(!seen.includes("was handed in."));
	assert.ok(!(await lines(state)).some((line) => line.includes("<factory-state>")));
});

test("3. the owner is answered while a request is being curated", async (t) => {
	const state = directory(t);
	await drive(t, state);
	await say(state, "build the thing");
	const started = Date.now();
	await say(state, "what is running?");
	assert.ok(Date.now() - started < 5_000);
	assert.ok((await written(state, "<- status"))!.includes("request r1: running"));
});

test("4. an idle order is woken once, a blocked one is reported once, and no model runs", async (t) => {
	const state = directory(t);
	addOrder(state, REPO, "stale");
	idleOrder(state, "fake/stale");
	addOrder(state, REPO, "stopped", { state: "blocked", reason: "the check failed" });
	addOrder(state, "/projects/other", "foreign");

	const first = await drive(t, state, {}, 60);
	await written(state, "was idle; ran sf wake");
	await written(state, "is blocked: the check failed");
	await delay(700);
	assert.equal(ran(state, "wake fake/stale"), 1);
	await first.stop();

	await drive(t, state, {}, 60);
	await delay(700);
	assert.equal(ran(state, "wake fake/stale"), 1);
	assert.equal(await count(state, "is blocked: the check failed"), 1);
	assert.equal(await count(state, "foreign"), 0);

	idleOrder(state, "fake/stale", 1800);
	await until(() => ran(state, "wake fake/stale") === 2, "a wake for the new updatedAt");
	assert.equal(modelCalls(state), 0);
});

/** Kills the driver at `marker` while a turn or a sweep is in it, then lets whatever still runs finish. */
async function killAt(state: string, driver: { kill(): Promise<void> }, marker: string) {
	await until(() => existsSync(join(state, marker)), marker);
	await driver.kill();
	writeFileSync(join(state, "go"), "");
}

for (const [name, hang, marker, retry] of [
	["5a. killed while the tool's sf command runs", {}, "at-sf", false],
	["5b. killed after the command returned, before the turn was committed", { DRIVER_HANG: "ran" }, "at-ran", false],
	["5a'. the same, and a model that repeats an interrupted call", {}, "at-sf", true],
] as const) {
	test(name, async (t) => {
		const state = directory(t);
		if (marker === "at-sf") writeFileSync(join(state, "hang"), "curate new");
		const first = await drive(t, state, hang);
		const turn = assert.rejects(talk(state, "build the thing", () => {}), /went away/);
		await killAt(state, first, marker);
		await turn;

		await drive(t, state, retry ? { SCRIPT_RETRY: "1" } : {});
		await written(state, "<  done");
		assert.equal(await count(state, ">  build the thing"), 1);
		assert.ok((await written(state, "<- curate_new"))!.includes("interrupted"));
		t.diagnostic(`sf curate new ran ${ran(state, "curate new")} time(s)`);
		assert.equal(ran(state, "curate new"), retry ? 2 : 1);
	});
}

test("5c. killed between two entries of a sweep", async (t) => {
	const state = directory(t);
	for (const slug of ["one", "two", "three"]) addOrder(state, REPO, slug, { state: "blocked", reason: slug });
	const first = await drive(t, state, { DRIVER_HANG: "swept" });
	await killAt(state, first, "at-swept");

	await drive(t, state);
	await written(state, "fake/three is blocked");
	await delay(700);
	for (const slug of ["one", "two", "three"]) {
		assert.equal(await count(state, `Work order fake/${slug} created`), 1);
		assert.equal(await count(state, `fake/${slug} is blocked`), 1);
	}
	assert.deepEqual(acts(state), []);
});

test("5d. killed between sf wake and its record", async (t) => {
	const state = directory(t);
	addOrder(state, REPO, "stale");
	idleOrder(state, "fake/stale");
	const first = await drive(t, state, { DRIVER_HANG: "woken" }, 60);
	await killAt(state, first, "at-woken");

	await drive(t, state, {}, 60);
	await written(state, "was idle; ran sf wake");
	await delay(700);
	t.diagnostic(`sf wake ran ${ran(state, "wake")} time(s)`);
	assert.equal(ran(state, "wake fake/stale"), 2);
	assert.equal(await count(state, "was idle"), 1);
});

test("6. after a stop and a start the sweep goes on where it was", async (t) => {
	const state = directory(t);
	addOrder(state, REPO, "one");
	const first = await drive(t, state);
	await written(state, "Work order fake/one created");
	await first.stop();

	startOrder(state, "fake/one");
	await drive(t, state);
	await written(state, "fake/one started");
	await delay(700);
	assert.equal(await count(state, "fake/one created"), 1);
	assert.equal(await count(state, "fake/one started"), 1);
});

test("a second driver for one state directory is refused", async (t) => {
	const state = directory(t);
	await drive(t, state);
	const second = spawn(process.execPath, [child, "--repo", REPO, "--state", state, "--sf", fake], { stdio: "ignore" });
	assert.equal((await once(second, "exit"))[0], 1);
});

test("a shim that pins another state directory is refused", async (t) => {
	const state = directory(t);
	const shim = join(state, "sf");
	writeFileSync(shim, "#!/bin/sh\nexport SF_STATE_DIR='/somewhere/else'\nexec true\n");
	const driver = spawn(process.execPath, [child, "--repo", REPO, "--state", state, "--sf", shim], { stdio: ["ignore", "ignore", "pipe"] });
	let stderr = "";
	driver.stderr.on("data", (chunk) => (stderr += chunk));
	assert.equal((await once(driver, "exit"))[0], 1);
	assert.match(stderr, /always uses the state in \/somewhere\/else/);
});
