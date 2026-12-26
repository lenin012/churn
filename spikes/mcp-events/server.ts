import { parseArgs } from "node:util";
import { McpServer } from "@modelcontextprotocol/server";
import { EventsError, EventsExtension } from "@modelcontextprotocol/server/ext/events";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { z } from "zod";
import { names, openOutbox, payload } from "./outbox.ts";

const { values } = parseArgs({ options: { dir: { type: "string" }, interval: { type: "string", default: "1000" } } });
if (!values.dir) throw new Error("usage: node server.ts --dir <dir> [--interval <ms>]");
const outbox = openOutbox(values.dir);
const interval = Number(values.interval);
const events = new EventsExtension({ checkIntervalMs: interval, defaultNextPollMs: interval });

const descriptions: Record<(typeof names)[number], string> = {
  "order.started": "A work order started",
  "order.merged": "A work order merged",
  "order.blocked": "A work order is blocked",
  "order.waits_for_owner": "A work order waits for the owner to merge it",
  "request.asked": "A request has questions for the owner",
  "request.drafted": "A request has a draft waiting",
};

for (const name of names) {
  events.registerEvent(name, {
    description: descriptions[name],
    inputSchema: z.strictObject({ repo: z.string().optional().describe("Only events of this repository") }),
    payloadSchema: payload,
    check(ctx, { repo }, cursor) {
      if (cursor !== null && !/^\d+$/.test(cursor)) throw new EventsError("invalidParams", "not a cursor of this server");
      const page = outbox.after(cursor === null ? null : Number(cursor), ctx.maxEvents ?? 100);
      return {
        events: page.events
          .filter((event) => event.name === name && (repo === undefined || event.data.repo === repo))
          .map(({ eventId, timestamp, data }) => ({ eventId, timestamp, data })),
        cursor: String(page.cursor),
        truncated: page.truncated,
        hasMore: page.hasMore,
      };
    },
  });
}

serveStdio(() => new McpServer({ name: "factory-events", version: "0.0.0" }, { extensions: [events] }));
