import { join } from "node:path";
import type { ReservedOutcome } from "@churn/contracts";
import { writeFileAtomic } from "./files.ts";

/** The outcomes of any attempt that names none of its own. */
const defaultOutcomes: Record<"done" | ReservedOutcome, string> = {
  done: "The work is finished.",
  needs_input: "You cannot continue without an answer from the owner. Put the question in your final message.",
  failed: "You cannot do the work. Say why in your final message.",
};

/** Every section a brief may have, as `[id, heading]`, in the order that it stands in the brief. */
export const briefSections = [
  // Current work
  ["assignment", "Assignment"],
  ["note", "Note"],
  ["stage", "Stage"],
  ["directions", "The owner's directions"],
  ["conflict", "Resolve the conflict first"],
  ["unfinished", "Continue the unfinished work"],
  ["homeEdit", "Where to edit"],
  ["adrNumbers", "ADR numbers"],
  ["findings", "Findings to fix"],
  ["wholeReview", "The review of the whole change"],
  // Reporting
  ["findingsFormat", "Findings format 1"],
  ["outcomes", "Outcomes"],
  ["report", "Report"],
  // Reference
  ["goal", "Goal"],
  ["plan", "Plan"],
  ["need", "The feature's need"],
  ["settled", "Settled decisions"],
  ["decisions", "Draft decisions"],
  ["assumptions", "Draft assumptions"],
  ["workSoFar", "The work so far"],
  ["previousReview", "The previous review"],
  ["reference", "Factory definition reference"],
  ["slices", "Slices"],
  ["earlierReports", "Reports of earlier stages"],
  ["failedChecks", "Failed checks"],
  // Long reference, last
  ["changedFiles", "Changed files"],
  ["omittedFiles", "Files not pasted"],
  ["fixDiff", "The fix diff"],
  ["homePatch", "Home patch"],
  ["diff", "Diff"],
] as const;

export type BriefSectionId = (typeof briefSections)[number][0];

/** The bodies of a brief's sections, without headings. The renderer writes `outcomes` and `report` itself. */
export type BriefSections = Partial<Record<Exclude<BriefSectionId, "outcomes" | "report">, string>>;

const outcomesText = (outcomes: Record<string, string>) =>
  Object.entries(outcomes).map(([outcome, when]) => `- \`${outcome}\`: ${when}`).join("\n");

const reportText = (outcomes: Record<string, string>, ordinaryCommit: boolean) =>
  "Ending your turn ends your attempt. If you started a command in the background, wait for it in the foreground before you report.\n\n" +
  "Optionally, give one or two sentences total about what cost real time on standalone lines named `BLOCKED_BY:`, `WORKED_AROUND:`, and `WISH:`. Omit unused lines.\n\n" +
  "Finish with a final message that says what you did. Put the outcome alone on its last line, as " +
  `${Object.keys(outcomes).map((outcome) => `\`OUTCOME: ${outcome}\``).join(", ")}.` +
  (Object.hasOwn(outcomes, "done") ? ordinaryCommit
    ? " If your changes will create a commit, put `COMMIT: <subject>` before `OUTCOME: done`, using a conventional subject for this step, for example `COMMIT: fix(parser): preserve quoted fields`."
    : " Before that line you may add `COMMIT: <subject>`, a conventional-commit subject for your work." : "");

/**
 * A brief with its sections in the order of `briefSections`, after a list of where each one stands.
 * A section's text may hold headings of its own, so that list is what says where a section is.
 * With `moved`, what was moved to files of the run folder, a line before the list states that and the brief's size.
 */
export function renderBrief({
  attemptId,
  sections,
  outcomes = defaultOutcomes,
  ordinaryCommit = false,
  moved,
}: {
  attemptId: string;
  sections: BriefSections;
  outcomes?: Record<string, string>;
  ordinaryCommit?: boolean;
  moved?: string;
}): string {
  const bodies: Partial<Record<BriefSectionId, string>> = { ...sections, outcomes: outcomesText(outcomes), report: reportText(outcomes, ordinaryCommit) };
  const blocks = briefSections.flatMap(([id, heading]) => {
    const body = bodies[id]?.trim();
    return body ? [{ heading, text: `## ${heading}\n\n${body}` }] : [];
  });
  // Six lines stand before the rows, and a blank one after them. The size has a line and a blank one of its own.
  let line = 8 + blocks.length + (moved === undefined ? 0 : 2);
  const rows = blocks.map(({ heading, text }) => {
    const first = line;
    const last = first + text.split("\n").length - 1;
    line = last + 2;
    return `- ${heading}: lines ${first}-${last}, ${Buffer.byteLength(text)} bytes`;
  });
  const contents =
    "## Contents\n\nThe sections of this brief, with their lines in this file and their size in UTF-8 bytes. " +
    `Only these are sections: a heading inside one is part of its text.\n\n${rows.join("\n")}`;
  const render = (...size: string[]) =>
    `${[`# Attempt ${attemptId}`, ...size, contents, ...blocks.map(({ text }) => text)].join("\n\n")}\n`;
  if (moved === undefined) return render();
  const account = moved ? `Moved to files in the run folder: ${moved}.` : "Nothing was moved to files.";
  // The size counts its own digits. It only grows from one digit, until it holds.
  for (let bytes = 0; ;) {
    const brief = render(`This brief is ${bytes} bytes in UTF-8. ${account}`);
    if (Buffer.byteLength(brief) === bytes) return brief;
    bytes = Buffer.byteLength(brief);
  }
}

/** Writes brief.md into the run directory and returns its path. Only an attempt that can be `done` may name a commit. */
export async function writeBrief(
  runDir: string,
  brief: Parameters<typeof renderBrief>[0],
): Promise<string> {
  const path = join(runDir, "brief.md");
  await writeFileAtomic(path, renderBrief(brief));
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
): { outcome?: string; commit?: string; summary: string; feedback?: string } {
  const notes = new Map<string, string>();
  const lines = message.split("\n").filter((line) => {
    const match = line.match(/^\s*(BLOCKED_BY|WORKED_AROUND|WISH):([\s\S]*)$/);
    if (!match) return true;
    const value = match[2]!.trim();
    if (value) notes.set(match[1]!, value);
    return false;
  });
  const { at, value: outcome } = findLine(lines, "OUTCOME", "\\w+");
  if (!outcome || !Object.hasOwn(outcomes, outcome)) return { summary: lines.join("\n").trim() };
  const rest = lines.toSpliced(at, 1);
  const commit = findLine(rest, "COMMIT", ".+?");
  if (commit.value) rest.splice(commit.at, 1);
  const note = ["BLOCKED_BY", "WORKED_AROUND", "WISH"].flatMap((label) =>
    notes.has(label) ? [`${label}: ${notes.get(label)}`] : []).join("\n");
  const feedback = Array.from(note).slice(0, 600).join("");
  return { outcome, ...(commit.value && { commit: commit.value }), summary: rest.join("\n").trim(), ...(feedback && { feedback }) };
}
