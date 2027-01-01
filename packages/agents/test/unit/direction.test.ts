import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createClaudeCodeAdapter, readDirection, readSettlement, readTimedUsage, readTranscript } from "../../src/index.ts";

const sample = fileURLToPath(new URL("../fixtures/session.jsonl", import.meta.url));
const { direction } = createClaudeCodeAdapter({});

function transcript(text: string): string {
  const path = join(mkdtempSync(join(tmpdir(), "churn-agents-")), "session.jsonl");
  writeFileSync(path, text);
  return path;
}

test("reads the direction from a real session", async (t) => {
  t.assert.snapshot(await direction(sample));
});

test("lists calls a permission rule refused", async () => {
  const lines = [
    { type: "assistant", timestamp: "t1", message: { id: "m1", content: [{ type: "tool_use", id: "a", name: "Bash", input: { command: "git push" } }] } },
    { type: "user", toolDenialKind: "permission-rule", message: { content: [{ type: "tool_result", tool_use_id: "a", is_error: true }] } },
    { type: "assistant", timestamp: "t2", message: { id: "m2", content: [{ type: "tool_use", id: "b", name: "Bash", input: { command: "ls" } }] } },
    { type: "user", toolDenialKind: "user-rejected", message: { content: [{ type: "tool_result", tool_use_id: "b", is_error: true }] } },
  ];
  const result = await direction(transcript(lines.map((l) => `${JSON.stringify(l)}\n`).join("")));
  assert.deepEqual(result?.denied, [{ tool: "Bash", input: "git push" }]);
});

test("ignores a line that is still being written", async () => {
  const whole = await direction(sample);
  assert.deepEqual(await direction(transcript(`${readFileSync(sample, "utf8")}{"type":"assi`)), whole);
});

const jsonl = (...entries: object[]) => entries.map((entry) => `${JSON.stringify(entry)}\n`).join("");

const at = "2026-11-27T10:00:00.000Z";
const atSeconds = Date.parse(at) / 1000;
const quota = { status: "rejected", rateLimitType: "five_hour", resetsAt: atSeconds + 3600 };

const said = (text: string, extra: object = {}) => ({
  type: "assistant",
  timestamp: at,
  message: { id: "m1", content: [{ type: "text", text }] },
  ...extra,
});
const limit = (extra: object) =>
  said("You've hit your session limit", { isApiErrorMessage: true, error: "rate_limit", apiErrorStatus: 429, ...extra });
const tool = {
  type: "assistant",
  timestamp: at,
  message: { id: "m2", content: [{ type: "tool_use", id: "a", name: "Bash", input: { command: "ls" } }] },
};

test("confirms a rejection in either shape and window", async () => {
  const resetsAt = "2026-11-27T11:00:00.000Z";
  const direct = await direction(transcript(jsonl(limit({ quotaLimits: quota }))));
  assert.deepEqual(direct?.apiError, { rejection: { window: "session", resetsAt } });
  const nested = limit({ apiErrorParams: { rate_limit_info: { ...quota, rateLimitType: "seven_day" } } });
  assert.deepEqual((await direction(transcript(jsonl(nested))))?.apiError, { rejection: { window: "weekly_all", resetsAt } });
});

test("never takes an API error or what came before it as the last message", async () => {
  const result = await direction(transcript(jsonl(said("OUTCOME: done"), limit({ quotaLimits: quota }))));
  assert.equal(result?.lastMessage, undefined);
  assert.ok(result?.apiError?.rejection);
});

test("does not confirm other errors", async () => {
  const others = [
    {},
    { quotaLimits: { ...quota, status: "allowed" } },
    { quotaLimits: { ...quota, status: "allowed_warning" } },
    { quotaLimits: { ...quota, rateLimitType: "seven_day_opus" } },
    { quotaLimits: { ...quota, rateLimitType: "unknown" } },
    { quotaLimits: { ...quota, resetsAt: undefined } },
    { quotaLimits: { ...quota, resetsAt: String(quota.resetsAt) } },
    { quotaLimits: { ...quota, resetsAt: atSeconds } },
    { quotaLimits: { ...quota, resetsAt: atSeconds + 8 * 24 * 3600 + 1 } },
    { quotaLimits: quota, timestamp: undefined },
  ];
  for (const extra of others) {
    const result = await direction(transcript(jsonl(limit(extra))));
    assert.deepEqual(result?.apiError, {}, JSON.stringify(extra));
  }
});

