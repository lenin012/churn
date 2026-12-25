// One process per event: node wake.ts '<json>', with WAKE_HOME naming the factory's state directory.
import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { AttemptEnded, context, openForeman, Order, pause } from "./foreman.ts";

export type Event =
	| { kind: "input"; id: string; text: string }
	| { kind: "attempt-ended"; attempt: string; result: string; proofs: Record<string, boolean> }
	/** Carries nothing: recovers what a dead wake left. */
	| { kind: "recover" };

/** A sleep due within this (a model retry's backoff) is waited out; no other process would wake the Harness for it. */
const LINGER_MS = 60_000;

const home = process.env.WAKE_HOME!;
const spool = join(home, "spool");

function enqueue(event: Event) {
	mkdirSync(spool, { recursive: true });
	const name = `${Date.now()}-${randomUUID()}.json`;
	writeFileSync(join(home, `${name}.tmp`), JSON.stringify(event));
	renameSync(join(home, `${name}.tmp`), join(spool, name));
}

const spooled = () => readdirSync(spool).sort();

/**
 * SQLite's write lock as a process lock: the OS drops it when the holder dies, so there is no stale lock to break.
 * `BEGIN IMMEDIATE` has exactly one winner; `BEGIN EXCLUSIVE` can refuse every contender at once.
 */
function tryLock() {
	const lock = new DatabaseSync(join(home, "lock.sqlite"), { timeout: 0 });
	try {
		lock.exec("BEGIN IMMEDIATE");
		return lock;
	} catch (error) {
		lock.close();
		if ((error as { errcode?: number }).errcode === 5) return undefined; // SQLITE_BUSY
		throw error;
	}
}

type Foreman = Awaited<ReturnType<typeof openForeman>>;

async function deliver({ harness, root }: Foreman, name: string) {
	const event = JSON.parse(readFileSync(join(spool, name), "utf8")) as Event;
	let delivery = "nothing";
	if (event.kind === "input") {
		const request = { type: "input", content: event.text, requestId: event.id } as const;
		delivery = `submission ${(await root.submit(request, context)).id}`;
	} else if (event.kind === "attempt-ended") {
		const order = await harness.snapshot(Order, root.id, context);
		const attempt = order?.attempts[event.attempt];
		delivery = attempt
			? await harness.signal(attempt.taskId as never, AttemptEnded, "ended", { result: event.result, proofs: event.proofs }, context)
			: "unknown-attempt";
	}
	appendFileSync(join(home, "deliveries"), `${event.kind} ${delivery}\n`);
	await pause(home, "delivered");
	if (delivery === "unknown-attempt" || delivery === "invalid") renameSync(join(spool, name), join(home, `rejected-${name}`));
	else rmSync(join(spool, name));
}

async function drain() {
	const foreman = await openForeman(home);
	const { harness } = foreman;
	try {
		do {
			for (const name of spooled()) await deliver(foreman, name);
			harness.resume();
			for (;;) {
				const { active, at } = harness.wake();
				if (!active && (at === undefined || at - Date.now() > LINGER_MS)) break;
				await delay(10);
			}
		} while (spooled().length > 0);
	} finally {
		await harness.close(context);
	}
}

async function wake(event: Event) {
	enqueue(event);
	do {
		const lock = tryLock();
		if (!lock) return; // the holder looks at the spool again after it lets go
		try {
			await drain();
			await pause(home, "release");
		} finally {
			lock.close();
		}
		// An event spooled between the last look and the release found the lock taken and left.
	} while (spooled().length > 0);
}

await wake(JSON.parse(process.argv[2]!));
