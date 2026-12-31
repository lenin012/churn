import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { HOOK_DENIAL } from "../../src/codex-direction.ts";
import { readCodexDirection, readCodexSettlement, readCodexTranscript } from "../../src/index.ts";

const fixture = (name: string) =>
  readFileSync(fileURLToPath(new URL(`../fixtures/codex/${name}.jsonl`, import.meta.url)), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as { prompt: number; record: object });
const lines = [...fixture("live-sessions"), ...fixture("live-continued-sessions")];

const jsonl = (records: object[]) => records.map((record) => `${JSON.stringify(record)}\n`).join("");
const prompt = (n: number) => jsonl(lines.filter((line) => line.prompt === n).map((line) => line.record));
/** A prompt with the trial's denial marker replaced by the factory's. */
const denials = (n: number) => prompt(n).replaceAll("CXP-HOOK-DENY", HOOK_DENIAL);

function transcript(text: string): string {
  const path = join(mkdtempSync(join(tmpdir(), "churn-agents-")), "rollout.jsonl");
  writeFileSync(path, text);
  return path;
}

const at = "2026-12-31T10:00:00.000Z";
const item = (payload: object) => ({ timestamp: at, type: "response_item", payload });
const event = (payload: object) => ({ timestamp: at, type: "event_msg", payload });
const said = (text: string) => item({ type: "message", role: "assistant", content: [{ type: "output_text", text }] });
const request = (id: string, model = "gpt-6.2-sol") =>
  ({ timestamp: at, type: "token_usage_record", payload: { response_id: id, model } });
const total = (input: number, cached = 0, output = 0) =>
  event({
    type: "token_count",
    info: {
      total_token_usage: { input_tokens: input, cached_input_tokens: cached, output_tokens: output },
      last_token_usage: { input_tokens: input },
      model_context_window: 1000,
    },
  });
const completed = (message: string | null, error?: object) =>
  event({ type: "task_complete", last_agent_message: message, ...(error && { error }) });

test("reads a Sol session", async () => {
  const path = transcript(prompt(1));
  const result = await readCodexTranscript(path);
  assert.deepEqual(result?.direction.tokens, { input: 1383, cacheRead: 37863, cacheCreation: 0, output: 282 });
  assert.equal(result?.direction.model, "gpt-6.2-sol");
  assert.equal(result?.direction.modelCalls, 2);
  assert.deepEqual(result?.direction.context, { used: 10078, window: 475000 });
  assert.ok(result?.direction.lastMessage?.endsWith("CXL-ROLE-planner"));
  assert.deepEqual(result?.direction.recentTools.map((tool) => tool.name), ["exec"]);
  assert.deepEqual(result?.direction.todos, []);
  assert.equal(result?.endsWithMessage, true);
  assert.equal(result?.size, Buffer.byteLength(prompt(1)));

  const settled = await readCodexSettlement(path);
  assert.deepEqual(settled?.modelParts, [{ model: "gpt-6.2-sol", tokens: settled?.tokens }]);
  assert.equal(settled?.lowerBound, false);
});

test("lists the files that a Terra session changed", async () => {
  const result = await readCodexDirection(transcript(prompt(3)));
  assert.deepEqual(result?.tokens, { input: 2100, cacheRead: 50412, cacheCreation: 0, output: 659 });
  assert.ok(result?.recentTools.some((tool) => tool.name === "apply_patch" && tool.summary.includes("add.mjs")));
});

test("reads only what a resumed launch wrote", async () => {
  const from = Buffer.byteLength(prompt(3));
  const path = transcript(prompt(3) + prompt(5));
  const result = await readCodexSettlement(path, from);
  assert.deepEqual(result?.tokens, { input: 770, cacheRead: 47745, cacheCreation: 0, output: 325 });
  assert.ok(!result?.lastMessage?.includes("calcSum"));
  assert.ok(result?.lastMessage?.includes("K_SUM_START"));
  assert.ok(!JSON.stringify(result?.recentTools).includes("add.test.mjs"));

  assert.deepEqual(await readCodexDirection(path, 0, from), await readCodexDirection(transcript(prompt(3))));
});

test("counts a hook denial, but not a hook crash", async () => {
  const result = await readCodexDirection(transcript(denials(6)));
  assert.equal(result?.refusedCalls, 1);
  assert.equal(result?.denied.length, 1);
  assert.equal(result?.denied[0].tool, "exec");
  assert.ok(result?.denied[0].input.includes("hook-deny-D5.txt"));
});

test("counts a denial of a patch and of a nested command", async () => {
  for (const n of [7, 8, 12]) {
    const result = await readCodexDirection(transcript(denials(n)));
    assert.equal(result?.refusedCalls, 1, `prompt ${n}`);
    assert.equal(result?.denied.length, 1, `prompt ${n}`);
  }
});