test("drops an API error that model output follows", async () => {
  const error = limit({ quotaLimits: quota });
  const text = await direction(transcript(jsonl(error, said("Going on."))));
  assert.equal(text?.apiError, undefined);
  assert.equal(text?.lastMessage, "Going on.");
  const call = await direction(transcript(jsonl(said("OUTCOME: done"), error, tool)));
  assert.equal(call?.apiError, undefined);
  assert.equal(call?.lastMessage, undefined);
});

test("ignores sidechains when looking for an API error", async () => {
  const side = { isSidechain: true };
  const after = await direction(transcript(jsonl(limit({ quotaLimits: quota }), said("Sub.", side))));
  assert.ok(after?.apiError?.rejection);
  const inside = await direction(transcript(jsonl(said("Main."), limit({ quotaLimits: quota, ...side }))));
  assert.equal(inside?.apiError, undefined);
  assert.equal(inside?.lastMessage, "Main.");
});

test("confirms nothing from an unfinished or damaged transcript", async () => {
  const lines = jsonl(limit({ quotaLimits: quota }));
  assert.deepEqual((await direction(transcript(`${lines}{"type":"assi`)))?.apiError, {});
  assert.equal(await direction(transcript(`${lines}not json\n`)), undefined);
  assert.equal((await direction(transcript(lines.slice(0, -1))))?.apiError, undefined);
});

test("gives undefined for a damaged or missing transcript", async () => {
  assert.equal(await direction(transcript("not json\n")), undefined);
  assert.equal(await direction(transcript("null\n")), undefined);
  assert.equal(await direction("/nonexistent/session.jsonl"), undefined);
});

const used = { input_tokens: 10, cache_read_input_tokens: 70_000, cache_creation_input_tokens: 5_000, output_tokens: 9 };
const turn = (text: string, usage: object | undefined = used, model = "claude-sonnet-9") =>
  jsonl(said(text, { message: { id: text, model, content: [{ type: "text", text }], usage } }));

test("a resumed attempt reads nothing of the attempts before it", async () => {
  for (const earlier of [turn("OUTCOME: done"), jsonl(limit({ quotaLimits: quota }))]) {
    const path = transcript(earlier);
    const from = statSync(path).size;
    const nothing = { todos: [], recentTools: [], denied: [], refusedCalls: 0, modelCalls: 0 };
    assert.deepEqual(await readDirection(path, from), nothing);
    appendFileSync(path, turn("Näxt.\nOUTCOME: failed"));
    const result = (await readDirection(path, from))!;
    assert.equal(result.lastMessage, "Näxt.\nOUTCOME: failed");
    assert.equal(result.apiError, undefined);
    assert.deepEqual(result.context, { used: 75_010, window: 500_000 });
  }
});

test("context that is incomplete or of an unknown model is not given", async () => {
  const contextOf = async (text: string) => (await direction(transcript(text)))!.context;
  assert.equal(await contextOf(jsonl(said("a"))), undefined);
  assert.equal(await contextOf(turn("a", used, "other-1")), undefined);
  assert.equal(await contextOf(`${turn("a")}{"type":`), undefined);
  assert.equal(await contextOf(turn("a") + jsonl(limit({ quotaLimits: quota }))), undefined);
});

const spent = (id: string, input: number, output: number, extra: object = {}) =>
  said(id, {
    message: {
      id,
      model: "claude-sonnet-9",
      content: [{ type: "text", text: id }],
      usage: { input_tokens: input, cache_read_input_tokens: 2, cache_creation_input_tokens: 3, output_tokens: output },
    },
    ...extra,
  });

const call = (id: string) => ({
  type: "assistant",
  timestamp: at,
  message: { id: `m-${id}`, content: [{ type: "tool_use", id, name: "Bash", input: { command: id } }] },
});
const refusal = (id: string, kind: string | undefined = "permission-rule") => ({
  type: "user",
  ...(kind && { toolDenialKind: kind }),
  message: { content: [{ type: "tool_result", tool_use_id: id, is_error: true }] },
});

