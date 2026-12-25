import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { writeReport } from "../src/index.ts";

function runDir() {
  const dir = mkdtempSync(join(tmpdir(), "sf-agents-"));
  writeFileSync(join(dir, "outcomes.json"), JSON.stringify(["done", "failed"]));
  return dir;
}

test("writes result.json for a listed outcome", async () => {
  const dir = runDir();
  await writeReport(dir, "sf-1/implement/1", { outcome: "done", text: "Changed it.\n" });
  const { reportedAt, ...report } = JSON.parse(readFileSync(join(dir, "result.json"), "utf8"));
  assert.deepEqual(report, { runId: "sf-1/implement/1", outcome: "done", text: "Changed it.\n" });
  assert.ok(!Number.isNaN(Date.parse(reportedAt)));
});

test("rejects an outcome the run does not list", async () => {
  const dir = runDir();
  await assert.rejects(writeReport(dir, "sf-1/implement/1", { outcome: "approve", text: "" }), /use one of: done, failed/);
  assert.ok(!existsSync(join(dir, "result.json")));
});
