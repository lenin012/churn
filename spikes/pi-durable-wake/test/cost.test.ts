import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { context, openForeman } from "../foreman.ts";

const script = fileURLToPath(new URL("../wake.ts", import.meta.url));

test("7: the cost of one wake on a conversation of about 200 entries", async (t) => {
	const directory = mkdtempSync(join(tmpdir(), "pi-durable-wake-"));
	t.after(() => rmSync(directory, { recursive: true, force: true }));
	const { harness, root } = await openForeman(directory);
	for (let i = 0; i < 100; i++) {
		await (await root.submit({ type: "input", content: `message ${i} ${"x".repeat(500)}` }, context)).wait(context);
	}
	const entries = (await root.entries({}, 1000, undefined, context)).items.length;
	await harness.close(context);
	assert.ok(entries >= 200);

	const median = (event: (i: number) => object) => {
		const times = Array.from({ length: 10 }, (_, i) => {
			const started = performance.now();
			execFileSync(process.execPath, [script, JSON.stringify(event(i))], { env: { PATH: process.env.PATH, WAKE_HOME: directory } });
			return performance.now() - started;
		}).sort((a, b) => a - b);
		return Math.round((times[4]! + times[5]!) / 2);
	};
	const idle = median(() => ({ kind: "recover" }));
	const turn = median((i) => ({ kind: "input", id: `timed-${i}`, text: "one more" }));
	console.log(`entries at start: ${entries}; median of 10: wake with no event ${idle} ms, wake with one model turn ${turn} ms`);
});
