// Whether a landed group went through at the first try, which a landing stores and `churn report` shows (ADR 0112).
import { TOO_LARGE } from "./review.ts";

/** Statements of one transaction each read the clock, so what they record may differ by this much. */
export const SAME = 1000;
const ms = (at: string) => Date.parse(at);

/** The records of every order of one group. */
export type FirstPassEvidence = {
  attempts: {
    attemptId: string; taskId: string; result: string; outcome: string | null; startedAt: string; endedAt: string | null;
  }[];
  /** The attempts whose start the outbox recorded. */
  started: Set<string>;
  changes: { name: string; orderId: string; at: string }[];
  events: { kind: string }[];
  ownerGates: { orderId: string; openedAt: string }[];
};

/** Whether the group went through at the first try; null when a failed merge may have left no record. */
export function firstPassOf({ attempts, started, changes, events, ownerGates }: FirstPassEvidence): boolean | null {
  const reviewed = attempts.some((a) =>
    a.result === "reported" && (a.outcome === "changes_requested" || a.outcome === TOO_LARGE));
  const retried = attempts.some((a) => a.result !== "not_started" && attempts.some((earlier) =>
    earlier !== a && earlier.taskId === a.taskId && !["not_started", "stopped"].includes(earlier.result) &&
    earlier.endedAt !== null && ms(earlier.endedAt) <= ms(a.startedAt)));
  if (reviewed || retried || events.some((e) => e.kind === "merge_failed")) return false;
  // A failed merge that records no event blocks the order, so only the blocks of owner gates rule one out.
  const atGate = (block: FirstPassEvidence["changes"][number]) =>
    ownerGates.some((gate) => gate.orderId === block.orderId && Math.abs(ms(gate.openedAt) - ms(block.at)) <= SAME);
  const known = attempts.every((a) => started.has(a.attemptId)) &&
    changes.every((change) => change.name !== "order.blocked" || atGate(change));
  return known ? true : null;
}
