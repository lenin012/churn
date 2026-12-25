import type { DefinitionHash, FactoryDefinition, FactoryId } from "./definition.ts";
import type { JournalEvent } from "./journal.ts";
import type { Command, CommandResult, Live, RoomEntry } from "./protocol.ts";
import type { CheckRunId, CheckSignal, ItemId, LaunchMessage, RunId, RunSignal, WorkerNeed, WorkItem } from "./work.ts";
import type { MergeResult, RebaseResult, Worktree } from "./wt.ts";

/** Everything the engine can do to the world. Each call must be safe to repeat with the same input. */
export interface Effects {
  loadDefinition(hash: DefinitionHash): Promise<FactoryDefinition>;
  targetHead(factory: FactoryId): Promise<string>;
  /** Called only while item.worktree is unset. Removes what an earlier try left, then creates. */
  ensureWorktree(item: WorkItem): Promise<Worktree>;
  /** Writes the brief and starts the terminal for this launch number, unless one with that number exists, live or finished. */
  ensureRun(request: RunRequest): Promise<{ terminal: { name: string; address: string }; transcriptPath?: string }>;
  /** False when the worker is not working, or has already reported. Nothing was typed then. */
  steer(item: WorkItem, text: string): Promise<boolean>;
  /** Interrupts the current turn if there is one, ends the worker's terminal, and waits until it is finished. */
  stopWorker(item: WorkItem): Promise<void>;
  readResult(item: WorkItem, runId: RunId): Promise<{ outcome: string; text: string } | undefined>;
  ensureCheck(request: CheckRequest): Promise<void>;
  checkTail(item: WorkItem, id: CheckRunId, lines: number): Promise<string>;
  commit(item: WorkItem, message: string): Promise<{ head: string }>;
  protectedChanges(item: WorkItem): Promise<string[]>;
  rebase(item: WorkItem): Promise<RebaseResult>;
  merge(item: WorkItem, message: string): Promise<MergeResult>;
  /** Kills the item's terminals. Removes the worktree only when the work is merged. */
  cleanup(item: WorkItem): Promise<void>;
  record(item: ItemId, event: JournalEvent): Promise<void>;
}

export interface RunRequest {
  item: WorkItem;
  runId: RunId;
  stage: string;
  attempt: number;
  launch: number;
  message: LaunchMessage;
  sessionId: string;
  feedback?: string; // failed check, conflict, or the owner's note
}

export interface CheckRequest {
  item: WorkItem;
  id: CheckRunId;
  line: string;
  timeoutMinutes: number;
}

export interface Engine {
  registerFactory(id: FactoryId): Promise<void>; // creates the room once
  applyDefinition(id: FactoryId, hash: DefinitionHash): Promise<void>;
  /** Runs a command id once; a repeat returns the first result. */
  execute(id: string, command: Command, by: "owner" | "foreman"): Promise<CommandResult>;
  signalRun(item: ItemId, signal: RunSignal): Promise<void>;
  signalCheck(item: ItemId, signal: CheckSignal): Promise<void>;
  /** Sets or clears the "prompt" attention. */
  noteWorker(item: ItemId, run: RunId, prompt?: { kind: WorkerNeed; screen: string }): Promise<void>;
  factories(): Promise<{ id: FactoryId; applied?: DefinitionHash }[]>;
  items(factory?: FactoryId, options?: { closed?: boolean }): Promise<WorkItem[]>;
  item(id: ItemId): Promise<WorkItem | undefined>;
  entries(where: { factory: FactoryId } | { item: ItemId }, limit: number): Promise<RoomEntry[]>;
  subscribe(listener: (message: Live) => void): () => void;
  resume(): void;
  close(): Promise<void>;
}
