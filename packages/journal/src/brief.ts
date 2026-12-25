import { join } from "node:path";
import type { ReservedOutcome } from "@sf/contracts";
import { writeFileAtomic } from "./files.ts";

const outcomes: Record<"done" | ReservedOutcome, string> = {
  done: "The work is finished.",
  needs_input: "You cannot continue without an answer from the owner. Put the question in your summary.",
  failed: "You cannot do the work. Say why in your summary.",
};

/** Writes brief.md and outcomes.json into the run directory and returns the path of the brief. */
export async function writeBrief(runDir: string, { attemptId, brief, sf }: { attemptId: string; brief: string; sf: string }): Promise<string> {
  const sections = [
    `# Attempt ${attemptId}`,
    brief.trim(),
    `## Outcomes\n\n${Object.entries(outcomes).map(([outcome, when]) => `- \`${outcome}\`: ${when}`).join("\n")}`,
    `## Report\n\nWhen you finish, run this command once with one of the outcomes above:\n\n` +
      "```sh\n" +
      `${sf} report ${attemptId} <outcome> --summary '<what you did, in Markdown>'\n` +
      "```",
  ];
  const path = join(runDir, "brief.md");
  await writeFileAtomic(join(runDir, "outcomes.json"), JSON.stringify(Object.keys(outcomes)));
  await writeFileAtomic(path, `${sections.join("\n\n")}\n`);
  return path;
}