test("counts each message's tokens once, as its last line gives them", async () => {
  const result = await direction(transcript(jsonl(spent("a", 10, 1), spent("a", 10, 7), spent("b", 20, 5))));
  assert.deepEqual(result?.tokens, { input: 30, cacheRead: 4, cacheCreation: 6, output: 12 });
  assert.deepEqual(result?.context, { used: 25, window: 500_000 });
});

test("counts no tokens of a sidechain or an API error", async () => {
  const lines = jsonl(
    spent("a", 10, 1),
    spent("side", 100, 100, { isSidechain: true }),
    spent("error", 100, 100, { isApiErrorMessage: true }),
  );
  assert.deepEqual((await direction(transcript(lines)))?.tokens, { input: 10, cacheRead: 2, cacheCreation: 3, output: 1 });
});

test("a reading with an end leaves out what a later launch wrote", async () => {
  const path = transcript(turn("first", used, "claude-opus-9"));
  const from = statSync(path).size;
  appendFileSync(path, turn("mine"));
  const to = statSync(path).size;
  appendFileSync(path, turn("later", used, "claude-haiku-9"));
  const result = await readDirection(path, from, to);
  assert.deepEqual([result?.model, result?.modelCalls, result?.lastMessage], ["claude-sonnet-9", 1, "mine"]);
  assert.equal((await readTranscript(path, from, to))?.size, statSync(path).size);
  assert.equal(await readDirection(path, to, from), undefined);
  assert.equal(await readDirection(path, from, statSync(path).size + 1), undefined);
});

test("counts only the tokens and refusals written after the start", async () => {
  const path = transcript(jsonl(spent("a", 10, 1), call("x"), refusal("x")));
  const from = statSync(path).size;
  appendFileSync(path, jsonl(spent("b", 20, 5), call("y"), refusal("y")));
  const result = await readDirection(path, from);
  assert.deepEqual(result?.tokens, { input: 20, cacheRead: 2, cacheCreation: 3, output: 5 });
  assert.equal(result?.refusedCalls, 1);
});

test("gives no tokens without usage, and zeros for zero usage", async () => {
  assert.equal((await direction(transcript(jsonl(said("a")))))?.tokens, undefined);
  const zero = { input_tokens: 0, output_tokens: 0 };
  assert.deepEqual((await direction(transcript(turn("a", zero))))?.tokens, {
    input: 0,
    cacheRead: 0,
    cacheCreation: 0,
    output: 0,
  });
});

test("counts every distinct call a permission rule refused", async () => {
  const ids = Array.from({ length: 12 }, (_, i) => `c${i}`);
  const lines = jsonl(
    ...ids.flatMap((id) => [call(id), refusal(id)]),
    refusal("c11"),
    call("rejected"),
    refusal("rejected", "user-rejected"),
    call("failed"),
    refusal("failed", ""),
  );
  const result = await direction(transcript(lines));
  assert.equal(result?.refusedCalls, 12);
  assert.equal(result?.denied.length, 10);
});

test("a transcript shorter than where the launch began cannot be read", async () => {
  assert.equal(await readDirection(transcript(turn("a")), 10_000), undefined);
});

const response = (id: string, model = "claude-sonnet-9", cache?: object, extra: object = {}) =>
  said(id, {
    message: {
      id,
      model,
      content: [{ type: "text", text: id }],
      usage: { input_tokens: 1, cache_creation_input_tokens: 10, output_tokens: 1, ...(cache && { cache_creation: cache }) },
    },
    ...extra,
  });
const split = (fiveMinutes: unknown, oneHour: unknown) =>
  ({ ephemeral_5m_input_tokens: fiveMinutes, ephemeral_1h_input_tokens: oneHour });

test("counts each real response of the main conversation once, after the start", async () => {
  const path = transcript(jsonl(response("before", "claude-opus-9")));
  const from = statSync(path).size;
  appendFileSync(path, jsonl(
    response("a"),
    response("a"),
    response("b"),
    response("side", "claude-haiku-9", undefined, { isSidechain: true }),
    response("synthetic", "<synthetic>"),
    response("error", "claude-haiku-9", undefined, { isApiErrorMessage: true }),
  ));
  const result = (await readDirection(path, from))!;
  assert.equal(result.modelCalls, 2);
  assert.equal(result.model, "claude-sonnet-9");
});

