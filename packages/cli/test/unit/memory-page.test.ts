// The memory page of a merged work order, from a throwaway database and run directories.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { statePaths } from "@churn/journal";
import {
  addInput, addTask, claimTask, createOrder, finishAttempt, openDb, recordMergeFailure, recordProof, recordResult,
  setHeadCommit, setMerged, settleLost,
} from "../../src/db.ts";
import { page } from "../../src/memory.ts";

const state = mkdtempSync(join(tmpdir(), "churn-memory-"));
after(() => rmSync(state, { recursive: true, force: true }));
const paths = statePaths({ CHURN_STATE_DIR: state });
const db = openDb(paths.db);

function orderFor(slug: string, goal: string) {
  const order = { factory: "t", repo: "/repo", slug, title: `Title of ${slug}`, goal, direct: false, definitionHash: "h" };
  return createOrder(db, order).orderId;
}

let events = 0;
function claim(orderId: string, n: number) {
  const claimed = claimTask(db, {
    orderId,
    n,
    eventId: `claim-${++events}`,
    starterPid: process.pid,
    attempts: 5,
    workers: 5,
    minutes: { implementer: 5 },
    lastRunDir: () => 0,
    runDir: paths.attempt,
  });
  assert.ok("attemptId" in claimed);
  return claimed.attemptId;
}

/** Ends an attempt as its wrapper does, with one check on the same commit each time. */
function end(attemptId: string, summary: string, passed: boolean, denied: { tool: string; input: string }[] = []) {
  mkdirSync(paths.attempt(attemptId), { recursive: true });
  writeFileSync(join(paths.attempt(attemptId), "attempt-result.json"), JSON.stringify({ denied }));
  recordResult(db, attemptId, { result: "reported", outcome: "done", summary, changedLines: 1, endedAt: "at" });
  setHeadCommit(db, attemptId, "c1");
  recordProof(db, attemptId, {
    name: "unit",
    commit: "c1",
    command: "true",
    exitCode: passed ? 0 : 1,
    passed,
    timedOut: false,
    logPath: "/logs/unit.log",
    outputSha256: "s",
  });
  finishAttempt(db, attemptId, passed);
}

/** Merges the order and returns the page's line about it. */
function merge(orderId: string) {
  setMerged(db, orderId, "abc123");
  const at = db.prepare("SELECT updated_at FROM orders WHERE order_id = ?").get(orderId)!.updated_at;
  return `Merged as abc123 at ${at}.`;
}

test("the page of an order with replies, attempts, and failed merges", () => {
  const order = orderFor("full", "The goal.\n## Not a heading of the page");
  addInput(db, order, "A reply.\nIts second line.");
  const brief = Array.from({ length: 31 }, (_, i) => `line ${i + 1}`).join("\n");
  addTask(db, order, { role: "implementer", brief, checks: ["unit"] });
  addTask(db, order, { role: "implementer", brief: "Second brief.", checks: [] });
  end(claim(order, 1), "First try.", false, [{ tool: "Bash", input: "cd x &&\n  npm test" }]);
  end(claim(order, 1), "Second try.", true);
  settleLost(db, claim(order, 2));
  recordMergeFailure(db, order, { cause: "conflict", files: ["a.ts", "b.ts"] }, 5);
  recordMergeFailure(db, order, { cause: "check", commit: "c1", checks: [{ name: "unit", logPath: "/logs/unit.log" }] }, 5);
  recordMergeFailure(db, order, { cause: "review" }, 5);
  const merged = merge(order);

  assert.equal(
    page(db, paths, order),
    `# Title of full

${merged}

## Goal

> The goal.
> ## Not a heading of the page

## Owner's replies

> A reply.
> Its second line.

## Tasks

### Task 1: implementer, passed

${Array.from({ length: 30 }, (_, i) => `> line ${i + 1}`).join("\n")}
> [cut]

#### Attempt full/implementer/1

Result: reported. Outcome: done.

> First try.

Failed checks: unit

Refused calls:
- Bash: cd x && npm test

#### Attempt full/implementer/2

Result: reported. Outcome: done.

> Second try.

### Task 2: implementer, failed

> Second brief.

#### Attempt full/implementer/3

Result: lost. Outcome: none.

## Failed merges

- conflict: a.ts, b.ts
- check: unit
- review: the change needs a new review
`,
  );
});

test("an order with no replies and no failed merges has no sections for them", () => {
  const order = orderFor("plain", "Just this.");
  const merged = merge(order);
  assert.equal(page(db, paths, order), `# Title of plain\n\n${merged}\n\n## Goal\n\n> Just this.\n\n## Tasks\n`);
});
