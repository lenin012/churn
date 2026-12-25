import type { Command, FactoryId, ItemControl, ItemId } from "@sf/contracts";

export const HELP = [
	"/work <title> (further lines are the body)",
	"/ls",
	"/show <item>",
	"/say <item> <text>",
	"/answer <item> <answer> [note]",
	"/keys <item> <key>...",
	"/pause <item>",
	"/resume <item>",
	"/retry <item> [note]",
	"/cancel <item>",
	"/help",
	"In a thread, leave out <item>.",
].join("\n");

export type Parsed =
	| { command: Command }
	| { answer: { item: ItemId; answer: string; note?: string } }
	| { keys: { item: ItemId; keys: string[] } }
	| { show: "ls" | "help" | ItemId }
	| { error: string };

/** Turns the text of a room or thread into what it asks for. Plain text in a room is not handled here. */
export function parse(text: string, factory: FactoryId, thread: ItemId | undefined): Parsed {
	const control = (item: ItemId, value: ItemControl): Parsed => ({
		command: { type: "item.control", item, control: value },
	});
	if (!text.startsWith("/")) return control(thread!, { type: "steer", text });

	const [head = "", ...body] = text.split("\n");
	const [, name, rest = ""] = /^\/(\S*)\s*(.*)$/.exec(head)!;
	if (name === "help" || name === "ls") return { show: name };
	if (name === "work") {
		if (!rest.trim()) return { error: "Usage: /work <title>" };
		return { command: { type: "work.create", factory, title: rest.trim(), body: body.join("\n").trim() } };
	}

	const words = [rest, ...body].join("\n").trim();
	const [, first = "", after = ""] = /^(\S*)\s*([\s\S]*)$/.exec(words)!;
	const item = thread ?? first;
	const argument = (thread ? words : after).trim();
	if (!item) return { error: `Usage: /${name} <item>` };
	switch (name) {
		case "show":
			return { show: item };
		case "say":
			return argument ? control(item, { type: "steer", text: argument }) : { error: "Usage: /say <item> <text>" };
		case "pause":
		case "resume":
		case "cancel":
			return control(item, { type: name });
		case "retry":
			return control(item, argument ? { type: "retry", note: argument } : { type: "retry" });
		case "answer": {
			const [, answer = "", note = ""] = /^(\S*)\s*([\s\S]*)$/.exec(argument)!;
			if (!answer) return { error: "Usage: /answer <item> <answer> [note]" };
			return { answer: { item, answer, ...(note ? { note } : {}) } };
		}
		case "keys":
			return { keys: { item, keys: argument.split(/\s+/).filter(Boolean) } };
		default:
			return { error: `Unknown command /${name}. Try /help.` };
	}
}