test("gives no model when the responses name two", async () => {
  const result = (await direction(transcript(jsonl(response("a"), response("b", "claude-opus-9")))))!;
  assert.equal(result.modelCalls, 2);
  assert.equal(result.model, undefined);
});

test("adds the cache lifetimes that messages record, as each last line gives them", async () => {
  const lifetimesOf = async (...entries: object[]) => (await direction(transcript(jsonl(...entries))))!.cacheLifetimes;
  const whole = [response("a", undefined, split(9, 0)), response("a", undefined, split(4, 6))];
  assert.deepEqual(await lifetimesOf(...whole), { fiveMinutes: 4, oneHour: 6 });
  const partly = [response("b"), response("c", undefined, split(1, 2))];
  assert.deepEqual(await lifetimesOf(...whole, ...partly), { fiveMinutes: 5, oneHour: 8 });
  for (const cache of [undefined, split(5, 6), split("1", 2), split(1, undefined)]) {
    const result = (await direction(transcript(jsonl(response("a", undefined, cache)))))!;
    assert.equal(result.cacheLifetimes, undefined, JSON.stringify(cache));
    assert.equal(result.tokens?.cacheCreation, 10);
  }
});

test("tells no model calls apart from an unreadable transcript", async () => {
  assert.equal((await direction(transcript("")))?.modelCalls, 0);
  assert.equal((await direction(transcript("not json\n")))?.modelCalls, undefined);
});

const metadata = { type: "system", subtype: "turn_duration" };
const endsWithMessage = async (text: string) => (await readTranscript(transcript(text)))?.endsWithMessage;

test("says that a transcript rests on a final message", async () => {
  assert.equal(await endsWithMessage(jsonl(said("OUTCOME: done"))), true);
  assert.equal(await endsWithMessage(jsonl(said("OUTCOME: done"), metadata)), true);
});

test("work after a message, an error or an unfinished line leaves a transcript not resting on it", async () => {
  const report = jsonl(said("OUTCOME: done"));
  const later = [
    jsonl(tool),
    jsonl({ type: "user", message: { content: "Go on." } }),
    jsonl(said("Sub.", { isSidechain: true })),
    jsonl(limit({ quotaLimits: quota })),
    `{"type":"assi`,
  ];
  for (const text of later) assert.equal(await endsWithMessage(report + text), false, text);
  assert.equal(await endsWithMessage(report + jsonl(tool, said("OUTCOME: failed"), metadata)), true);
});

test("a message before where the launch began is not one to rest on", async () => {
  const path = transcript(jsonl(said("OUTCOME: done")));
  const from = statSync(path).size;
  appendFileSync(path, jsonl(metadata));
  const read = (await readTranscript(path, from))!;
  assert.equal(read.endsWithMessage, false);
  assert.equal(read.direction.lastMessage, undefined);
  assert.equal(read.size, statSync(path).size);
});

test("gives no reading of a damaged or truncated transcript", async () => {
  assert.equal(await readTranscript(transcript("not json\n")), undefined);
  assert.equal(await readTranscript(transcript(jsonl(said("a"))), 10_000), undefined);
});

// Of each model: input, cache read, cache creation, output, and the 5-minute part of the creation if it says one.
const modelCounts = ([input, read, creation, output, fiveMinutes]: number[]) => ({
  inputTokens: input,
  cacheReadInputTokens: read,
  cacheCreationInputTokens: creation,
  outputTokens: output,
  ...(fiveMinutes !== undefined && { cacheCreationEphemeral5mInputTokens: fiveMinutes }),
});
const costState = (models: Record<string, number[]>) => ({
  type: "cost-state",
  modelUsage: Object.fromEntries(Object.entries(models).map(([model, counts]) => [model, modelCounts(counts)])),
});
const counts = (input: number, cacheRead: number, cacheCreation: number, output: number) =>
  ({ input, cacheRead, cacheCreation, output });

