// The pi extension of the curator. `run.ts` loads it, with what it needs in SF_CURATOR.
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { ground, questions, workOrder } from "./schema.ts";

export interface CuratorSettings {
  repo: string;
  out: string;
  /** Most lines a reading tool may return. */
  cap?: number;
  /** Most reading calls of one run. */
  budget?: number;
}

const READING = ["read", "grep", "find", "ls"];

export default function curator(pi: ExtensionAPI) {
  if (!process.env.SF_CURATOR) throw new Error("SF_CURATOR is not set");
  const { repo, out, cap, budget }: CuratorSettings = JSON.parse(process.env.SF_CURATOR);

  const finish = (file: string, value: object) => {
    writeFileSync(join(out, file), `${JSON.stringify(value, null, 2)}\n`);
    return { content: [{ type: "text" as const, text: `wrote ${file}` }], details: {}, terminate: true };
  };

  pi.registerTool({
    name: "propose_order",
    label: "propose_order",
    description: "Hand in the work order. It is checked against the repository; fix what is refused and call again.",
    parameters: workOrder,
    async execute(_callId, order) {
      const problems = ground(order, repo);
      if (problems.length) {
        appendFileSync(join(out, "rejections.jsonl"), `${JSON.stringify({ problems, order })}\n`);
        throw new Error(`The work order is refused:\n${problems.map((problem) => `- ${problem}`).join("\n")}`);
      }
      return finish("order.json", order);
    },
  });

  pi.registerTool({
    name: "ask_owner",
    label: "ask_owner",
    description: "Ask the owner what the repository cannot tell. It ends your run.",
    parameters: questions,
    async execute(_callId, asked) {
      const wrong = asked.questions.find((question) => !question.options.includes(question.default));
      if (wrong) throw new Error(`The default "${wrong.default}" is not one of the options of "${wrong.question}".`);
      return finish("questions.json", asked);
    },
  });

  if (typeof cap === "number") {
    pi.on("tool_result", (event) => {
      if (!READING.includes(event.toolName)) return;
      return {
        content: event.content.map((part) => {
          if (part.type !== "text") return part;
          const lines = part.text.split("\n");
          if (lines.length <= cap) return part;
          const note = `[Cut to ${cap} lines. Ask for a narrower range.]`;
          return { type: "text" as const, text: [...lines.slice(0, cap), note].join("\n") };
        }),
      };
    });
  }

  if (typeof budget === "number") {
    let calls = 0;
    pi.on("tool_call", (event) => {
      if (!READING.includes(event.toolName) || ++calls <= budget) return;
      return { block: true, reason: "The reading budget is used. Call propose_order or ask_owner now." };
    });
  }
}
