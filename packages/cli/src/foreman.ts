// The pi extension of the foreman: its only tools. `pi.ts` loads it, with what it needs in CHURN_FOREMAN.
import { mkdirSync } from "node:fs";
import { lastRunDir, statePaths } from "@churn/journal";
import {
  addReviewedTask, addUnreviewedTask, blockOrder, claimTask, feedbackUse, mergeRefusal, openDb, orderHistory, putRunNote,
  recordDecision, replyStep, type StartAllowance,
} from "./db.ts";

/** What the tools of one run act on. */
export interface ForemanContext {
  state: string;
  order: string; // the order id
  slug: string;
  event: string;
  wakePid: number;
  /** The order's recorded repository and this run, which a feedback note is stored with (ADR 0158). */
  repo: string;
  run: string;
  /** The order's lane; `roles`, `review` and `verify` are its own. */
  lane?: string | null;
  /** The roles that may have a task. */
  roles: Record<string, { minutes: number; checks: string[] }>;
  /** In a named lane, its work stages by name, and where its work starts. */
  stages?: Record<string, { role: string; checks: string[] }>;
  start?: string;
  attempts: number;
  workers: number;
  /** Whether the factory's merge policy lets the foreman merge. */
  merge: boolean;
  /** The role of the factory's review stage, if it has one, so that a merge needs an approval. */
  review?: string;
  reviewRoles?: string[];
  /** Whether the order's lane has an owner gate, so that a merge needs the owner's approval too. */
  gate?: boolean;
  /** The role of the factory's verify stage, the tester-fixer's, if it has one. */
  verify?: string;
  /** By role, the verdict on the allowance of each worker role, as it was when the run began. */
  allowance?: Record<string, StartAllowance>;
}

// The parts of pi's ExtensionAPI used here; pi itself is not a dependency of this package.
interface Pi {
  registerTool(tool: {
    name: string;
    label: string;
    description: string;
    parameters: object; // JSON Schema
    execute(callId: string, params: any): Promise<{ content: { type: "text"; text: string }[]; details: object }>;
  }): void;
  on(event: "tool_execution_start", handler: (event: { toolCallId: string; toolName: string; args: unknown }) => void): void;
  on(
    event: "tool_execution_end",
    handler: (
      event: { toolCallId: string; toolName: string; result: { content: { text?: string }[] }; isError: boolean },
      ctx: { model?: { provider: string; id: string } },
    ) => void,
  ): void;
}

const text = { type: "string", minLength: 1 };
const schema = (properties: object, required: string[]) => ({ type: "object", properties, required });

