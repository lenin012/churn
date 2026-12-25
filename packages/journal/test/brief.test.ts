import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import type { RunRecord, Stage, WorkItem } from "@sf/contracts";
import { writeBrief } from "../src/index.ts";
import { temporaryState } from "./state.ts";

const run = (stage: string, attempt: number, outcome?: string, text = ""): RunRecord => ({
  id: `sf-12/${stage}/${attempt}`,
  stage,
  attempt,
  role: stage, launch: 1,
  terminal: { name: "t", address: "a" },
  sessionId: "s",
  startedAt: "2026-01-01T00:00:00Z",
  result: outcome ? { outcome, text } : undefined,
});

const stage: Stage = {
  name: "review",
  action: "work",
  role: "reviewer",
  prompt: "Review the change.",
  inputs: "The diff against main.",
  checks: [],
  attempts: 3,
  gate: { name: "merge", openOn: ["approve"], prompt: "Merge?", answers: ["merge", "revise"] },
  to: [
    { to: "implement", outcomes: ["changes_requested", "revise"], when: "The change needs more work." },
    { to: "merge", outcomes: ["merge"], when: "The owner answered 'merge'." },
  ],
};

const item = {
  title: "Add a health route",
  body: "Return 200 from /health.",
  runs: [
    run("spec", 1, "done", "Old spec."),
    run("implement", 1, "done", "First try."),
    run("review", 1, "changes_requested", "Add a test."),
    run("spec", 2, "done", "New spec."),
    run("implement", 2, "done", "Added a test."),
    run("review", 2, "changes_requested", "Name the test."),
    run("implement", 3),
  ],
} as WorkItem;

test("the brief for a third attempt matches the snapshot", async (t) => {
  const paths = await temporaryState(t);
  const path = await writeBrief(paths, { item, stage, runId: "sf-12/review/3", feedback: "The test check failed." });
  assert.equal(path, paths.brief("sf-12/review/3"));
  const brief = (await readFile(path, "utf8")).replaceAll(paths.root, "$STATE");
  assert.equal(brief, await readFile(new URL("brief-third-attempt.md", import.meta.url), "utf8"));
  assert.deepEqual(JSON.parse(await readFile(paths.outcomes("sf-12/review/3"), "utf8")), [
    "changes_requested",
    "approve",
    "needs_input",
    "failed",
  ]);
});
