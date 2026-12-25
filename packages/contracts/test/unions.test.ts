import assert from "node:assert/strict";
import test from "node:test";
import {
  HcError,
  WtError,
  type AgentState,
  type Attention,
  type Command,
  type CommandResult,
  type HcEvent,
  type ItemCheckpoint,
  type ItemControl,
  type ItemStatus,
  type JournalEvent,
  type Live,
  type LoadResult,
  type McpServer,
  type MergeResult,
  type RebaseResult,
  type ReservedOutcome,
} from "../src/index.ts";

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
  itemControl: { type: "pause" } satisfies ItemControl,
  itemCheckpoint: { phase: "prepare" } satisfies ItemCheckpoint,
  journalEvent: { v: 1, at: "2026-01-01T00:00:00Z", key: "item:created", type: "item.created", title: "t" } satisfies JournalEvent,
  command: { type: "work.create", factory: "sf", title: "t", body: "" } satisfies Command,
  commandResult: { ok: true } satisfies CommandResult,
  live: { type: "hello", state: { factories: [], items: [] } } satisfies Live,
};

test("error classes keep their fields", () => {
  assert.equal(new HcError("not_found", "gone").kind, "not_found");
  assert.equal(new WtError("failed", 2, "boom").exitCode, 2);
});