export default function foreman(pi: Pi) {
  if (!process.env.CHURN_FOREMAN) throw new Error("CHURN_FOREMAN is not set");
  const context: ForemanContext = JSON.parse(process.env.CHURN_FOREMAN);
  const paths = statePaths({ CHURN_STATE_DIR: context.state });
  const db = openDb(paths.db);

  const tool = (name: string, description: string, parameters: object, run: (params: any) => string) =>
    pi.registerTool({
      name,
      label: name,
      description,
      parameters,
      async execute(_callId, params) {
        // A killed wake can leave its pi behind, while the next wake already acts on the order.
        try {
          process.kill(context.wakePid, 0);
        } catch {
          throw new Error("the wake of this run has ended");
        }
        return { content: [{ type: "text", text: run(params) }], details: {} };
      },
    });

  tool(
    "add_task",
    "Add a waiting task to the work order. On a qualifying owner or delegated reply, replaces can retire named waiting or failed tasks atomically. Reviews and landing-order tester-fixers cannot be retired. The new task must still pass.",
    schema(
      {
        role: { ...text, description: `one of: ${Object.keys(context.roles).join(", ")}` },
        brief: { ...text, description: "All that the worker is told. Start with a short Markdown heading naming the task, then give the instructions." },
        replaces: { type: "array", minItems: 1, uniqueItems: true, items: { type: "integer", minimum: 1 }, description: "Earlier task numbers to retire when this replacement is added." },
        ...(context.stages && {
          stage: {
            ...text,
            description: `the lane's stage that the task works at, needed where stages share a role; one of: ${Object.keys(context.stages).join(", ")}`,
          },
        }),
      },
      ["role", "brief"],
    ),
    ({ role, brief, stage: named, replaces }) => {
      if (!Object.hasOwn(context.roles, role)) {
        const where = context.lane ? ` in lane "${context.lane}"` : "";
        return `refused: "${role}" is not a role that may have a task${where}; the roles are: ${Object.keys(context.roles).join(", ")}`;
      }
      let task: { role: string; brief: string; checks: string[]; stage?: string } =
        { role, brief, checks: context.roles[role]!.checks };
      if (context.stages) {
        const own = Object.keys(context.stages).filter((name) => context.stages![name]!.role === role);
        const stage: string | undefined = named ?? (own.length === 1 ? own[0] : undefined);
        if (stage === undefined || !own.includes(stage)) {
          const why = named === undefined
            ? `name the stage of this ${role} task`
            : `"${named}" is not a stage of the ${role} in lane "${context.lane}"`;
          return `refused: ${why}; its stages are: ${own.join(", ") || "none"}`;
        }
        if (stage !== context.start && !orderHistory(db, context.order).tasks.length) {
          return `refused: the first task of lane "${context.lane}" is at its entry stage "${context.start}"`;
        }
        task = { ...task, stage, checks: context.stages[stage]!.checks };
      }
      const options = { eventId: context.event, replaces, reviewRoles: context.reviewRoles ?? (context.review ? [context.review] : []) };
      const result = !context.review ? addUnreviewedTask(db, context.order, task, options) : addReviewedTask(db, context.order, task, {
        reviewRole: context.review,
        verifyRole: context.verify,
        ...options,
      });
      if ("refused" in result) return `refused: ${result.refused}`;
      return result.added
        ? `added task ${result.n} for the ${role}`
        : `task ${result.n} for the ${result.role} was already added for this; none was added`;
    },
  );

  tool(
    "start_attempt",
    "Start one worker on a waiting or failed task.",
    schema({ task: { type: "integer", description: "the task's number" }, note: { type: "string" } }, ["task"]),
    ({ task, note }) => {
      mkdirSync(paths.attempts(context.slug), { recursive: true, mode: 0o700 });
      const claim = claimTask(db, {
        orderId: context.order,
        n: task,
        note: note || undefined,
        eventId: context.event,
        starterPid: context.wakePid,
        attempts: context.attempts,
        workers: context.workers,
        minutes: Object.fromEntries(Object.entries(context.roles).map(([name, role]) => [name, role.minutes])),
        lastRunDir: (role) => lastRunDir(paths.attempts(context.slug), role),
        runDir: paths.attempt,
        allowance: context.allowance,
      });
      if ("refused" in claim) return `refused: ${claim.refused}`;
      if ("queued" in claim && claim.why) {
        return `task ${task} waits, because ${claim.why}. It starts by itself once that no longer holds. ` +
          "Do not block the order. Stop now.";
      }
      if ("queued" in claim) return `task ${task} waits for a free worker and starts by itself when one ends. Stop now.`;
      return `attempt ${claim.attemptId} starts when you stop`;
    },
  );

  tool("block", "Stop the work order and tell the owner why.", schema({ reason: text }, ["reason"]), ({ reason }) => {
    blockOrder(db, context.order, reason, replyStep(context.order));
    return "the work order is blocked";
  });

  if (context.merge) {
    tool("merge", "Merge the finished work order into the target branch.", schema({}, []), () => {
      const refused = mergeRefusal(db, context.order, "foreman", Boolean(context.review), { gate: context.gate });
      return refused ? `refused: ${refused}` : "the merge starts when you stop";
    });
  }

  tool("feedback", feedbackUse, schema({ text }, ["text"]), (params) => {
    const { repo, run: runId, order: orderId } = context;
    putRunNote(db, { role: "foreman", repo, runId, orderId, text: params.text });
    return "feedback recorded";
  });

  const args = new Map<string, unknown>();
  // A note is no decision: as one, it would mark the event as handled.
  pi.on("tool_execution_start", (event) => {
    if (event.toolName !== "feedback") args.set(event.toolCallId, event.args);
  });
  // This also fires for blocked and invalid calls, so it records every other call.
  pi.on("tool_execution_end", (event, ctx) => {
    if (event.toolName === "feedback") return;
    recordDecision(db, {
      eventId: context.event,
      model: ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : null,
      tool: event.toolName,
      args: JSON.stringify(args.get(event.toolCallId) ?? null),
      result: event.result.content.map((part) => part.text ?? "").join(""),
      isError: event.isError,
    });
  });
}
