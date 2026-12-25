import type { DefinitionHash, FactoryId } from "./definition.ts";

export type ItemId = string; // "sf-12"
export type RunId = string; // "sf-12/implement/2"
export type CheckRunId = string; // "sf-12/checks/3/test"

export type ItemStatus =
  | "queued" // waiting for a worker slot
  | "running" // a worker has the turn
  | "checking"
  | "waiting" // a gate is open
  | "merging"
  | "paused" // by the owner
  | "blocked" // the daemon cannot continue without the owner
  | "done"
  | "cancelled";

/** Reserved outcomes, allowed in every stage. All others come from the stage's edges and gate. */
export type ReservedOutcome = "needs_input" | "failed";

/** What a launch says to the agent: read the brief, report the result, or go on after a pause or a loss. */
export type LaunchMessage = "start" | "report" | "continue";

export interface RunResult {
  outcome: string;
  text: string; // Markdown, passed to later stages
}

export interface RunRecord {
  id: RunId;
  stage: string;
  attempt: number; // never reused within an item
  role: string;
  launch: number; // of the latest terminal, counted from 1
  terminal?: { name: string; address: string }; // of the latest launch
  sessionId: string;
  transcriptPath?: string;
  startedAt: string;
  endedAt?: string;
  result?: RunResult;
}

export interface CheckRecord {
  id: CheckRunId;
  check: string;
  commit: string;
  required: boolean;
  status: "running" | "passed" | "failed" | "timed_out";
  exitCode?: number;
  logPath: string; // absolute, as returned by Effects.ensureCheck
  startedAt: string;
  endedAt?: string;
}

/** "interrupted": a person stopped the turn. "not_started": no turn 30 seconds after launch. */
export type WorkerNeed = "permission" | "question" | "auth" | "error" | "interrupted" | "not_started" | "unknown";

/** What the owner must answer. Present exactly when the item needs the owner. */
export type Attention =
  | { kind: "gate"; key: string; stage: string; gate: string; prompt: string; answers: string[]; commit?: string; protectedPaths: string[] }
  | { kind: "prompt"; run: RunId; promptKind: WorkerNeed; screen: string; key?: string } // the worker's program needs the owner; the engine always sets `key`
  | { kind: "blocked"; reason: string };

/** The conversation document "sf.item" on the item's thread. */
export interface WorkItem {
  id: ItemId;
  factory: FactoryId;
  definition: DefinitionHash;
  title: string;
  body: string;
  status: ItemStatus;
  stage?: string;
  branch: string;
  base: string; // commit the branch started from
  worktree?: string; // set only after creation and its hooks succeeded
  head?: string;
  tries: Record<string, number>; // per stage, since the owner last intervened
  runs: RunRecord[];
  checks: CheckRecord[];
  attention?: Attention;
  controlSeq: number; // the next sf.control key is `c${controlSeq}`
  mergedAs?: string;
  bench?: { suite: string; task: string; configuration: string };
  createdAt: string;
  updatedAt: string;
}

export type ItemControl =
  | { type: "steer"; text: string }
  | { type: "pause" }
  | { type: "resume" }
  | { type: "retry"; note?: string }
  | { type: "cancel" };

// Signals. Each names its pi-durable kind and key.
export interface RunSignal { runId: RunId; launch: number; ended: "reported" | "no_report" | "lost" } // "sf.run", key: `${runId}#${launch}`
export interface CheckSignal { id: CheckRunId; status: "passed" | "failed" | "timed_out"; exitCode?: number } // "sf.check", key: id
export interface GateSignal { answer: string; note?: string } // "sf.gate", key: Attention.key = `${stage}/${attempt}/${gate}`
export interface ControlSignal { control: ItemControl } // "sf.control", key: `c${controlSeq}`
export interface SlotSignal { granted: true } // "sf.slot", key: runId the first time the item queues, then `${runId}#${n}` with n counting its earlier queueings

/** Checkpoint of the task "sf.work-item". `stage` and `attempt` name the current pass. */
export type ItemCheckpoint =
  | { phase: "prepare" } // once without item.worktree: create it; once with it: start setup commands as check round 0
  | { phase: "awaitSetup"; pending: CheckRunId[] }
  | { phase: "enter"; stage: string; feedback?: string } // choose work or merge, count the try
  | { phase: "claimSlot"; stage: string; attempt: number; launch: number; message: LaunchMessage }
  | { phase: "dispatch"; stage: string; attempt: number; launch: number; message: LaunchMessage } // ensureRun
  | { phase: "awaitRun"; stage: string; attempt: number; launch: number; message: LaunchMessage }
  | { phase: "commitWork"; stage: string; attempt: number } // end the worker, release slot, commit, protected paths
  | { phase: "startChecks"; stage: string; attempt: number; then: "gate" | "integrate" }
  | { phase: "awaitChecks"; stage: string; attempt: number; round: number; then: "gate" | "integrate" }
  | { phase: "gate"; stage: string; attempt: number }
  | { phase: "awaitGate"; stage: string; attempt: number; key: string }
  | { phase: "route"; stage: string; attempt: number; outcome: string; note?: string }
  | { phase: "integrate"; stage: string; attempt: number } // rebase, verify the merge rule, merge
  | { phase: "cleanup"; outcome: "done" | "cancelled" }
  | { phase: "hold"; status: "paused" | "blocked"; reason: string; resumeAt: ItemCheckpoint };
