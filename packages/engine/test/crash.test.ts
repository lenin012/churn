import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { createFake, tempDir } from "./fake.ts";

const run = promisify(execFile);

function child(dir: string, kill: string) {
	return run(process.execPath, ["--import", "tsx", join(import.meta.dirname, "child.ts")], {
		env: { PATH: process.env.PATH, SF_DIR: dir, SF_KILL: kill, SF_STEER: process.env.SF_STEER },
		timeout: 60_000,
	});
}

const effects = (dir: string) => JSON.parse(readFileSync(join(dir, "effects.json"), "utf8"));

/** Kills one run at `kill`, finishes it in a second process, and returns what the fake saw. */
async function crashAt(kill: string, prepare?: (dir: string) => void) {
	const dir = tempDir();
	prepare?.(dir);
	await assert.rejects(child(dir, kill), { signal: "SIGKILL" }, `${kill} was not reached`);
	await child(dir, "");
	return effects(dir);
}

const clean = (async () => {
	const dir = tempDir();
	await child(dir, "");
	return effects(dir);
})();

const PHASES = [
	"prepare",
	"prepare:2",
	"awaitSetup",
	"enter",
	"claimSlot",
	"dispatch",
	"awaitRun",
	"commitWork",
	"startChecks",
	"awaitChecks",
	"gate",
	"awaitGate",
	"route",
	"integrate",
	"cleanup",
];
const AFTER = ["ensureWorktree", "ensureCheck", "ensureRun", "stopWorker", "commit", "merge", "cleanup", "record"];

test("SIGKILL at every phase and after effects reaches the same end", { concurrency: 4 }, async (t) => {
	const expected = Object.keys((await clean).started).sort();
	const kills = [...PHASES, ...AFTER.map((effect) => `after:${effect}`)];
	await Promise.all(
		kills.map((kill) =>
			t.test(kill, async () => {
				assert.deepEqual(Object.keys((await crashAt(kill)).started).sort(), expected);
			}),
		),
	);
});

test("SIGKILL in hold: the item stays held and resume finishes it", async () => {
	const seen = await crashAt("hold", (dir) => {
		const fake = createFake({ file: join(dir, "effects.json") });
		fake.fail("rebase");
		writeFileSync(join(dir, "effects.json"), JSON.stringify(fake.state));
	});
	assert.deepEqual(Object.keys(seen.started).sort(), Object.keys((await clean).started).sort());
});

test("SIGKILL after a message is typed: it is not typed again, and the thread says it is unconfirmed", async () => {
	process.env.SF_STEER = "1";
	const seen = await crashAt("after:steer");
	assert.equal(seen.calls.filter((c: string) => c.startsWith("steer ")).length, 1);
	assert.ok(Object.values<{ delivery?: string }>(seen.journal).some((e) => e.delivery === "unconfirmed"));
});

const worktreeCalls = (seen: { calls: string[] }) => seen.calls.filter((c) => c.startsWith("ensureWorktree")).length;

test("a crash during ensureWorktree calls it again, and one after its commit does not", async () => {
	// The killed call never saved its state, so the calls on file are those of the second process.
	assert.equal(worktreeCalls(await crashAt("during:ensureWorktree")), 1);
	assert.equal(worktreeCalls(await crashAt("prepare:2")), 1);
});
