import { join } from "node:path";
import type { ReservedOutcome } from "@churn/contracts";
import { writeFileAtomic } from "./files.ts";

/** The outcomes of any attempt that names none of its own. */
const defaultOutcomes: Record<"done" | ReservedOutcome, string> = {
  done: "The work is finished.",
  needs_input: "You cannot continue without an answer from the owner. Put the question in your final message.",
  failed: "You cannot do the work. Say why in your final message.",
};

/** Writes brief.md into the run directory and returns its path. Only an attempt that can be `done` may name a commit. */
export async function writeBrief(
  runDir: string,
  { attemptId, brief, outcomes = defaultOutcomes }: { attemptId: string; brief: string; outcomes?: Record<string, string> },
): Promise<string> {
  const sections = [
    `# Attempt ${attemptId}`,
    brief.trim(),
    `## Outcomes\n\n${Object.entries(outcomes).map(([outcome, when]) => `- \`${outcome}\`: ${when}`).join("\n")}`,
    "## Report\n\nEnding your turn ends your attempt. If you started a command in the background, wait for it in the foreground before you report.\n\n" +
      "Finish with a final message that says what you did. Put the outcome alone on its last line, as " +
      `${Object.keys(outcomes).map((outcome) => `\`OUTCOME: ${outcome}\``).join(", ")}.` +
      (Object.hasOwn(outcomes, "done") ? " Before that line you may add `COMMIT: <subject>`, a conventional-commit subject for your work." : ""),
  ];
  const path = join(runDir, "brief.md");
  await writeFileAtomic(path, `${sections.join("\n\n")}\n`);
  return path;
}

/** The last line that starts with `key:`. A model may set it in bold or code. */
function findLine(lines: string[], key: string, value: string) {
  const at = lines.findLastIndex((line) => new RegExp(`^[*\`]*\\s*${key}:`).test(line.trim()));
  return { at, value: lines[at]?.trim().match(new RegExp(`^(\\*+|\`+)?\\s*${key}:\\s*(${value})\\s*\\1$`))?.[2] };
}

/**
 * The outcome and the commit subject are the last `OUTCOME:` and `COMMIT:` lines of the agent's last message;
 * the summary is the rest.
 */
export function readReport(
  message: string,
  outcomes: Record<string, string> = defaultOutcomes,
): { outcome?: string; commit?: string; summary: string } {
  const lines = message.split("\n");
  const { at, value: outcome } = findLine(lines, "OUTCOME", "\\w+");
  if (!outcome || !Object.hasOwn(outcomes, outcome)) return { summary: message.trim() };
  const rest = lines.toSpliced(at, 1);
  const commit = findLine(rest, "COMMIT", ".+?");
  if (commit.value) rest.splice(commit.at, 1);
  return { outcome, ...(commit.value && { commit: commit.value }), summary: rest.join("\n").trim() };
}
