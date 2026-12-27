// An attempt that the Claude allowance ended (ADR 0060): how it is told apart, and how it is settled.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readDirection } from "@sf/agents";
import type { AllowanceRejection, Direction } from "@sf/contracts";
import { writeFileAtomic } from "@sf/journal";
import { recordHold } from "./allowance.ts";
import { type Db, isStopped, settleRejected } from "./db.ts";
import type { AttemptRecord } from "./start.ts";

/** The rejection that ended an unreported attempt on Claude Code, if its transcript confirms one. */
export function confirmedRejection(
  { harness }: AttemptRecord,
  direction: Direction | undefined,
  result: string,
): AllowanceRejection | undefined {
  if (harness !== "claude-code" || !["no_report", "over_minutes", "lost"].includes(result)) return undefined;
  return direction?.apiError?.rejection;
}

/**
 * The confirmed rejection of an attempt whose wrapper is gone, from what it left in its run directory. Returns undefined
 * when that is missing, unreadable or uncertain.
 */
export async function lostRejection(runDir: string) {
  let record: AttemptRecord;
  try {
    record = JSON.parse(readFileSync(join(runDir, "attempt.json"), "utf8"));
  } catch {
    return undefined;
  }
  const direction = record.transcriptPath
    ? await readDirection(record.transcriptPath, record.transcriptOffset)
    : undefined;
  const rejection = confirmedRejection(record, direction, "lost");
  return rejection && { record, rejection, denied: direction!.denied };
}

/**
 * Holds the account's window, then settles the attempt and writes its `attempt-result.json`. The hold comes first, so
 * that no start is admitted on an older reading; if it cannot be recorded this throws and the attempt stays running.
 * Returns undefined for an attempt that was stopped or is settled already.
 */
export async function settleRejection(
  db: Db,
  top: string,
  { id, account }: AttemptRecord,
  runDir: string,
  rejection: AllowanceRejection,
  summary: {
    result: "no_report" | "over_minutes" | "lost";
    summary?: string;
    denied?: Direction["denied"];
    changedLines?: number;
    endedAt: string;
  },
): Promise<{ newlyBlocked?: string } | undefined> {
  if (isStopped(db, id)) return undefined;
  const { window, resetsAt } = rejection;
  recordHold(top, account, { window, model: null, since: new Date().toISOString(), until: resetsAt });
  const settled = settleRejected(db, id, { ...summary, rejection });
  if (settled) {
    const result = { ...summary, allowance: { window, resetsAt } };
    await writeFileAtomic(join(runDir, "attempt-result.json"), `${JSON.stringify(result, null, 2)}\n`);
  }
  return settled;
}
