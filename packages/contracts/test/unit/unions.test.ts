import assert from "node:assert/strict";
import test from "node:test";
import {
  HcError,
  WtError,
  type AgentState,
  type Attention,
  type HcEvent,
  type ItemStatus,
  type LoadResult,
  type McpServer,
  type MergeResult,
  type RebaseResult,
  type ReservedOutcome,
} from "../../src/index.ts";

// `npm run typecheck` is the real check: each value must satisfy its union.
export const unions = {
  mcpServer: { command: "server" } satisfies McpServer,
  loadResult: { ok: false, problems: [] } satisfies LoadResult,
  agentState: "idle" satisfies AgentState,
  hcEvent: { type: "removed", address: "t1" } satisfies HcEvent,
  rebaseResult: { status: "conflict", files: [] } satisfies RebaseResult,
  mergeResult: { status: "target_moved" } satisfies MergeResult,
  itemStatus: "queued" satisfies ItemStatus,
  reservedOutcome: "failed" satisfies ReservedOutcome,
  attention: { kind: "blocked", reason: "setup failed" } satisfies Attention,
};

test("error classes keep their fields", () => {
  assert.equal(new HcError("not_found", "gone").kind, "not_found");
  assert.equal(new WtError("failed", 2, "boom").exitCode, 2);
});
