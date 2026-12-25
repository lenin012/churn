import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createClaudeCodeAdapter } from "../src/index.ts";

const sample = fileURLToPath(new URL("./fixtures/session.jsonl", import.meta.url));
const { direction } = createClaudeCodeAdapter({});

function transcript(text: string): string {
  const path = join(mkdtempSync(join(tmpdir(), "sf-agents-")), "session.jsonl");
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

test("gives undefined for a damaged or missing transcript", async () => {
  assert.equal(await direction(transcript("not json\n")), undefined);
  assert.equal(await direction(transcript("null\n")), undefined);
  assert.equal(await direction("/nonexistent/session.jsonl"), undefined);
});
