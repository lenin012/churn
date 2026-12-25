import { join } from "node:path";
import type { ReservedOutcome } from "@sf/contracts";
import { writeFileAtomic } from "./files.ts";

const outcomes: Record<"done" | ReservedOutcome, string> = {
  done: "The work is finished.",
  needs_input: "You cannot continue without an answer from the owner. Put the question in your final message.",
  failed: "You cannot do the work. Say why in your final message.",
};

/** Writes brief.md into the run directory and returns its path. */
export async function writeBrief(runDir: string, { attemptId, brief }: { attemptId: string; brief: string }): Promise<string> {
  const sections = [
    `# Attempt ${attemptId}`,
    brief.trim(),
    `## Outcomes\n\n${Object.entries(outcomes).map(([outcome, when]) => `- \`${outcome}\`: ${when}`).join("\n")}`,
    "## Report\n\nFinish with a final message that says what you did. Put the outcome alone on its last line, as " +
      `${Object.keys(outcomes).map((outcome) => `\`OUTCOME: ${outcome}\``).join(", ")}.`,
  ];
  const path = join(runDir, "brief.md");
  await writeFileAtomic(path, `${sections.join("\n\n")}\n`);
  return path;
}

/** The outcome is the last `OUTCOME:` line of the agent's last message; the summary is the rest. */
export function readReport(message: string): { outcome?: string; summary: string } {
  const lines = message.split("\n");
  // A model may set the line in bold or code.
  const at = lines.findLastIndex((line) => /^[*`]*\s*OUTCOME:/.test(line.trim()));
  const outcome = lines[at]?.trim().match(/^(\*+|`+)?\s*OUTCOME:\s*(\w+)\s*\1$/)?.[2];
  if (!outcome || !Object.hasOwn(outcomes, outcome)) return { summary: message.trim() };
  return { outcome, summary: lines.toSpliced(at, 1).join("\n").trim() };
}
