// The driver as its own process, with a scripted model. `DRIVER_HANG=<point>` stops it there until `<state>/go`.
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createModels, type Message, type TranscriptContext } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { main, parseOptions } from "../driver.ts";

const { state } = parseOptions(process.argv.slice(2));

const textOf = (message: Message) =>
	typeof message.content === "string"
		? message.content
		: message.content.map((part) => (part.type === "text" ? part.text : "")).join("");

/** It holds no memory, so a restarted process scripts it alike. */
function script({ messages }: TranscriptContext) {
	const said = messages.filter((message) => message.role !== "system");
	const last = said.at(-1)!;
	const call = (name: string, args: Record<string, string>) =>
		fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: "toolUse" });

	if (last.role === "toolResult") {
		if (process.env.SCRIPT_RETRY && textOf(last).includes("interrupted")) {
			const made = said.findLast((m) => m.role === "assistant")!.content.find((part) => part.type === "toolCall")!;
			return call(made.name, made.arguments as Record<string, string>);
		}
		return fauxAssistantMessage("done");
	}
	const words = textOf(last);
	const request = said.map(textOf).join("\n").match(/request r\d+/gi)?.at(-1)?.split(" ")[1] ?? "r1";
	if (words.startsWith("build ")) return call("curate_new", { text: words });
	if (words.startsWith("answer: ")) return call("curate_answer", { request, text: words });
	if (words === "hand it in") return call("curate_hand_in", { request });
	if (words === "what is running?") return call("status", {});
	return fauxAssistantMessage("noted");
}

const faux = fauxProvider();
const respond = (request: TranscriptContext) => {
	faux.appendResponses([respond]);
	appendFileSync(join(state, "model-calls"), `${JSON.stringify(request.messages)}\n`);
	return script(request);
};
faux.setResponses([respond]);
const models = createModels();
models.setProvider(faux.provider);
const { provider, id } = faux.getModel();

await main([...process.argv.slice(2), "--model", `${provider}/${id}`], {
	models,
	pause: async (point) => {
		if (process.env.DRIVER_HANG !== point || existsSync(join(state, "go"))) return;
		writeFileSync(join(state, `at-${point}`), "");
		while (!existsSync(join(state, "go"))) await delay(10);
	},
});
