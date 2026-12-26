#!/usr/bin/env node
// A stand-in for `sf`: it keeps `<SF_STATE_DIR>/fake.json`, records each call, and answers in the real shapes.
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import type { Order, Request } from "./driver.ts";

type FakeOrder = Order & { repo: string; slug: string };
type FakeRequest = Request & { repo: string; createdAt: string; updatedAt: string };
/** `requests` and `orders` are newest first, as `sf` lists them. */
export type Factory = { requests: FakeRequest[]; orders: FakeOrder[] };

const now = () => new Date().toISOString();

function load(state: string): Factory {
	const file = join(state, "fake.json");
	return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : { requests: [], orders: [] };
}

/** One change at a time: the driver's calls and a test's helpers run side by side. */
export function change<T>(state: string, run: (factory: Factory) => T): T {
	mkdirSync(state, { recursive: true });
	const lock = new DatabaseSync(join(state, "fake.lock"), { timeout: 10_000 });
	try {
		lock.exec("BEGIN IMMEDIATE");
		const factory = load(state);
		const result = run(factory);
		writeFileSync(join(state, "fake.tmp"), JSON.stringify(factory));
		renameSync(join(state, "fake.tmp"), join(state, "fake.json"));
		return result;
	} finally {
		lock.close();
	}
}

export const calls = (state: string): { args: string[]; state: string }[] =>
	existsSync(join(state, "calls.jsonl"))
		? readFileSync(join(state, "calls.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line))
		: [];

const request = (factory: Factory, id: string) => factory.requests.find((r) => r.request === id)!;
const order = (factory: Factory, id: string) => factory.orders.find((o) => o.order === id)!;

function settle(state: string, id: string, to: Request["state"], entry: Request["entries"][number]) {
	change(state, (factory) => {
		Object.assign(request(factory, id), { state: to, updatedAt: now() });
		request(factory, id).entries.push(entry);
	});
}

export const ask = (state: string, id: string, questions: NonNullable<Request["entries"][number]["questions"]>) =>
	settle(state, id, "asked", { kind: "questions", questions });

export const draft = (state: string, id: string, feature: NonNullable<Request["entries"][number]["feature"]>) =>
	settle(state, id, "drafted", { kind: "feature", feature });

function newOrder(repo: string, slug: string, title: string): FakeOrder {
	return {
		order: `fake/${slug}`, slug, repo, title, state: "open", reason: null, mergeable: false, queued: false, waitsFor: [],
		autoMerge: null, updatedAt: now(), tasks: [],
	};
}

export const addOrder = (state: string, repo: string, slug: string, fields: Partial<FakeOrder> = {}) =>
	change(state, (factory) => void factory.orders.unshift({ ...newOrder(repo, slug, slug), ...fields }));

const update = (state: string, id: string, fields: (o: FakeOrder) => Partial<FakeOrder>) =>
	change(state, (factory) => {
		const found = order(factory, id);
		Object.assign(found, { updatedAt: now() }, fields(found));
	});

const worker = (state: string, result: string) => ({ n: 1, role: "implementer", state, attempts: [{ result }] });

export const startOrder = (state: string, id: string) => update(state, id, () => ({ tasks: [worker("running", "running")] }));
export const mergeOrder = (state: string, id: string) =>
	update(state, id, () => ({ state: "merged", tasks: [worker("passed", "reported")] }));
export const blockOrder = (state: string, id: string, reason: string) => update(state, id, () => ({ state: "blocked", reason }));
/** Open, nothing running, and untouched since `seconds` ago. */
export const idleOrder = (state: string, id: string, seconds = 3600) =>
	update(state, id, () => ({ tasks: [], updatedAt: new Date(Date.now() - seconds * 1000).toISOString() }));

async function main(args: string[]) {
	const state = process.env.SF_STATE_DIR!;
	mkdirSync(state, { recursive: true });
	appendFileSync(join(state, "calls.jsonl"), `${JSON.stringify({ args, state })}\n`);
	const command = args[0] === "curate" ? `${args[0]} ${args[1]}` : args[0];
	const option = (name: string) => args[args.indexOf(name) + 1]!;
	const text = () => readFileSync(option("--text-file"), "utf8");

	// A test names one command in `<state>/hang`; it then acts, says so, and waits for `<state>/go` to return.
	const finish = async (answer?: object) => {
		if (existsSync(join(state, "hang")) && readFileSync(join(state, "hang"), "utf8") === command) {
			writeFileSync(join(state, "at-sf"), "");
			while (!existsSync(join(state, "go"))) await delay(10);
		}
		if (answer) console.log(JSON.stringify(answer));
	};

	if (command === "roster") {
		const repos = Map.groupBy(load(state).orders, (o) => o.repo);
		return finish({ repos: [...repos].map(([repo, orders]) => ({ repo, name: basename(repo), running: 0, orders })) });
	}
	if (command === "curate list") {
		return finish({ requests: load(state).requests.map((r) => ({ ...r, name: basename(r.repo) })) });
	}
	if (command === "curate new") {
		const id = change(state, (factory) => {
			const id = `r${factory.requests.length + 1}`;
			factory.requests.unshift({
				request: id, repo: option("--repo"), text: text(), state: "running", reason: null, createdAt: now(),
				updatedAt: now(), entries: [],
			});
			return id;
		});
		return finish({ request: id });
	}
	if (command === "curate answer") {
		const answer = text();
		change(state, (factory) => {
			request(factory, args[2]!).state = "running";
			request(factory, args[2]!).entries.push({ kind: "answer", text: answer } as never);
		});
		return finish({ request: args[2] });
	}
	if (command === "curate hand-in") {
		const orders = change(state, (factory) => {
			const found = request(factory, args[2]!);
			if (found.state !== "drafted") return [];
			found.state = "handed_in";
			const entry = found.entries.findLast((e) => e.kind === "feature" || e.kind === "order")!;
			const slices = entry.feature?.slices ?? [{ id: "order", title: entry.order!.title }];
			return slices.map((slice) => {
				const made = newOrder(found.repo, `${found.request}-${slice.id}`, slice.title);
				factory.orders.unshift(made);
				return { order: made.order, slug: made.slug };
			});
		});
		return finish({ request: args[2], orders });
	}
	if (command === "say") return finish({ order: args[1], slug: args[1], event: "input:fake" });
	if (command === "wake") return finish();
	throw new Error(`fake sf has no command ${args.join(" ")}`);
}

if (import.meta.main) await main(process.argv.slice(2));
