// The owner's side: node say.ts --state <dir> (--text "<message>" | --watch).
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { connect } from "node:net";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";

export type Entry = { id: number; kind: string; data?: { text?: string }; model?: { role: string; content: unknown; toolName?: string }[] };
export type Message = { entry?: Entry; ready?: true; done?: string; detail?: unknown; usage?: Record<string, unknown> };

type Part = { type: string; text?: string; name?: string; arguments?: unknown };

const textOf = (content: unknown) =>
	typeof content === "string"
		? content
		: (content as Part[])
				.map((part) => (part.type === "toolCall" ? `-> ${part.name} ${JSON.stringify(part.arguments)}` : (part.text ?? "")))
				.filter(Boolean)
				.join("\n");

export function render(entry: Entry): string | undefined {
	if (entry.kind === "driver.notice") return `.  ${entry.data!.text}`;
	if (entry.kind === "driver.owner") return `!  ${entry.data!.text}`;
	const message = entry.model?.[0];
	if (entry.kind === "pi.user") return `>  ${textOf(message!.content)}`;
	if (entry.kind === "pi.assistant") return `<  ${textOf(message!.content)}`;
	if (entry.kind === "pi.tool-result") return `<- ${message!.toolName}: ${textOf(message!.content)}`;
	if (entry.kind === "pi.compaction") return "-- older entries summarised --";
	return undefined;
}

/** Connects to the driver of a state directory. Resolves when the turn ends, or for a watch when the driver goes. */
export async function talk(state: string, say: string | undefined, on: (message: Message) => void) {
	// A socket path has a short limit. `connect` resolves a relative one before it returns.
	const cwd = process.cwd();
	process.chdir(state);
	const socket = connect("driver.sock");
	process.chdir(cwd);
	const lines = createInterface({ input: socket });
	lines.on("error", () => {});
	let done = false;
	lines.on("line", (line) => {
		const message = JSON.parse(line) as Message;
		done ||= message.done !== undefined;
		on(message);
	});
	await once(socket, "connect");
	socket.write(`${JSON.stringify(say === undefined ? {} : { say: { id: randomUUID(), text: say } })}\n`);
	await once(socket, "close");
	if (say !== undefined && !done) throw new Error("the driver went away before the turn ended");
}

if (import.meta.main) {
	const { values } = parseArgs({ options: { state: { type: "string" }, text: { type: "string" }, watch: { type: "boolean" } } });
	if (!values.state || (values.text === undefined) === !values.watch) {
		throw new Error('usage: node say.ts --state <dir> (--text "<message>" | --watch)');
	}
	await talk(values.state, values.text, ({ entry, done, detail, usage }) => {
		const line = entry && render(entry);
		if (line) console.log(line);
		if (done) console.log(`turn ${done}${detail ? ` ${JSON.stringify(detail)}` : ""}\nusage ${JSON.stringify(usage)}`);
	});
}
