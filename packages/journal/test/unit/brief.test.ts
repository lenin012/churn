import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { readReport, writeBrief } from "../../src/index.ts";
import { temporaryState } from "../state.ts";

test("the brief holds the owner's text and asks for an outcome line", async (t) => {
  const runDir = (await temporaryState(t)).attempt("health/implementer/2");
  const path = await writeBrief(runDir, { attemptId: "health/implementer/2", brief: "# Add a health route\n\nReturn 200.\n" });
  assert.equal(path, join(runDir, "brief.md"));
  const brief = await readFile(path, "utf8");
  assert.match(brief, /^# Attempt health\/implementer\/2\n\n# Add a health route\n\nReturn 200\.\n\n## Outcomes\n/);
  assert.match(brief, /\n## Report\n\nEnding your turn ends your attempt\. If you started a command in the background, wait for it in the foreground before you report\.\n\nFinish with a final message /);
  assert.match(brief, /`OUTCOME: done`, `OUTCOME: needs_input`, `OUTCOME: failed`\. Before that line you may add `COMMIT: <subject>`, a conventional-commit subject for your work\.\n$/);
});

test("a brief and a report may have outcomes of their own, and then no commit subject is asked for", async (t) => {
  const runDir = (await temporaryState(t)).attempt("health/reviewer/1");
  const outcomes = { approve: "Fine.", failed: "No." };
  const brief = await readFile(await writeBrief(runDir, { attemptId: "health/reviewer/1", brief: "Review.", outcomes }), "utf8");
  assert.match(brief, /## Outcomes\n\n- `approve`: Fine\.\n- `failed`: No\.\n/);
  assert.match(brief, /Put the outcome alone on its last line, as `OUTCOME: approve`, `OUTCOME: failed`\.\n$/);
  assert.doesNotMatch(brief, /COMMIT/);
  assert.deepEqual(readReport("Good.\nOUTCOME: approve", outcomes), { outcome: "approve", summary: "Good." });
  assert.deepEqual(readReport("OUTCOME: done", outcomes), { summary: "OUTCOME: done" });
});

test("the report is the last OUTCOME line and the rest of the message", () => {
  assert.deepEqual(readReport("I did it.\n\nOUTCOME: done\n"), { outcome: "done", summary: "I did it." });
  assert.deepEqual(readReport("OUTCOME: done\nThen it broke.\n  OUTCOME: failed  "), { outcome: "failed", summary: "OUTCOME: done\nThen it broke." });
  for (const message of ["No outcome.", "OUTCOME: approve", "The line is OUTCOME: done", "OUTCOME: done\nOUTCOME:"]) {
    assert.deepEqual(readReport(message), { summary: message }, message);
  }
});

test("the outcome line may be set in bold or code", () => {
  for (const line of ["**OUTCOME: done**", "`OUTCOME: done`", "  ** OUTCOME: done **  "]) {
    assert.deepEqual(readReport(`I did it.\n\n${line}\n`), { outcome: "done", summary: "I did it." }, line);
  }
  for (const message of ["OUTCOME: done, mostly", "**OUTCOME: done, mostly**", "**OUTCOME: done", "`OUTCOME: done**", "OUTCOME: done\n**OUTCOME: done, mostly**"]) {
    assert.deepEqual(readReport(message), { summary: message }, message);
  }
});

test("the commit subject is the last COMMIT line and is not in the summary", () => {
  assert.deepEqual(readReport("Added it.\nCOMMIT: feat: add it\nOUTCOME: done"), { outcome: "done", commit: "feat: add it", summary: "Added it." });
  assert.deepEqual(readReport("COMMIT: a\n**COMMIT: fix: b**\nOUTCOME: done"), { outcome: "done", commit: "fix: b", summary: "COMMIT: a" });
  assert.deepEqual(readReport("I wrote COMMIT: x.\nOUTCOME: done"), { outcome: "done", summary: "I wrote COMMIT: x." });
});
