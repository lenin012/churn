// The page that the factory writes to ai-memory about a merged work order (ADR 0029).
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { StatePaths } from "@churn/journal";
import { type Db, type MergeFailure, mergeRecord, type Order, orderHistory } from "./db.ts";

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

/** Writes the page of a merged order to ai-memory, if its repository opted in. The memory only advises, so this never throws. */
export function writeMemory(db: Db, paths: StatePaths, order: Order, log: (text: string) => void): void {
  try {
    if (!existsSync(join(order.repo, ".ai-memory.toml"))) return;
    // With a project home, only a committed marker opts in.
    if (order.homeCommit !== null) {
      const marker = `${mergeRecord(db, order.orderId).commit}:.ai-memory.toml`;
      if (spawnSync("git", ["-C", order.repo, "cat-file", "-e", marker]).status !== 0) return;
    }
    // No --workspace or --project: ai-memory takes them from the marker in the working directory.
    const args = [
      "write-page", "--path", `orders/${order.slug}.md`, "--title", order.title,
      "--kind", "fact", "--tier", "episodic", "-t", "work-order", "--body", "-",
    ];
    const { status, stderr, error } = spawnSync("ai-memory", args, {
      cwd: order.repo,
      input: page(db, paths, order.orderId),
      encoding: "utf8",
      timeout: 15_000,
      killSignal: "SIGKILL",
    });
    // The status first: a command that exits without reading the page can also give an EPIPE error.
    if (status) throw new Error(`ai-memory exited with ${status}: ${stderr.trim()}`);
    if (error) throw error;
    if (status !== 0) throw new Error("ai-memory was killed");
  } catch (error) {
    log(`memory page not written: ${(error as Error).message.replace(/\s*[\r\n]\s*/g, " ")}`);
  }
}

export function page(db: Db, paths: StatePaths, orderId: string): string {
  const { order, tasks } = orderHistory(db, orderId);
  const { commit, mergedAt, events } = mergeRecord(db, orderId);
  // `createOrder` writes `direct` on the goal's event, and `addInput` never does.
  const replies = events.filter((e) => e.kind === "input" && !("direct" in e.payload) && !("delegated" in e.payload));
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
                : f.cause === "review"
                  ? "- review: the change needs a new review"
                  : `- check: ${f.checks.map((check) => check.name).join(", ")}`,
            )
            .join("\n"),
        ]
      : []),
  ].join("\n\n")}\n`;
}
