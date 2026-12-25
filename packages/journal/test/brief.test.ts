import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { readReport, writeBrief } from "../src/index.ts";
import { temporaryState } from "./state.ts";

test("the brief holds the owner's text and asks for an outcome line", async (t) => {
  const runDir = (await temporaryState(t)).attempt("health/implementer/2");
  const path = await writeBrief(runDir, { attemptId: "health/implementer/2", brief: "# Add a health route\n\nReturn 200.\n" });
  assert.equal(path, join(runDir, "brief.md"));
  const brief = await readFile(path, "utf8");
  assert.match(brief, /^# Attempt health\/implementer\/2\n\n# Add a health route\n\nReturn 200\.\n\n## Outcomes\n/);
  assert.match(brief, /`OUTCOME: done`, `OUTCOME: needs_input`, `OUTCOME: failed`\.\n$/);
});

test("the report is the last OUTCOME line and the rest of the message", () => {
  assert.deepEqual(readReport("I did it.\n\nOUTCOME: done\n"), { outcome: "done", summary: "I did it." });
  assert.deepEqual(readReport("OUTCOME: done\nThen it broke.\n  OUTCOME: failed  "), { outcome: "failed", summary: "OUTCOME: done\nThen it broke." });
  for (const message of ["No outcome.", "OUTCOME: approve", "The line is OUTCOME: done", "OUTCOME: done\nOUTCOME:"]) {
    assert.deepEqual(readReport(message), { summary: message }, message);
  }
});
