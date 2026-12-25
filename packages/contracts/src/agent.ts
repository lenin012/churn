import type { Role } from "./definition.ts";
import type { RunId, RunResult } from "./work.ts";

export interface LaunchRequest {
  runId: RunId;
  role: Role;
  worktree: string;
  runDir: string; // absolute; the adapter writes its generated files here
  briefPath: string; // absolute
  sessionId: string; // UUID
  resume: boolean; // continue the session instead of starting it
  sfPath: string; // absolute path of the `sf` executable
}

export interface Launch {
  argv: string[];
  env: Record<string, string>; // no secret values
  transcriptPath?: string;
}

export interface Direction {
  todos: { text: string; status: "pending" | "in_progress" | "completed" }[];
  lastMessage?: string;
  recentTools: { name: string; summary: string; at: string }[]; // newest last, at most 10
}

export interface AgentAdapter {
  readonly harness: string; // matches Role.harness.type
  prepare(request: LaunchRequest): Promise<Launch>;
  /** The message that starts another run in a live session. It names the run id and the brief. */
  followUp(runId: RunId, briefPath: string): string;
  /** Whether the transcript already holds the message for this run; undefined when unknown. */
  received(transcriptPath: string, runId: RunId): Promise<boolean | undefined>;
  /** Never throws: an unreadable transcript gives undefined. */
  direction(transcriptPath: string): Promise<Direction | undefined>;
  /** Keys that accept the folder trust prompt, if this screen is that prompt. */
  trustPromptKeys(screen: string): string[] | undefined;
  /** Whether the owner has trusted the main checkout; undefined when the harness has no such idea. */
  isTrusted(repo: string): Promise<boolean | undefined>;
}

/** `result.json` in the run directory, written by `sf report` with a rename. */
export interface ReportFile extends RunResult {
  runId: RunId;
  reportedAt: string;
}
