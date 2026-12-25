// The page that the factory writes to ai-memory about a merged work order (ADR 0029).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { StatePaths } from "@sf/journal";
import { type Db, type MergeFailure, mergeRecord, orderHistory } from "./db.ts";

const KEPT_LINES = 30;

/** Quoted, because the text may hold headings of its own. */
const quoted = (text: string) => text.trim().replace(/^/gm, "> ");

function quotedStart(text: string): string {
  const lines = text.trim().split("\n");
  return quoted(lines.length <= KEPT_LINES ? text : [...lines.slice(0, KEPT_LINES), "[cut]"].join("\n"));
}

/** An attempt that was lost or never started has no result file. */
function refusedCalls(runDir: string): { tool: string; input: string }[] {
  try {
    return JSON.parse(readFileSync(join(runDir, "attempt-result.json"), "utf8")).denied;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return [];
  }
}

export function page(db: Db, paths: StatePaths, orderId: string): string {
  const { order, tasks } = orderHistory(db, orderId);
  const { commit, mergedAt, events } = mergeRecord(db, orderId);
  // `createOrder` writes `direct` on the goal's event, and `addInput` never does.
  const replies = events.filter((e) => e.kind === "input" && !("direct" in e.payload));
  const failures = events.filter((e) => e.kind === "merge_failed").map((e): MergeFailure => e.payload);
  // From the event, because a later proof of the same commit replaces the row in `proofs`.
  const failedChecks = (attemptId: string): string[] =>
    events
      .find((e) => e.eventId === `ended:${attemptId}`)
      ?.payload.proofs.filter((p: { passed: boolean }) => !p.passed)
      .map((p: { name: string }) => p.name) ?? [];

  const attempt = (a: (typeof tasks)[number]["attempts"][number]) => {
    const failed = failedChecks(a.attemptId);
    const refused = refusedCalls(paths.attempt(a.attemptId));
    return [
      `#### Attempt ${a.attemptId}`,
      `Result: ${a.result}. Outcome: ${a.outcome ?? "none"}.`,
      ...(a.summary ? [quotedStart(a.summary)] : []),
      ...(failed.length ? [`Failed checks: ${failed.join(", ")}`] : []),
      // A command may have several lines, which would break out of its list item.
      ...(refused.length
        ? [`Refused calls:\n${refused.map((c) => `- ${c.tool}: ${c.input.replace(/\s*\n\s*/g, " ")}`).join("\n")}`]
        : []),
    ];
  };

  return `${[
    `# ${order.title}`,
    `Merged as ${commit} at ${mergedAt}.`,
    "## Goal",
    quoted(order.goal),
    ...(replies.length ? ["## Owner's replies", ...replies.map((e) => quoted(e.payload.text))] : []),
    "## Tasks",
    ...tasks.flatMap((task) => [
      `### Task ${task.n}: ${task.role}, ${task.state}`,
      quotedStart(task.brief),
      ...task.attempts.flatMap(attempt),
    ]),
    ...(failures.length
      ? [
          "## Failed merges",
          failures
            .map((f) =>
              f.cause === "conflict"
                ? `- conflict: ${f.files.join(", ")}`
                : `- check: ${f.checks.map((check) => check.name).join(", ")}`,
            )
            .join("\n"),
        ]
      : []),
  ].join("\n\n")}\n`;
}
