import type { Account, Role } from "./definition.ts";
import type { LaunchMessage, RunId } from "./work.ts";

export interface LaunchRequest {
  runId: RunId;
  role: Role;
  worktree: string;
  repo: string; // the main checkout
  runDir: string; // absolute; the adapter writes its generated files here
  briefPath: string; // absolute
  sessionId: string; // UUID; the adapter resumes the session if its transcript exists, else starts it
  message: LaunchMessage;
  /** The one-file diffs between two full commit ids that this launch may run, each path on its own (ADR 0115). */
  fileDiffs?: { from: string; to: string; paths: string[] };
  readFiles?: string[]; // absolute paths of the files in `runDir` that the brief names
  churnPath: string; // absolute path of the `churn` executable
  actionsServer?: string; // absolute path of the module that serves the `churn` tools, where a harness needs them
  isolated?: boolean; // this launch has a run identity and no order attempt
  isolatedChecks?: true; // this isolated launch has checks that its role may run
  account: Account; // only `env` may be used, for example to find the transcript folder
  home?: string; // real path of the project home, which the agent may not edit
  namesFilesOf?: ("unit" | "integration")[]; // an implementer's checks with files, for which it may name test files
}

export interface Launch {
  argv: string[]; // the agent's own command; the daemon puts `churn launch` before it
  env: Record<string, string>; // no secret values
  transcriptPath?: string;
}

/** A subscription limit that Claude Code's transcript shows as having rejected a request. */
export interface AllowanceRejection {
  window: "session" | "weekly_all";
  resetsAt: string; // ISO 8601
}

export interface TokenCounts {
  input: number;
  cacheRead: number;
  cacheCreation: number;
  output: number;
}

export interface Direction {
  /** Set when the last model record is an API error; `rejection` only if it is a confirmed limit. */
  apiError?: { rejection?: AllowanceRejection };
  todos: { text: string; status: "pending" | "in_progress" | "completed" }[]; // best effort; often empty
  lastMessage?: string;
  /** What the session holds, of what it can hold; absent unless both are known. */
  context?: { used: number; window: number };
  /** Of the main conversation's messages, each counted once; absent when none recorded usage. */
  tokens?: TokenCounts;
  /** Recorded reasoning output, included in `tokens.output`. */
  reasoningOutputTokens?: number;
  /** The one model of every real response of the main conversation; absent when they differ or none names one. */
  model?: string;
  /** Real responses of the main conversation, each counted once; 0 is a count. */
  modelCalls?: number;
  /** The parts of `tokens.cacheCreation` by cache lifetime; absent when no message recorded a split. */
  cacheLifetimes?: { fiveMinutes: number; oneHour: number };
  recentTools: { name: string; summary: string; at: string }[]; // newest last, at most 10
  denied: { tool: string; input: string }[]; // refused by a permission rule; newest last, at most 10
  refusedCalls: number; // distinct calls a permission rule refused, not cut to the ten in `denied`
}

/** What one model used in a launch, as the session's own totals give it. */
export interface ModelPart {
  model: string | null;
  tokens: TokenCounts;
  cacheLifetimes?: Direction["cacheLifetimes"];
}

/**
 * The reading that settles an attempt. `tokens` and `cacheLifetimes` count every request of the session record, helpers
 * and subagents included, unless `lowerBound` says that they are the transcript's.
 */
export interface SettlementReading extends Direction {
  modelParts?: ModelPart[];
  /** Absent when there are no tokens. */
  lowerBound?: boolean;
}

export interface AgentAdapter {
  readonly harness: string; // matches Role.harness.type
  prepare(request: LaunchRequest): Promise<Launch>;
  /** Of what was written after byte `from`. Never throws: an unreadable or shortened transcript gives undefined. */
  direction(transcriptPath: string, from?: number): Promise<Direction | undefined>;
  /** Whether the owner has trusted the main checkout; undefined when unknown or not needed. */
  isTrusted(repo: string, account: Account): Promise<boolean | undefined>;
}

/** The session that an agent says it started, and the absolute path of that session's transcript. */
export interface AnnouncedSession {
  sessionId: string;
  transcriptPath: string;
}

/** An adapter whose agent chooses its session only after it starts (ADR 0119). It always starts a new one. */
export interface LateSessionAdapter extends Omit<AgentAdapter, "prepare"> {
  prepare(request: Omit<LaunchRequest, "sessionId">): Promise<Launch & { transcriptPath?: undefined }>;
  /**
   * The session that this whole line of stdout announces, if it does. `env` is the agent's effective environment.
   * Never throws, searches or guesses.
   */
  announcedSession(line: string, env: Record<string, string | undefined>): AnnouncedSession | undefined;
}
