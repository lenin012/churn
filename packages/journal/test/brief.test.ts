import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { writeBrief } from "../src/index.ts";
import { temporaryState } from "./state.ts";

test("the brief holds the owner's text and the report command", async (t) => {
  const runDir = (await temporaryState(t)).attempt("health/implementer/2");
  const path = await writeBrief(runDir, { attemptId: "health/implementer/2", brief: "# Add a health route\n\nReturn 200.\n", sf: "/s/bin/sf" });
  assert.equal(path, join(runDir, "brief.md"));
  const brief = await readFile(path, "utf8");
  assert.match(brief, /^# Attempt health\/implementer\/2\n\n# Add a health route\n\nReturn 200\.\n\n## Outcomes\n/);
  assert.match(brief, /\/s\/bin\/sf report health\/implementer\/2 <outcome> --summary/);
  assert.deepEqual(JSON.parse(await readFile(join(runDir, "outcomes.json"), "utf8")), ["done", "needs_input", "failed"]);
});
