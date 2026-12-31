// What a worker's harness decides: the adapter that launches it and the reader of its transcript.
import { createClaudeCodeAdapter, readDirection, readSettlement, readTranscript, stubAdapter } from "@churn/agents";
import type { AgentAdapter } from "@churn/contracts";

// The stub writes Claude-shaped lines.
const claudeReader = { direction: readDirection, transcript: readTranscript, settlement: readSettlement };

// An adapter is made at each call, because Claude Code's reads `HOME` and `CHURN_CONFIG_DIR` then.
const harnesses: Record<string, { adapter: () => AgentAdapter; reader: typeof claudeReader }> = {
  "claude-code": { adapter: createClaudeCodeAdapter, reader: claudeReader },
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
