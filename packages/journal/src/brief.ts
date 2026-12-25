import type { ReservedOutcome, RunId, Stage, WorkItem } from "@sf/contracts";
import { writeFileAtomic } from "./files.ts";
import type { StatePaths } from "./paths.ts";

export interface BriefRequest {
  item: WorkItem;
  runId: RunId;
  stage: Stage;
  feedback?: string;
}

const reserved: Record<ReservedOutcome, string> = {
  needs_input: "You cannot continue without an answer from the owner. Put the question in your report.",
  failed: "You cannot do the work. Say why in your report.",
};

/** The outcomes a worker may report in a stage, each with when to choose it. Gate answers are the owner's. */
function allowedOutcomes(stage: Stage): Map<string, string | undefined> {
  const outcomes = new Map<string, string | undefined>();
  for (const edge of stage.to) {
    for (const outcome of edge.outcomes) {
      if (!stage.gate?.answers.includes(outcome)) outcomes.set(outcome, edge.when);
    }
  }
  for (const outcome of stage.gate?.openOn ?? []) outcomes.set(outcome, `Opens the "${stage.gate!.name}" gate for the owner.`);
  for (const [outcome, when] of Object.entries(reserved)) outcomes.set(outcome, when);
  return outcomes;
}

function earlierReports({ item, stage }: BriefRequest): string[] {
  const latest = new Map<string, string>();
  for (const run of item.runs) {
    if (run.stage === stage.name || !run.result) continue;
    latest.delete(run.stage);
    latest.set(run.stage, `## Report from ${run.stage} (${run.result.outcome})\n\n${run.result.text}`);
  }
  return [...latest.values()];
}

/** Writes brief.md and outcomes.json into the run directory and returns the path of the brief. */
export async function writeBrief(paths: StatePaths, request: BriefRequest): Promise<string> {
  const { item, runId, stage, feedback } = request;
  const outcomes = allowedOutcomes(stage);
  const sections = [
    `# Run ${runId}`,
    `## Work item: ${item.title}`,
    item.body,
    `## Your task\n\n${stage.prompt}`,
    stage.inputs && `## Inputs\n\n${stage.inputs}`,
    ...earlierReports(request),
    feedback && `## Feedback\n\n${feedback}`,
    `## Outcomes\n\n${[...outcomes].map(([outcome, when]) => (when ? `- \`${outcome}\`: ${when}` : `- \`${outcome}\``)).join("\n")}`,
    `## Report\n\nWhen you finish, run this command once with one of the outcomes above:\n\n` +
      "```sh\n" +
      `${paths.sf} report ${runId} --outcome <word> <<'EOF'\n<your report, in Markdown>\nEOF\n` +
      "```",
  ];
  await writeFileAtomic(paths.outcomes(runId), JSON.stringify([...outcomes.keys()]));
  await writeFileAtomic(paths.brief(runId), `${sections.filter(Boolean).join("\n\n")}\n`);
  return paths.brief(runId);
}
