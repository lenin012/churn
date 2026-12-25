import { appendFileSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { openDb } from "./db.ts";

export default function foreman(pi: ExtensionAPI) {
  const home = process.env.FOREMAN_HOME;
  if (!home) throw new Error("FOREMAN_HOME is not set");
  const db = openDb(home);
  const terminate = process.env.FOREMAN_TERMINATE === "1";

  const text = (value: string) => ({ content: [{ type: "text" as const, text: value }], details: {}, terminate });

  function order(id: string) {
    if (!db.prepare("SELECT 1 FROM orders WHERE id = ?").get(id)) throw new Error(`no work order ${id}`);
  }

  pi.registerTool({
    name: "start_attempt",
    label: "Start attempt",
    description: "Start one worker on a work order.",
    parameters: Type.Object({
      order: Type.String({ description: "work order id" }),
      role: Type.String({ enum: ["implementer", "reviewer"] }),
      task: Type.String({ description: "what the worker must do" }),
    }),
    async execute(callId, p) {
      order(p.order);
      db.exec("BEGIN IMMEDIATE");
      try {
        const { changes } = db
          .prepare("INSERT OR IGNORE INTO attempts (call_id, order_id, role, task) VALUES (?, ?, ?, ?)")
          .run(callId, p.order, p.role, p.task);
        // Inside the transaction: a failed append rolls the row back.
        if (changes) appendFileSync(join(home, "effects.log"), `start ${p.order} ${p.role} ${callId}\n`);
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
      return text(`attempt started on ${p.order}`);
    },
  });

  pi.registerTool({
    name: "block",
    label: "Block",
    description: "Mark a work order blocked.",
    parameters: Type.Object({ order: Type.String(), reason: Type.String() }),
    async execute(_callId, p) {
      order(p.order);
      db.prepare("UPDATE orders SET state = 'blocked', reason = ? WHERE id = ?").run(p.reason, p.order);
      return text(`${p.order} is blocked`);
    },
  });

  pi.registerTool({
    name: "merge",
    label: "Merge",
    description: "Merge a work order. Refused unless every required proof passed.",
    parameters: Type.Object({ order: Type.String() }),
    async execute(_callId, p) {
      order(p.order);
      const proofs = db.prepare("SELECT name, passed FROM proofs WHERE order_id = ?").all(p.order);
      const missing = proofs.filter((proof) => proof.passed !== 1).map((proof) => proof.name);
      // A refusal never ends the run: the model has to see it and act.
      if (!proofs.length || missing.length) {
        return { ...text(`merge refused: not passed: ${missing.join(", ") || "no required proofs"}`), terminate: false };
      }
      db.prepare("UPDATE orders SET state = 'merged' WHERE id = ?").run(p.order);
      return text(`${p.order} merged`);
    },
  });

  // Gate: a wake is about one work order, so a call naming another never runs.
  pi.on("tool_call", (event) => {
    const wanted = process.env.FOREMAN_ORDER;
    const named = (event.input as { order?: string }).order;
    if (wanted && named !== wanted) return { block: true, reason: `this wake is about ${wanted}, not ${named}` };
  });

  const args = new Map<string, unknown>();
  pi.on("tool_execution_start", (event) => void args.set(event.toolCallId, event.args));
  // tool_execution_end also fires for blocked and invalid calls, so this records every call.
  pi.on("tool_execution_end", (event, ctx) => {
    db.prepare("INSERT INTO decisions (order_id, model, call_id, tool, args, result, is_error) VALUES (?, ?, ?, ?, ?, ?, ?)").run(
      process.env.FOREMAN_ORDER ?? null,
      ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : null,
      event.toolCallId,
      event.toolName,
      JSON.stringify(args.get(event.toolCallId) ?? null),
      JSON.stringify(event.result.content),
      event.isError ? 1 : 0,
    );
  });
}
