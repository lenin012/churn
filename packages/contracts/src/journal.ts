import type { CheckRecord, ItemStatus, RunId } from "./work.ts";
import type { AgentState } from "./hc.ts";

/** One line of items/<item>/events.jsonl. Readers keep the first event of each key. */
export type JournalEvent = {
  v: 1;
  at: string; // ISO 8601
  key: string; // stable, e.g. "run:sf-12/implement/2#1:started"
} & (
  | { type: "item.created"; title: string }
  | { type: "item.status"; status: ItemStatus; stage?: string; reason?: string }
  | { type: "run.started"; run: RunId; launch: number; role: string; terminal: string; transcriptPath?: string }
  | { type: "run.ended"; run: RunId; outcome?: string; text?: string }
  | { type: "worker.status"; run: RunId; state: AgentState; kind?: string; turn: number }
  | { type: "check.started" | "check.ended"; check: CheckRecord }
  | { type: "commit"; head: string; message: string }
  | { type: "gate.opened"; gate: string; prompt: string; protectedPaths: string[] }
  | { type: "gate.answered"; gate: string; answer: string; note?: string }
  | { type: "message"; from: "owner" | "daemon"; to: "worker"; text: string; delivery: "sending" | "sent" | "refused" | "unconfirmed" }
  | { type: "merged"; target: string; commit: string }
);

export interface Journal {
  append(item: string, event: JournalEvent): Promise<void>;
  read(item: string, after?: number): Promise<{ events: JournalEvent[]; next: number }>; // byte offsets
}