test("does not take a sandbox refusal for a denial", async () => {
  const result = await readCodexDirection(transcript(prompt(9)));
  assert.deepEqual(result?.denied, []);
  assert.equal(result?.refusedCalls, 0);
});

test("counts one call's denial once for each reason, with the tool that it names", async () => {
  const blocked = `Command blocked by PreToolUse hook: ${HOOK_DENIAL} Bash: git commit is not allowed`;
  const other = `Command blocked by PreToolUse hook: ${HOOK_DENIAL} apply_patch: protected path`;
  const records = [
    item({ type: "function_call", name: "shell", call_id: "a", arguments: "{\"cmd\":\"git commit\"}" }),
    item({ type: "function_call_output", call_id: "a", output: `${blocked}\n${blocked}\n{"error":"${other}"}` }),
  ];
  const result = await readCodexDirection(transcript(jsonl(records)));
  assert.equal(result?.refusedCalls, 2);
  assert.deepEqual(result?.denied, [
    { tool: "Bash", input: "{\"cmd\":\"git commit\"}" },
    { tool: "apply_patch", input: "{\"cmd\":\"git commit\"}" },
  ]);
  assert.deepEqual(result?.recentTools, [{ name: "shell", summary: "{\"cmd\":\"git commit\"}", at }]);
});

test("keeps the last ten calls, each cut to 200 characters", async () => {
  const records = Array.from({ length: 11 }, (_, n) =>
    item({ type: "custom_tool_call", name: `exec${n}`, call_id: `${n}`, input: "x".repeat(300) }));
  const result = await readCodexDirection(transcript(jsonl(records)));
  assert.equal(result?.recentTools.length, 10);
  assert.equal(result?.recentTools[0].name, "exec1");
  assert.equal(result?.recentTools[0].summary.length, 200);
});

test("leaves out the creator's IDs", async () => {
  const text = JSON.stringify(await readCodexSettlement(transcript(prompt(1))));
  assert.ok(!text.includes("00000000-0000-4000-8000-000000000001"));
  assert.ok(!text.includes("00000000-0000-4000-8000-000000000002"));
});

test("reads a failed turn", async () => {
  // Synthetic: the trial saw no failed turn, and did not keep the shape of `error`.
  const records = [request("r1"), said("working"), total(10), completed(null, { any: "thing" })];
  const failed = await readCodexTranscript(transcript(jsonl(records)));
  assert.deepEqual(failed?.direction.apiError, {});
  assert.equal(failed?.direction.lastMessage, undefined);
  assert.equal(failed?.direction.context, undefined);
  assert.equal(failed?.endsWithMessage, false);

  const next = await readCodexDirection(transcript(jsonl([...records, event({ type: "task_started" })])));
  assert.equal(next?.apiError, undefined);
});

test("shows the message of a turn that still runs", async () => {
  const records = [completed("before"), event({ type: "task_started" }), said("working")];
  const result = await readCodexTranscript(transcript(jsonl(records)));
  assert.equal(result?.direction.lastMessage, "working");
  assert.equal(result?.endsWithMessage, false);
});

test("marks tokens that may leave out a request", async () => {
  const counted = [request("r1"), total(10)];
  const after = await readCodexSettlement(transcript(jsonl([...counted, request("r2", "gpt-6.1-terra")])));
  assert.equal(after?.lowerBound, true);
  assert.equal(after?.model, undefined);
  assert.equal(after?.modelParts, undefined);

  const unfinished = await readCodexSettlement(transcript(`${jsonl(counted)}{"type":"resp`));
  assert.equal(unfinished?.lowerBound, true);
  assert.equal(unfinished?.context, undefined);
  assert.equal(unfinished?.tokens?.input, 10);
});

test("leaves out tokens that it cannot work out", async () => {
  const before = jsonl([said("no total yet")]);
  const without = await readCodexSettlement(transcript(before + jsonl([total(10)])), Buffer.byteLength(before));
  assert.equal(without?.tokens, undefined);
  assert.equal(without?.lowerBound, undefined);

  const larger = jsonl([total(20)]);
  const shrunk = await readCodexDirection(transcript(larger + jsonl([total(10)])), Buffer.byteLength(larger));
  assert.equal(shrunk?.tokens, undefined);
});

test("does not throw on a transcript that it cannot read", async () => {
  const missing = join(tmpdir(), "churn-no-such-rollout.jsonl");
  const shortened = transcript(prompt(1));
  truncateSync(shortened, 10);
  for (const read of [readCodexTranscript, readCodexDirection, readCodexSettlement]) {
    assert.equal(await read(missing), undefined);
    assert.equal(await read(shortened, 100), undefined);
  }
  assert.equal(await readCodexDirection(transcript("not JSON\n")), undefined);
  const unfinished = await readCodexTranscript(transcript(prompt(1).slice(0, -5)));
  assert.equal(unfinished?.endsWithMessage, false);
});
