import { readFile } from "node:fs/promises";
import type { AllowanceRejection, Direction } from "@sf/contracts";

const summaryKeys = ["command", "file_path", "pattern", "query", "url", "subject", "description"];

function summarize(input: Record<string, unknown>): string {
  const key = summaryKeys.find((k) => typeof input[k] === "string");
  const text = key ? (input[key] as string) : JSON.stringify(input);
  return text.replace(/\s+/g, " ").slice(0, 200);
}

const windows = new Map<unknown, AllowanceRejection["window"]>([
  ["five_hour", "session"],
  ["seven_day", "weekly_all"],
]);

// The longest window is seven days; a reset further off is not one of these windows.
const maxResetMs = 8 * 24 * 60 * 60 * 1000;

function readRejection(entry: any): AllowanceRejection | undefined {
  const quota = entry.quotaLimits ?? entry.apiErrorParams?.rate_limit_info;
  const window = windows.get(quota?.rateLimitType);
  if (quota?.status !== "rejected" || !window || !Number.isFinite(quota.resetsAt)) return undefined;
  const reset = quota.resetsAt * 1000;
  const ahead = reset - Date.parse(entry.timestamp);
  // An unreadable timestamp makes `ahead` NaN, which confirms nothing.
  if (!(ahead > 0 && ahead <= maxResetMs)) return undefined;
  return { window, resetsAt: new Date(reset).toISOString() };
}

function parse(text: string): Direction {
  const todos = new Map<string, Direction["todos"][number]>();
  const calls = new Map<string, { name: string; input: any }>();
  const recentTools: Direction["recentTools"] = [];
  const denied: Direction["denied"] = [];
  let lastMessage: string | undefined;
  let lastMessageId: string | undefined;

  let apiError: Direction["apiError"];

  // The piece after the last newline is empty, or a line Claude Code is still writing.
  const lines = text.split("\n");
  const unfinished = lines.pop() !== "";
  for (const line of lines) {
    const entry = JSON.parse(line);
    const content = entry.message?.content;
    if (entry.isSidechain) continue;
    if (entry.type === "assistant") {
      if (entry.isApiErrorMessage === true) {
        const rejection = readRejection(entry);
        apiError = { ...(rejection && { rejection }) };
        // Neither the error's text nor what was said before it is how the session ended.
        lastMessage = lastMessageId = undefined;
        continue;
      }
      apiError = undefined;
    }
    if (!Array.isArray(content)) continue;
    for (const block of content) {
      if (entry.type === "assistant" && block.type === "text") {
        // One message is written as one line per block.
        lastMessage = entry.message.id === lastMessageId ? `${lastMessage}\n\n${block.text}` : block.text;
        lastMessageId = entry.message.id;
      } else if (block.type === "tool_use") {
        calls.set(block.id, block);
        recentTools.push({ name: block.name, summary: summarize(block.input), at: entry.timestamp });
        const todo = block.name === "TaskUpdate" && todos.get(block.input.taskId);
        if (todo && block.input.status === "deleted") todos.delete(block.input.taskId);
        else if (todo) {
          if (block.input.status) todo.status = block.input.status;
          if (block.input.subject) todo.text = block.input.subject;
        }
      } else if (block.type === "tool_result") {
        const call = calls.get(block.tool_use_id);
        if (!call) continue;
        if (entry.toolDenialKind === "permission-rule") denied.push({ tool: call.name, input: summarize(call.input) });
        const id = call.name === "TaskCreate" && entry.toolUseResult?.task?.id;
        if (id) todos.set(id, { text: call.input.subject, status: "pending" });
      }
    }
  }
  return {
    todos: [...todos.values()],
    ...(lastMessage !== undefined && { lastMessage }),
    recentTools: recentTools.slice(-10),
    denied: denied.slice(-10),
    // The unfinished line may be model output after the error, so it confirms no rejection.
    ...(apiError && { apiError: unfinished ? {} : apiError }),
  };
}

export async function readDirection(transcriptPath: string): Promise<Direction | undefined> {
  try {
    return parse(await readFile(transcriptPath, "utf8"));
  } catch {
    // The format is not documented; a failure hides the panel and nothing else (ADR 0012).
    return undefined;
  }
}
