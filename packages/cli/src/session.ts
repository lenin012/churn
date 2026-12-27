// Which Claude session an attempt runs in: the one of the step before it, or a new one (ADR 0063).
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readDirection } from "@churn/agents";
import type { FactoryDefinition, Role } from "@churn/contracts";
import { type Db, featureOf, isLanding, oneOrderFeature, previousAttempt } from "./db.ts";
import type { AttemptRecord } from "./start.ts";

/** A step starts cold when the one before used this share of its minutes, or its session holds this share of the window. */
const HEADROOM = 0.8;

export interface Session {
  sessionId: string;
  /** The attempt whose session this one resumes. */
  resumes?: string;
  /** The resumed session was started for another role, so it must be given this one's instructions. */
  renderPrompt?: true;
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
  const context = (await readDirection(record.transcriptPath!, record.transcriptOffset))?.context;
  if (!context) return "left a session of unknown size";
  if (!(context.used < HEADROOM * context.window)) {
    return `left a session that holds ${context.used} of ${context.window} tokens`;
  }
}

/**
 * An implementer of a standalone order or a one-order feature resumes the implementer step before it. The tester-fixer of
 * a one-order feature resumes the one that wrote the change, past the review. Every other attempt starts cold.
 */
export async function chooseSession(db: Db, attempt: Attempt): Promise<Session> {
  const fresh = { sessionId: randomUUID() };
  const { id, orderId, role, definition } = attempt;
  const whole = oneOrderFeature(db, orderId);
  const verifying = role.name === whole?.verifier;
  if (!verifying && (role.kind !== "implement" || featureOf(db, orderId) || isLanding(db, orderId))) return fresh;
  const before = previousAttempt(db, id, verifying ? [whole.reviewer] : []);
  const kind = before && definition.roles[before.role]?.kind;
  if (!before || !(verifying ? kind === "implement" || kind === "verify" : before.role === role.name)) return fresh;
  const problem = await unfit(before, attempt);
  if (problem) return { ...fresh, why: `starts a new session: ${before.attemptId} ${problem}` };
  return {
    sessionId: before.sessionId!,
    resumes: before.attemptId,
    renderPrompt: verifying || undefined,
    why: `resumes the session of ${before.attemptId}`,
  };
}

/** What the brief of a new implementer adds once the branch holds work that its session has not seen. */
export function workSoFar({ worktree, target, plan }: { worktree: string; target: string; plan?: string }): string {
  const commits = execFileSync("git", ["-C", worktree, "log", "--reverse", "--format=- %h %s", `${target}..HEAD`], {
    encoding: "utf8",
  }).trim();
  if (!commits) return "";
  return [
    "\n\n## The work so far",
    "This branch already holds these commits of the work order. You have not seen them: read what your step builds on.",
    commits,
    ...(plan?.trim() ? [`## The plan\n\n${plan.trim()}`] : []),
  ].join("\n\n");
}
