// The pi extension of the lead: its tools (ADR 0037, 0158). `lead-pi.ts` loads it, with what it needs in CHURN_LEAD.
import { writeFileSync } from "node:fs";
import { statePaths } from "@churn/journal";
import { feedbackUse, openDb, putRunNote, queueDigest, setLeadWaits } from "./db.ts";

export interface LeadContext {
  state: string;
  repo: string;
  runPid: number;
  /** This run, which a feedback note is stored with. */
  run: string;
  /** The ids of the work orders the lead must answer for. */
  orders: string[];
  /** The file that marks success, which holds the waits. */
  result: string;
}

export type LeadWait = Parameters<typeof setLeadWaits>[2][number];

// The parts of pi's ExtensionAPI used here; pi itself is not a dependency of this package.
interface Pi {
  registerTool(tool: {
    name: string;
    label: string;
    description: string;
    parameters: object; // JSON Schema
    execute(
      callId: string,
      params: any,
    ): Promise<{ content: { type: "text"; text: string }[]; details: object; terminate?: boolean }>;
  }): void;
}

const text = { type: "string", minLength: 1 };
const schema = (properties: object) => ({ type: "object", properties, required: Object.keys(properties) });

export default function lead(pi: Pi) {
  if (!process.env.CHURN_LEAD) throw new Error("CHURN_LEAD is not set");
  const context: LeadContext = JSON.parse(process.env.CHURN_LEAD);
  const db = openDb(statePaths({ CHURN_STATE_DIR: context.state }).db);
  // A killed run can leave its pi behind.
  const checkRun = () => {
    try {
      process.kill(context.runPid, 0);
    } catch {
      throw new Error("the run that started this has ended");
    }
  };

  pi.registerTool({
    name: "set_waits",
    label: "set_waits",
    description:
      "Say what each work order waits for, with one entry for every order you were asked about. " +
      "The call replaces your earlier waits and ends the run.",
    parameters: schema({
      orders: {
        type: "array",
        items: schema({
          order: { ...text, description: "the order's id" },
          waitsFor: {
            type: "array",
            items: text,
            description: "the ids of the orders it waits for; empty starts the order now",
          },
          reason: { ...text, description: "one sentence" },
        }),
      },
    }),
    async execute(_callId, { orders }: { orders: LeadWait[] }) {
      checkRun();
      const answered = new Set(orders.map(({ order }) => order));
      const missing = queueDigest(db, context.repo)
        .filter(({ id, started, released }) => context.orders.includes(id) && !started && !released && !answered.has(id))
        .map(({ id }) => id);
      if (missing.length) throw new Error(`refused: there is no entry for ${missing.join(", ")}`);
      setLeadWaits(db, context.repo, orders);
      writeFileSync(context.result, JSON.stringify(orders));
      return { content: [{ type: "text", text: "the waits are set" }], details: {}, terminate: true };
    },
  });

  pi.registerTool({
    name: "feedback",
    label: "feedback",
    description: feedbackUse,
    parameters: schema({ text }),
    async execute(_callId, params: { text: string }) {
      checkRun();
      putRunNote(db, { role: "lead", repo: context.repo, runId: context.run, text: params.text });
      return { content: [{ type: "text", text: "feedback recorded" }], details: {} };
    },
  });
}
