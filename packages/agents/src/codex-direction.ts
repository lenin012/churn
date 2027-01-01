import { readFile } from "node:fs/promises";
import type { CodexWindow, Direction, SettlementReading, TokenCounts } from "@churn/contracts";

/** What the factory's hook writes before a reason, which is how a denial is told from another failure. */
export const HOOK_DENIAL = "CHURN-HOOK-DENY";

// A code-mode script's error may arrive inside JSON text, so the reason ends at a quote or an escape.
const denial = new RegExp(`Command blocked by PreToolUse hook: ${HOOK_DENIAL}(?: (Bash|apply_patch): ([^"\\\\\\n]*))?`, "g");

const modelItems = new Set(["reasoning", "custom_tool_call", "function_call"]);

const cut = (text: string) => text.replace(/\s+/g, " ").slice(0, 200);

/** The session's running total, as `token_count` gives it, of an entry that has one. */
const totalOf = (entry: any): any =>
  entry.type === "event_msg" && entry.payload?.type === "token_count" ? entry.payload.info?.total_token_usage : undefined;

function spent(end: any, start: any): TokenCounts | undefined {
  const grown = (key: string) => (end[key] ?? 0) - (start?.[key] ?? 0);
  const cacheRead = grown("cached_input_tokens");
  const cacheCreation = grown("cache_write_input_tokens");
  const counts = {
    input: grown("input_tokens") - cacheRead - cacheCreation,
    cacheRead,
    cacheCreation,
    output: grown("output_tokens"),
  };
  return Object.values(counts).every((count) => Number.isSafeInteger(count) && count >= 0) ? counts : undefined;
}

interface Parsed {
  direction: Direction;
  endsWithMessage: boolean;
  /** Whether the tokens may leave out a request. */
  partial: boolean;
}

/** `before` is what the file held when this launch began. */
function parse(before: string, text: string): Parsed {
  let earlier: unknown;
  for (const line of before.split("\n").slice(0, -1)) earlier = totalOf(JSON.parse(line)) ?? earlier;

  const calls = new Map<string, { name: string; source: string }>();
  const recentTools: Direction["recentTools"] = [];
  const denied: Direction["denied"] = [];
  const refused = new Set<string>();
  // The model that each request names, by response ID.
  const responses = new Map<string, unknown>();
  let total: unknown;
  let lastMessage: string | undefined;
  let context: Direction["context"];
  let apiError: Direction["apiError"];
  let rested = false;
  // Whether the model has worked since the last total.
  let uncounted = false;

  // The piece after the last newline is empty, or a line Codex is still writing.
  const lines = text.split("\n");
  const unfinished = lines.pop() !== "";
  for (const line of lines) {
    const entry = JSON.parse(line);
    const payload = entry.payload;
    if (entry.type === "token_usage_record") {
      responses.set(payload.response_id, payload.model);
      uncounted = true;
    } else if (entry.type === "response_item") {
      rested = false;
      if (modelItems.has(payload.type) || payload.role === "assistant") uncounted = true;
      if (payload.type === "message" && payload.role === "assistant") {
        lastMessage = payload.content.map((part: any) => part.text).join("\n\n");
      } else if (payload.type === "custom_tool_call" || payload.type === "function_call") {
        const source = String(payload.input ?? payload.arguments);
        calls.set(payload.call_id, { name: payload.name, source });
        recentTools.push({ name: payload.name, summary: cut(source), at: entry.timestamp });
      } else if (payload.type === "custom_tool_call_output" || payload.type === "function_call_output") {
        const call = calls.get(payload.call_id);
        if (!call) continue;
        const parts = Array.isArray(payload.output) ? payload.output.map((part: any) => part.text) : [payload.output];
        for (const [, tool, reason] of parts.join("\n").matchAll(denial)) {
          const key = JSON.stringify([payload.call_id, reason]);
          if (refused.has(key)) continue;
          refused.add(key);
          denied.push({ tool: tool ?? call.name, input: cut(call.source) });
        }
      }
    } else if (entry.type === "event_msg") {
      if (payload.type === "task_started") {
        rested = false;
        apiError = undefined;
      } else if (payload.type === "turn_aborted") {
        rested = false;
      } else if (payload.type === "item_completed") {
        rested = false;
        if (payload.item.type === "FileChange") {
          const paths = Object.keys(payload.item.changes).join(" ");
          recentTools.push({ name: "apply_patch", summary: cut(paths), at: entry.timestamp });
        }
      } else if (payload.type === "task_complete") {
        const message = payload.last_agent_message;
        if (payload.error != null) {
          apiError = {};
          // Neither what was said before the error nor what the session held is how it ended.
          lastMessage = context = undefined;
          rested = false;
        } else {
          if (typeof message === "string") lastMessage = message;
          rested = typeof message === "string";
        }
      } else if (payload.type === "token_count" && payload.info) {
        total = totalOf(entry) ?? total;
        uncounted = false;
        const used = payload.info.last_token_usage?.input_tokens;
        const window = payload.info.model_context_window;
        context = Number.isFinite(used) && Number.isFinite(window) ? { used, window } : undefined;
      }
    }
  }
  const tokens = total && (!before || earlier) ? spent(total, earlier) : undefined;
  const startReasoning = before ? (earlier as any)?.reasoning_output_tokens : 0;
  const endReasoning = (total as any)?.reasoning_output_tokens;
  const reasoningOutputTokens = tokens && Number.isSafeInteger(startReasoning) && startReasoning >= 0 &&
    Number.isSafeInteger(endReasoning) && endReasoning >= 0 && endReasoning - startReasoning >= 0 &&
    endReasoning - startReasoning <= tokens.output ? endReasoning - startReasoning : undefined;
  const [model, ...others] = new Set(responses.values());
  const direction: Direction = {
    todos: [],
    ...(lastMessage !== undefined && { lastMessage }),
    ...(context && !unfinished && { context }),
    ...(tokens && { tokens }),
    ...(reasoningOutputTokens !== undefined && { reasoningOutputTokens }),
    recentTools: recentTools.slice(-10),
    denied: denied.slice(-10),
    refusedCalls: refused.size,
    modelCalls: responses.size,
    ...(typeof model === "string" && !others.length && { model }),
    ...(apiError && { apiError }),
  };
  return { direction, endsWithMessage: rested && !unfinished, partial: uncounted || unfinished };
}