test("reads timed usage from the last complete snapshot of each real response", () => {
  const later = "2026-11-27T11:00:00.000Z";
  const first = spent("a", 10, 7);
  const last = response("a", "claude-opus-9", split(4, 6), { timestamp: later });
  const unknown = response("unknown", "", undefined, { timestamp: later });
  const untimed = response("untimed", "claude-sonnet-9", undefined, { timestamp: undefined });
  const removed = response("removed", "claude-sonnet-9", undefined, { timestamp: "invalid" });
  const lines = jsonl(
    first, response("removed"), last, unknown, untimed, removed,
    response("side", "claude-sonnet-9", undefined, { isSidechain: true }),
    response("error", "claude-sonnet-9", undefined, { isApiErrorMessage: true }),
    response("synthetic", "<synthetic>"), costState({ "claude-sonnet-9": [100, 0, 0, 100] }),
  );
  const unfinished = JSON.stringify(response("a", "claude-haiku-9"));
  assert.deepEqual(readTimedUsage(transcript(lines + unfinished)), [
    { timestamp: later, model: "claude-opus-9", tokens: counts(1, 0, 10, 1), cacheLifetimes: { fiveMinutes: 4, oneHour: 6 } },
    { timestamp: later, model: null, tokens: counts(1, 0, 10, 1) },
  ]);
});

test("distinguishes empty timed usage from an unreadable transcript", () => {
  assert.deepEqual(readTimedUsage(transcript("")), []);
  assert.deepEqual(readTimedUsage(transcript(jsonl(said("no usage")))), []);
  assert.equal(readTimedUsage(transcript("not json\n")), undefined);
  assert.equal(readTimedUsage("/nonexistent/session.jsonl"), undefined);
});

test("settles on the session's totals, helpers included", async () => {
  const path = transcript(jsonl(
    spent("a", 10, 1),
    call("x"),
    refusal("x"),
    costState({ "claude-sonnet-9": [15, 60, 30, 6, 30], "": [5, 0, 0, 1, 0] }),
  ));
  const result = (await readSettlement(path))!;
  assert.deepEqual(result.tokens, counts(20, 60, 30, 7));
  assert.deepEqual(result.modelParts, [
    { model: "claude-sonnet-9", tokens: counts(15, 60, 30, 6), cacheLifetimes: { fiveMinutes: 30, oneHour: 0 } },
    { model: null, tokens: counts(5, 0, 0, 1), cacheLifetimes: { fiveMinutes: 0, oneHour: 0 } },
  ]);
  assert.deepEqual(result.cacheLifetimes, { fiveMinutes: 30, oneHour: 0 });
  assert.equal(result.lowerBound, false);
  // Everything else is the transcript's.
  const { tokens, cacheLifetimes, modelParts, lowerBound, ...rest } = result;
  const { tokens: transcriptTokens, ...own } = (await readDirection(path))!;
  assert.deepEqual(rest, own);
  assert.equal(own.lastMessage, "a");
  assert.equal(own.refusedCalls, 1);
});

test("settles a resumed session on what the launch added", async () => {
  const idle = [4, 0, 0, 4];
  const path = transcript(jsonl(
    spent("a", 10, 1),
    costState({ "claude-sonnet-9": [10, 2, 3, 1, 1], "claude-opus-9": idle }),
  ));
  const from = statSync(path).size;
  appendFileSync(path, jsonl(
    spent("b", 20, 5),
    costState({ "claude-sonnet-9": [40, 8, 10, 9, 5], "claude-opus-9": idle, "claude-haiku-9": [1, 0, 0, 1] }),
  ));
  const result = (await readSettlement(path, from))!;
  assert.deepEqual(result.tokens, counts(31, 6, 7, 9));
  assert.deepEqual(result.modelParts, [
    { model: "claude-sonnet-9", tokens: counts(30, 6, 7, 8), cacheLifetimes: { fiveMinutes: 4, oneHour: 3 } },
    { model: "claude-haiku-9", tokens: counts(1, 0, 0, 1) },
  ]);
  // One part has no split, and the transcript recorded none.
  assert.equal(result.cacheLifetimes, undefined);
  assert.equal(result.lowerBound, false);
});

