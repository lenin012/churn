// What a worker's harness decides: the adapter that launches it and the reader of its transcript.
import {
  createClaudeCodeAdapter, createCodexAdapter, readCodexDirection, readCodexSettlement, readCodexTranscript, readDirection,
  readSettlement, readTranscript, stubAdapter,
} from "@churn/agents";
import type { AgentAdapter, LateSessionAdapter } from "@churn/contracts";

// The stub writes Claude-shaped lines.
const claudeReader = { direction: readDirection, transcript: readTranscript, settlement: readSettlement };
const codexReader = { direction: readCodexDirection, transcript: readCodexTranscript, settlement: readCodexSettlement };

// An adapter is made at each call, because Claude Code's and Codex's read `HOME` and `CHURN_CONFIG_DIR` then.
const harnesses: Record<string, { adapter: () => AgentAdapter | LateSessionAdapter; reader: typeof claudeReader }> = {
  "claude-code": { adapter: createClaudeCodeAdapter, reader: claudeReader },
  codex: { adapter: createCodexAdapter, reader: codexReader },
  stub: { adapter: () => stubAdapter, reader: claudeReader },
};

/** The adapter of a role's harness, which the definition has accepted. */
export const workerAdapter = (harness: string) => harnesses[harness]!.adapter();

/**
 * The reader of an attempt's transcript. A record without a harness is Claude-shaped. An unknown harness has none, so
 * that no format is guessed.
 */
export function transcriptReader(harness?: string | null) {
  if (harness === undefined || harness === null) return claudeReader;
  return Object.hasOwn(harnesses, harness) ? harnesses[harness]!.reader : undefined;
}