/**
 * The windows that two sets of readings give together, in either order. Each window's later reading wins, and one that
 * the newest reading lacks stays until its reset has passed at that reading's time.
 */
export function mergeCodexWindows(a: CodexWindow[], b: CodexWindow[]): CodexWindow[] {
  const all = [...a, ...b];
  const newest = Math.max(...all.map((row) => Date.parse(row.observedAt)));
  // Two readings of one instant are told apart by their values, so that the order of the inputs does not.
  const later = (x: CodexWindow, y: CodexWindow) =>
    Date.parse(x.observedAt) - Date.parse(y.observedAt) ||
    x.usedPercent - y.usedPercent ||
    Date.parse(x.resetsAt) - Date.parse(y.resetsAt) ||
    x.windowMinutes - y.windowMinutes;
  return (["primary", "secondary"] as const).flatMap((window) => {
    const [last] = all.filter((row) => row.window === window).sort((x, y) => later(y, x));
    const kept = last && (Date.parse(last.observedAt) === newest || Date.parse(last.resetsAt) > newest);
    return kept ? [last] : [];
  });
}

/** The windows of one `token_count` entry, or none if any of them is malformed. */
function windowsOf(entry: any): CodexWindow[] {
  if (entry?.type !== "event_msg" || entry.payload?.type !== "token_count") return [];
  const observed = new Date(typeof entry.timestamp === "string" ? entry.timestamp : NaN);
  if (!Number.isFinite(observed.getTime())) return [];
  const windows: CodexWindow[] = [];
  for (const window of ["primary", "secondary"] as const) {
    const given = entry.payload.rate_limits?.[window];
    if (given === null || given === undefined) continue;
    const { used_percent: usedPercent, window_minutes: windowMinutes, resets_at: seconds } = given;
    const reset = new Date(typeof seconds === "number" ? seconds * 1000 : NaN);
    if (!(Number.isFinite(usedPercent) && usedPercent >= 0)) return [];
    if (!(Number.isFinite(windowMinutes) && windowMinutes > 0) || !Number.isFinite(reset.getTime())) return [];
    windows.push({ window, usedPercent, windowMinutes, resetsAt: reset.toISOString(), observedAt: observed.toISOString() });
  }
  return windows;
}

/** The allowance that a session file recorded, if any. Nothing else of an entry is kept. */
export async function readCodexWindows(path: string): Promise<CodexWindow[] | undefined> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch {
    return undefined;
  }
  let windows: CodexWindow[] = [];
  for (const line of text.split("\n")) {
    let entry: unknown;
    try {
      entry = JSON.parse(line);
    } catch {
      continue; // a killed session can end in half a line
    }
    const read = windowsOf(entry);
    if (read.length) windows = mergeCodexWindows(windows, read);
  }
  return windows.length ? windows : undefined;
}

async function read(path: string, from: number, to?: number): Promise<Parsed & { size: number } | undefined> {
  try {
    const file = await readFile(path);
    const end = to ?? file.length;
    if (end < from || end > file.length) return undefined;
    const before = file.subarray(0, from).toString("utf8");
    return { ...parse(before, file.subarray(from, end).toString("utf8")), size: file.length };
  } catch {
    // A failure hides the panel and nothing else (ADR 0012).
    return undefined;
  }
}

/** `readTranscript` of a Codex session file. */
export async function readCodexTranscript(
  path: string,
  from = 0,
  to?: number,
): Promise<{ direction: Direction; endsWithMessage: boolean; size: number } | undefined> {
  const parsed = await read(path, from, to);
  return parsed && { direction: parsed.direction, endsWithMessage: parsed.endsWithMessage, size: parsed.size };
}

export async function readCodexDirection(path: string, from = 0, to?: number): Promise<Direction | undefined> {
  return (await read(path, from, to))?.direction;
}

/** `readSettlement` of a Codex session file. */
export async function readCodexSettlement(path: string, from = 0): Promise<SettlementReading | undefined> {
  const parsed = await read(path, from);
  if (!parsed) return undefined;
  const { direction, partial } = parsed;
  const { model, tokens } = direction;
  if (!tokens) return direction;
  return { ...direction, ...(model !== undefined && { modelParts: [{ model, tokens }] }), lowerBound: partial };
}
