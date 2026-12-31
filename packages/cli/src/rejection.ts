// An attempt that the Claude allowance ended (ADR 0060): how it is told apart, and how it is settled.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { AllowanceRejection, Direction } from "@churn/contracts";
import { writeFileAtomic } from "@churn/journal";
import { recordHold } from "./allowance.ts";
import { type Db, isStopped, settleRejected, type Usage } from "./db.ts";
import type { AttemptRecord } from "./start.ts";
import { transcriptReader } from "./worker-adapter.ts";

/**
 * The rejection that ended an unreported attempt on Claude Code, if its transcript confirms one. A gateway's limit is
 * not the subscription's allowance, so its error is an ordinary one.
 */
export function confirmedRejection(
  { harness, gateway }: AttemptRecord,
  direction: Direction | undefined,
  result: string,
): AllowanceRejection | undefined {
  if (gateway || harness !== "claude-code" || !["no_report", "over_minutes", "lost"].includes(result)) return undefined;
  return direction?.apiError?.rejection;
}

/**
 * What an attempt whose wrapper is gone left in its run directory, with its rejection if that is confirmed. Returns
 * undefined when `attempt.json` is unreadable.
 */
export async function lostReading(runDir: string) {
  let record: AttemptRecord;
  try {
    record = JSON.parse(readFileSync(join(runDir, "attempt.json"), "utf8"));
  } catch {
    return undefined;
  }
  const direction = record.transcriptPath
    ? await transcriptReader(record.harness)?.settlement(record.transcriptPath, record.transcriptOffset)
    : undefined;
  return { record, direction, rejection: confirmedRejection(record, direction, "lost") };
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
  usage?: Usage,
): Promise<{ newlyBlocked?: string } | undefined> {
  if (isStopped(db, id)) return undefined;
  const { window, resetsAt } = rejection;
  recordHold(top, account, { window, model: null, since: new Date().toISOString(), until: resetsAt });
  const settled = settleRejected(db, id, { ...summary, rejection, usage });
  if (settled) {
    const result = { ...summary, allowance: { window, resetsAt } };
    await writeFileAtomic(join(runDir, "attempt-result.json"), `${JSON.stringify(result, null, 2)}\n`);
  }
  return settled;
}