test("marks the transcript's counts as a lower bound when the totals cannot be trusted", async () => {
  const big = costState({ "claude-sonnet-9": [1000, 1000, 1000, 1000] });
  const malformed = { type: "cost-state", modelUsage: { "claude-sonnet-9": modelCounts([-1, 0, 0, 0]) } };
  const run = spent("b", 20, 5);
  const cases: [string, string, string][] = [
    ["no snapshot", "", jsonl(run)],
    ["absent baseline", jsonl(spent("a", 10, 1)), jsonl(run, big)],
    ["stale baseline", jsonl(big, spent("a", 10, 1)), jsonl(run, big)],
    ["stale snapshot", "", jsonl(big, run)],
    ["stale after a sidechain", "", jsonl(run, big, spent("side", 1, 1, { isSidechain: true }))],
    ["malformed snapshot", "", jsonl(run, big, malformed)],
    ["total below the transcript", "", jsonl(run, costState({ "claude-sonnet-9": [19, 2, 3, 5] }))],
    ["reset", jsonl(big), jsonl(run, costState({ "claude-sonnet-9": [500, 500, 500, 500] }))],
    ["missing model", jsonl(big), jsonl(run, costState({ "claude-opus-9": [2000, 2000, 2000, 2000] }))],
    ["unfinished last line", "", `${jsonl(run, big)}{"type":"assi`],
  ];
  for (const [name, before, after] of cases) {
    const path = transcript(before + after);
    const from = Buffer.byteLength(before);
    const own = await readDirection(path, from);
    assert.deepEqual(own?.tokens, counts(20, 2, 3, 5), name);
    assert.deepEqual(await readSettlement(path, from), { ...own, lowerBound: true }, name);
  }
});

test("never counts totals that were written before the launch", async () => {
  const path = transcript(jsonl(spent("a", 10, 1), costState({ "claude-sonnet-9": [10, 2, 3, 1] })));
  const from = statSync(path).size;
  appendFileSync(path, jsonl(metadata));
  assert.deepEqual(await readSettlement(path, from), await readDirection(path, from));
});

test("settles nothing of a shortened transcript, and marks nothing without usage", async () => {
  assert.equal(await readSettlement(transcript(jsonl(said("a"))), 10_000), undefined);
  const result = (await readSettlement(transcript(jsonl(said("a")))))!;
  assert.equal(result.tokens, undefined);
  assert.equal(result.lowerBound, undefined);
});

test("gives totals that are not split by model without parts", async () => {
  const total = { type: "cost-state", ...modelCounts([30, 4, 6, 8]) };
  const whole = (await readSettlement(transcript(jsonl(spent("a", 10, 1), total))))!;
  assert.deepEqual(whole.tokens, counts(30, 4, 6, 8));
  assert.equal(whole.modelParts, undefined);
  assert.equal(whole.lowerBound, false);

  const path = transcript(jsonl(total));
  const from = statSync(path).size;
  appendFileSync(path, jsonl(spent("b", 20, 5), costState({ "claude-sonnet-9": [60, 8, 12, 16] })));
  const added = (await readSettlement(path, from))!;
  assert.deepEqual(added.tokens, counts(30, 4, 6, 8));
  assert.equal(added.modelParts, undefined);
  assert.equal(added.model, "claude-sonnet-9");
});

test("names no model for an unsplit total that may hold another model's tokens", async () => {
  const total = (...of: number[]) => ({ type: "cost-state", ...modelCounts(of) });
  const split = (...of: number[]) => costState({ "claude-sonnet-9": of, "claude-haiku-9": [1, 0, 0, 1] });
  for (const [before, after] of [[total(1, 0, 0, 1), split(60, 8, 12, 16)], [split(1, 0, 0, 1), total(60, 8, 12, 16)]]) {
    const path = transcript(jsonl(before!));
    const from = statSync(path).size;
    appendFileSync(path, jsonl(spent("b", 20, 5), after!));
    const result = (await readSettlement(path, from))!;
    assert.equal(result.lowerBound, false);
    assert.equal(result.modelParts, undefined);
    assert.equal(result.model, undefined);
  }
});

test("reads the direction of a transcript with totals as before", async () => {
  const lines = jsonl(spent("a", 10, 1));
  const state = jsonl(costState({ "claude-sonnet-9": [1000, 1000, 1000, 1000] }));
  assert.deepEqual(await direction(transcript(lines + state)), await direction(transcript(lines)));
});
