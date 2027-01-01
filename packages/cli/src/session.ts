// Which Claude session an attempt runs in: the one of the step before it, or a new one (ADRs 0063, 0113 and 0152).
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { FactoryDefinition, Role } from "@churn/contracts";
import type { BriefSections } from "@churn/journal";
import { type Db, featureOf, isLanding, previousAttempt } from "./db.ts";
import { orderGit } from "./order-git.ts";
import type { AttemptRecord } from "./start.ts";
import { transcriptReader } from "./worker-adapter.ts";

/** A step starts cold when the one before used this share of its minutes, or its session holds this share of the window. */
const HEADROOM = 0.8;
/** A step starts cold when the last request of the one before held this many tokens: a first estimate (ADR 0152). */
const RESUME_CONTEXT_LIMIT = 120_000;

export interface Session {
  sessionId: string;
  /** The attempt whose session this one resumes. */
  resumes?: string;
  /** What is said about the choice, when there was an earlier step to resume. */
  why?: string;
}

type Attempt = { id: string; orderId: string; role: Role; definition: FactoryDefinition; hash: string; worktree: string };

/** Why the session of the step before cannot be resumed, or nothing if it can. */
async function unfit(
  before: NonNullable<ReturnType<typeof previousAttempt>>,
  { role, definition, hash, worktree }: Attempt,
): Promise<string | undefined> {
  if (before.taskState !== "passed" || before.result !== "reported" || before.outcome !== "done" || !before.sessionId) {
    return "did not succeed";
  }
  let record: AttemptRecord;
  try {
    record = JSON.parse(readFileSync(join(before.runDir, "attempt.json"), "utf8"));
  } catch {
    return "left no readable record";
  }
  if (
    record.worktree !== worktree || record.account !== definition.account || record.harness !== role.harness.type ||
    record.definition !== hash
  ) {
    return "ran with another worktree, account, harness or definition";
  }
  const minutes = (Date.parse(before.endedAt ?? "") - Date.parse(before.startedAt)) / 60_000;
  if (!(minutes < HEADROOM * before.minutes)) return `used 80 % or more of its ${before.minutes} minutes`;
  let transcript: Buffer;
  try {
    transcript = readFileSync(record.transcriptPath!);
  } catch {
    return "left no transcript";
  }
  // A new line would be written onto an unfinished one.
  if (transcript.at(-1) !== 10) return "left an unfinished transcript";
  const context = (await transcriptReader(record.harness)?.direction(record.transcriptPath!, record.transcriptOffset))?.context;
  if (!context) return "left a session of unknown size";
  if (!(context.used < HEADROOM * context.window)) {
    return `left a session that holds ${context.used} of ${context.window} tokens`;
  }
  if (context.used >= RESUME_CONTEXT_LIMIT) {
    return `left a session that holds ${context.used} tokens in its last request, and ${RESUME_CONTEXT_LIMIT} or more start a new one`;
  }
}

/**
 * An implementer of a standalone order or a one-order feature resumes the implementer step before it. Every other attempt
 * starts cold.
 */
export async function chooseSession(db: Db, attempt: Attempt): Promise<Session> {
  const fresh = { sessionId: randomUUID() };
  const { id, orderId, role } = attempt;
  if (role.kind !== "implement" || featureOf(db, orderId) || isLanding(db, orderId)) return fresh;
  const before = previousAttempt(db, id);
  if (before?.role !== role.name) return fresh;
  const problem = await unfit(before, attempt);
  if (problem) return { ...fresh, why: `starts a new session: ${before.attemptId} ${problem}` };
  return { sessionId: before.sessionId!, resumes: before.attemptId, why: `resumes the session of ${before.attemptId}` };
}

/** What the brief of a new implementer adds once the branch holds work that its session has not seen. */
export function workSoFar({ worktree, target, plan }: { worktree: string; target: string; plan?: string }): BriefSections {
  const commits = orderGit(["-C", worktree, "log", "--reverse", "--format=- %h %s", `${target}..HEAD`], {
    encoding: "utf8",
  }).trim();
  if (!commits) return {};
  return {
    workSoFar: `This branch already holds these commits of the work order. You have not seen them: read what your step builds on.\n\n${commits}`,
    ...(plan?.trim() && { plan: plan.trim() }),
  };
}
