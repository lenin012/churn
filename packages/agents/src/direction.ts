import { readFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import type { AllowanceRejection, Direction, ModelPart, SettlementReading, TokenCounts } from "@churn/contracts";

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

// What a session of each family is taken to hold. The window depends on the account, which the transcript does not
// show: sessions of the first three families have passed 200,000 tokens on the owner's. A model that is not listed
// has an unknown one.
const contextWindows: [RegExp, number][] = [
  [/^claude-(fable|opus|sonnet)-/, 500_000],
  [/^claude-haiku-/, 200_000],
];

function readContext({ model, usage }: any): Direction["context"] {
  const window = contextWindows.find(([name]) => name.test(model))?.[1];
  const counts = [usage?.input_tokens, usage?.cache_read_input_tokens ?? 0, usage?.cache_creation_input_tokens ?? 0];
  if (!window || !counts.every(Number.isFinite)) return undefined;
  return { used: counts[0] + counts[1] + counts[2], window };
}

function readTokens(usage: any): TokenCounts | undefined {
  const counts = {
    input: usage?.input_tokens,
    cacheRead: usage?.cache_read_input_tokens ?? 0,
    cacheCreation: usage?.cache_creation_input_tokens ?? 0,
    output: usage?.output_tokens,
  };
  return Object.values(counts).every(Number.isFinite) ? counts : undefined;
}

function readLifetimes(usage: any, total: number): Direction["cacheLifetimes"] {
  const fiveMinutes = usage?.cache_creation?.ephemeral_5m_input_tokens;
  const oneHour = usage?.cache_creation?.ephemeral_1h_input_tokens;
  if (!Number.isFinite(fiveMinutes) || !Number.isFinite(oneHour) || fiveMinutes + oneHour > total) return undefined;
  return { fiveMinutes, oneHour };
}

export interface TimedUsage extends ModelPart {
  timestamp: string;
}

/** Read the last complete usage snapshot of each main-conversation response. */
export function readTimedUsage(transcriptPath: string): TimedUsage[] | undefined {
  try {
    const lines = readFileSync(transcriptPath, "utf8").split("\n");
    lines.pop();
    const responses = new Map<string, { timestamp: unknown; part: ModelPart }>();
    for (const line of lines) {
      const entry = JSON.parse(line);
      if (entry.type !== "assistant" || entry.isSidechain || entry.isApiErrorMessage === true ||
          entry.message?.model === "<synthetic>") continue;
      const { id, model, usage } = entry.message ?? {};
      const tokens = readTokens(usage);
      if (typeof id !== "string" || !tokens) continue;
      const cacheLifetimes = readLifetimes(usage, tokens.cacheCreation);
      responses.set(id, {
        timestamp: entry.timestamp,
        part: { model: typeof model === "string" && model ? model : null, tokens, ...(cacheLifetimes && { cacheLifetimes }) },
      });
    }
    return [...responses.values()].flatMap(({ timestamp, part }) =>
      typeof timestamp === "string" && Number.isFinite(Date.parse(timestamp)) ? [{ timestamp, ...part }] : []);
  } catch {
    return undefined;
  }
}

function parse(text: string): { direction: Direction; endsWithMessage: boolean } {
  const todos = new Map<string, Direction["todos"][number]>();
  const calls = new Map<string, { name: string; input: any }>();
  const recentTools: Direction["recentTools"] = [];
  const denied: Direction["denied"] = [];
  const refused = new Set<string>();
  // One message is written as several lines, each with its usage so far.
  const usage = new Map<string, TokenCounts & { lifetimes: Direction["cacheLifetimes"] }>();
  // The model that each real response names, by message ID.
  const responses = new Map<string, unknown>();
  let lastMessage: string | undefined;
  let lastMessageId: string | undefined;
  // Whether the last work was an assistant's text. Metadata entries are not work.
  let rested = false;

  let apiError: Direction["apiError"];
  let context: Direction["context"];

  // The piece after the last newline is empty, or a line Claude Code is still writing.
  const lines = text.split("\n");
  const unfinished = lines.pop() !== "";
  for (const line of lines) {
    const entry = JSON.parse(line);
    const content = entry.message?.content;
    // A sidechain's work counts too, though nothing else of it is read.
    if (entry.type === "assistant" || entry.type === "user") rested = false;
    if (entry.isSidechain) continue;
    if (entry.type === "assistant") {
      if (entry.isApiErrorMessage === true) {
        const rejection = readRejection(entry);
        apiError = { ...(rejection && { rejection }) };
        // Neither the error's text nor what was said before it is how the session ended.
        lastMessage = lastMessageId = context = undefined;
        continue;
      }
      apiError = undefined;
      context = readContext(entry.message);
      const id = entry.message?.id;
      const counts = readTokens(entry.message?.usage);
      if (typeof id === "string" && counts) {
        usage.set(id, { ...counts, lifetimes: readLifetimes(entry.message.usage, counts.cacheCreation) });
      }
      if (typeof id === "string" && entry.message.model !== "<synthetic>") responses.set(id, entry.message.model);
    }
    if (!Array.isArray(content)) continue;
    for (const block of content) {
      if (entry.type === "assistant" && block.type === "text") {
        // One message is written as one line per block.
        lastMessage = entry.message.id === lastMessageId ? `${lastMessage}\n\n${block.text}` : block.text;
        lastMessageId = entry.message.id;
        rested = true;
      } else if (block.type === "tool_use") {
        rested = false;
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
        if (entry.toolDenialKind === "permission-rule") {
          denied.push({ tool: call.name, input: summarize(call.input) });
          refused.add(block.tool_use_id);
        }
        const id = call.name === "TaskCreate" && entry.toolUseResult?.task?.id;
        if (id) todos.set(id, { text: call.input.subject, status: "pending" });
      }
    }
  }
  let tokens: TokenCounts | undefined;
  let cacheLifetimes: Direction["cacheLifetimes"];
  for (const counts of usage.values()) {
    tokens ??= { input: 0, cacheRead: 0, cacheCreation: 0, output: 0 };
    tokens.input += counts.input;
    tokens.cacheRead += counts.cacheRead;
    tokens.cacheCreation += counts.cacheCreation;
    tokens.output += counts.output;
    if (!counts.lifetimes) continue;
    cacheLifetimes ??= { fiveMinutes: 0, oneHour: 0 };
    cacheLifetimes.fiveMinutes += counts.lifetimes.fiveMinutes;
    cacheLifetimes.oneHour += counts.lifetimes.oneHour;
  }
  const [model, ...others] = new Set(responses.values());
  const direction = {
    todos: [...todos.values()],
    ...(lastMessage !== undefined && { lastMessage }),
    ...(context && !unfinished && { context }),
    ...(tokens && { tokens }),
    recentTools: recentTools.slice(-10),
    denied: denied.slice(-10),
    refusedCalls: refused.size,
    modelCalls: responses.size,
    ...(typeof model === "string" && !others.length && { model }),
    ...(cacheLifetimes && { cacheLifetimes }),
    // The unfinished line may be model output after the error, so it confirms no rejection.
    ...(apiError && { apiError: unfinished ? {} : apiError }),
  };
  return { direction, endsWithMessage: rested && !unfinished };
}

const kinds = ["input", "cacheRead", "cacheCreation", "output"] as const;
const noTokens = (): TokenCounts => ({ input: 0, cacheRead: 0, cacheCreation: 0, output: 0 });
const isCount = (value: unknown) => Number.isSafeInteger(value) && (value as number) >= 0;

/** The session's running totals, of every request that it made. `parts` is absent when they are not split by model. */
interface Totals {
  tokens: TokenCounts;
  parts?: ModelPart[];
}

function readCounts(raw: any): Omit<ModelPart, "model"> | undefined {
  const tokens = {
    input: raw?.inputTokens,
    cacheRead: raw?.cacheReadInputTokens,
    cacheCreation: raw?.cacheCreationInputTokens,
    output: raw?.outputTokens,
  };
  if (!Object.values(tokens).every(isCount)) return undefined;
  const fiveMinutes = raw.cacheCreationEphemeral5mInputTokens;
  if (!isCount(fiveMinutes) || fiveMinutes > tokens.cacheCreation) return { tokens };
  return { tokens, cacheLifetimes: { fiveMinutes, oneHour: tokens.cacheCreation - fiveMinutes } };
}

function readState(state: any): Totals | undefined {
  if (state.modelUsage === undefined) {
    const counts = readCounts(state);
    return counts && { tokens: counts.tokens };
  }
  if (typeof state.modelUsage !== "object" || state.modelUsage === null) return undefined;
  const tokens = noTokens();
  const parts: ModelPart[] = [];
  for (const [model, raw] of Object.entries(state.modelUsage)) {
    const counts = readCounts(raw);
    if (!counts) return undefined;
    for (const kind of kinds) tokens[kind] += counts.tokens[kind];
    parts.push({ model: model || null, ...counts });
  }
  return { tokens, parts };
}

/** The totals of the last `cost-state` entry, unless the text shows that they may not be all. */
function readTotals(text: string): Totals | undefined {
  const lines = text.split("\n");
  if (lines.pop() !== "") return undefined;
  try {
    let state: unknown;
    let stale = false;
    for (const line of lines) {
      const entry = JSON.parse(line);
      if (entry.type === "cost-state") {
        state = entry;
        stale = false;
      } else if (entry.type === "assistant" && entry.message?.usage && entry.isApiErrorMessage !== true) {
        stale = true;
      }
    }
    return state && !stale ? readState(state) : undefined;
  } catch {
    return undefined;
  }
}

function minus(end: TokenCounts, start: TokenCounts): TokenCounts | undefined {
  const counts = noTokens();
  for (const kind of kinds) counts[kind] = end[kind] - start[kind];
  return kinds.every((kind) => counts[kind] >= 0) ? counts : undefined;
}

/** What was used between two totals, or nothing if the counts started again in between. */
function difference(end: Totals, start: Totals): Totals | undefined {
  const tokens = minus(end.tokens, start.tokens);
  if (!tokens) return undefined;
  if (!end.parts || !start.parts) return { tokens };
  const before = new Map(start.parts.map((part) => [part.model, part]));
  const parts: ModelPart[] = [];
  for (const { model, tokens: total, cacheLifetimes: split } of end.parts) {
    const old = before.get(model);
    before.delete(model);
    const counts = minus(total, old?.tokens ?? noTokens());
    if (!counts) return undefined;
    const was = old ? old.cacheLifetimes : { fiveMinutes: 0, oneHour: 0 };
    const cacheLifetimes = split && was &&
      { fiveMinutes: split.fiveMinutes - was.fiveMinutes, oneHour: split.oneHour - was.oneHour };
    if (cacheLifetimes && (cacheLifetimes.fiveMinutes < 0 || cacheLifetimes.oneHour < 0)) return undefined;
    if (kinds.some((kind) => counts[kind])) {
      parts.push({ model, tokens: counts, ...(cacheLifetimes && { cacheLifetimes }) });
    }
  }
  return before.size ? undefined : { tokens, parts };
}

/**
 * The reading that settles a launch, which began when the file had `from` bytes. Its tokens are the growth of the
 * session's totals over the launch. Without totals that can be trusted they are the transcript's, as a lower bound.
 */
export async function readSettlement(transcriptPath: string, from = 0): Promise<SettlementReading | undefined> {
  try {
    const transcript = await readFile(transcriptPath);
    if (transcript.length < from) return undefined;
    const text = transcript.subarray(from).toString("utf8");
    const { direction } = parse(text);
    const own = direction.tokens;
    const end = readTotals(text);
    const start = from ? readTotals(transcript.subarray(0, from).toString("utf8")) : { tokens: noTokens(), parts: [] };
    const spent = end && start && difference(end, start);
    if (!spent || (own && kinds.some((kind) => spent.tokens[kind] < own[kind]))) {
      return { ...direction, ...(own && { lowerBound: true }) };
    }
    if (!own && kinds.every((kind) => !spent.tokens[kind])) return direction;
    const parts = spent.parts?.length ? spent.parts : undefined;
    const splits = parts?.flatMap((part) => part.cacheLifetimes ?? []);
    const cacheLifetimes = splits && splits.length === parts!.length
      ? splits.reduce((sum, split) =>
          ({ fiveMinutes: sum.fiveMinutes + split.fiveMinutes, oneHour: sum.oneHour + split.oneHour }))
      : direction.cacheLifetimes;
    // With only one end split, the total may hold tokens of any other model that this end names.
    const mixed = !spent.parts && (end.parts ?? start.parts)?.some((part) => part.model !== direction.model);
    const { model, ...rest } = direction;
    return {
      ...rest,
      ...(model !== undefined && !mixed && { model }),
      tokens: spent.tokens,
      ...(cacheLifetimes && { cacheLifetimes }),
      ...(parts && { modelParts: parts }),
      lowerBound: false,
    };
  } catch {
    return undefined;
  }
}

/**
 * One reading of a transcript. `from` is its length in bytes before a launch resumed it, so that only that launch is
 * read, and `to` is where a later launch began, so that reading stops there; `size` is the length of the whole file as
 * read.
 */
export async function readTranscript(
  transcriptPath: string,
  from = 0,
  to?: number,
): Promise<{ direction: Direction; endsWithMessage: boolean; size: number } | undefined> {
  try {
    const transcript = await readFile(transcriptPath);
    const end = to ?? transcript.length;
    if (end < from || end > transcript.length) return undefined;
    return { ...parse(transcript.subarray(from, end).toString("utf8")), size: transcript.length };
  } catch {
    // The format is not documented; a failure hides the panel and nothing else (ADR 0012).
    return undefined;
  }
}

export async function readDirection(transcriptPath: string, from = 0, to?: number): Promise<Direction | undefined> {
  return (await readTranscript(transcriptPath, from, to))?.direction;
}
