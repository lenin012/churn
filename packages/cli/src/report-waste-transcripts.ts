import { readFileSync } from "node:fs";
import { join } from "node:path";

export interface TranscriptArtifact {
  attemptId: string; runDir: string; transcriptPath: string | null; sessionId: string | null;
  harness: string | null; startedAt: string; endedAt: string | null;
}

/** Read only identified transcript records belonging to this attempt. */
export function transcriptObservations(artifact: TranscriptArtifact): { results: string[]; requests: string[] } | null {
  try {
    const record = JSON.parse(readFileSync(join(artifact.runDir, "attempt.json"), "utf8"));
    if (record.id !== artifact.attemptId || !artifact.sessionId || record.sessionId !== artifact.sessionId ||
        !artifact.transcriptPath || record.transcriptPath !== artifact.transcriptPath ||
        !Number.isSafeInteger(record.transcriptOffset) || record.transcriptOffset < 0 ||
        !Number.isFinite(Date.parse(artifact.startedAt)) || !artifact.endedAt ||
        !Number.isFinite(Date.parse(artifact.endedAt))) return null;
    const bytes = readFileSync(artifact.transcriptPath);
    if (record.transcriptOffset > bytes.length || (record.transcriptOffset > 0 && bytes[record.transcriptOffset - 1] !== 10)) return null;
    const text = bytes.subarray(record.transcriptOffset).toString("utf8");
    if (text && !text.endsWith("\n")) return null;
    const results = new Set<string>();
    const requests = new Set<string>();
    for (const line of text.split("\n")) {
      if (!line) continue;
      const entry = JSON.parse(line);
      const at = Date.parse(entry.timestamp);
      if (!Number.isFinite(at) || at < Date.parse(artifact.startedAt) || at >= Date.parse(artifact.endedAt)) continue;
      if (artifact.harness === "codex" && entry.type === "response_item" &&
          ["function_call_output", "custom_tool_call_output"].includes(entry.payload?.type) && typeof entry.payload.call_id === "string") results.add(entry.payload.call_id);
      if (artifact.harness === "claude-code" && entry.sessionId === artifact.sessionId && !entry.isSidechain) {
        if (entry.type === "user" && Array.isArray(entry.message?.content)) for (const block of entry.message.content) {
          if (block.type === "tool_result" && typeof block.tool_use_id === "string") results.add(block.tool_use_id);
        }
        if (entry.type === "assistant" && typeof entry.message?.id === "string" && entry.message.usage) requests.add(entry.message.id);
      }
    }
    return { results: [...results], requests: [...requests] };
  } catch { return null; }
}
