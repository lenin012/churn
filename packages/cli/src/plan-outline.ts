// What a brief says of a plan that it links in place of pasting it (ADR 0151).
import type { BriefFiles } from "./brief-files.ts";

export interface PlanStep {
  n: number;
  title: string;
  goal: string;
  /** The step's first and last line in the plan, from 1. */
  first: number;
  last: number;
  /** The files to change and the files only to read, where the plan says them. */
  change?: string[];
  read?: string[];
}

/** The ways to write a step, in the order tried. Each gives the heading marks, the number and the title. */
const FORMS = [
  /^(?<marks>#{1,6})\s+(?:\*\*|__)?Step\s+(?<n>\d+)\b(?<title>.*)$/i,
  /^(?:\*\*|__)?Step\s+(?<n>\d+)\b(?<title>.*)$/i,
  /^(?<marks>#{1,6})\s+(?:\*\*|__)?(?<n>\d+)\.(?=\s)(?<title>.*)$/,
  /^(?<n>\d+)\.(?=\s)(?<title>.*)$/,
];

const HEADING = /^(#{1,6})\s/;
const ITEM = /^\s*(?:[-*+]|\d+\.)\s/;
/** A line that starts the next part of a step, such as `**Test:**` or `Check: ...`. */
const LABEL = /^\s*(?:[-*+]\s+)?(?:(?:\*\*|__)[A-Z][^`*]*(?::(?:\*\*|__)|(?:\*\*|__):)|[A-Z][A-Za-z ]{0,40}:(?:\s|$))/;
const GOAL = /^\s*(?:[-*+]\s+)?(?:\*\*|__)?Goal(?:\*\*|__)?\s*:(?:\*\*|__)?(.*)$/i;
const FILES = /^(\s*)([-*+]\s+)?(?:\*\*|__)?Files (to change|(?:only )?to read)(?:\*\*|__)?\s*(?::(?:\*\*|__)?(.*))?$/i;
const FILE_NAME = /\.(?:[cm]?[jt]sx?|json|md|ya?ml|toml|py|rs|go|sh|css|html|sql|txt)$/;
const GOAL_LIMIT = 300;

/** The lines with those of fenced blocks blanked, so that nothing in one counts. Their number stays. */
function unfenced(lines: string[]): (string | null)[] {
  let fence: string | undefined;
  return lines.map((line) => {
    const mark = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence === undefined) {
      fence = mark;
      return mark === undefined ? line : null;
    }
    if (mark?.startsWith(fence) && line.trim() === mark) fence = undefined;
    return null;
  });
}

function goalOf(lines: (string | null)[]): string {
  const at = lines.findIndex((line) => line !== null && GOAL.test(line));
  if (at < 0) return "";
  const paragraph = [GOAL.exec(lines[at]!)![1]!.trim()];
  for (const line of lines.slice(at + 1)) {
    const empty = paragraph.join("") === "";
    if (line !== null && !line.trim() && empty) continue;
    if (line === null || !line.trim() || HEADING.test(line) || LABEL.test(line) || (!empty && ITEM.test(line))) break;
    paragraph.push(line.trim());
  }
  return paragraph.join(" ").trim();
}

/** The block after the label of a file set, on its line or below it. */
function filesOf(lines: (string | null)[], read: boolean): string[] | undefined {
  const at = lines.findIndex((line) => line !== null && (FILES.exec(line)?.[3]?.toLowerCase().endsWith("read") === read));
  if (at < 0) return undefined;
  const [, indent, marker, , rest = ""] = FILES.exec(lines[at]!)!;
  const inline = rest.trim() !== "";
  const block = [rest];
  let gap = false;
  let list = false;
  for (const line of lines.slice(at + 1)) {
    if (line !== null && !line.trim()) {
      gap = block.join("").trim() !== "";
      continue;
    }
    if (line === null || HEADING.test(line) || LABEL.test(line)) break;
    const item = ITEM.test(line);
    const deeper = line.search(/\S/) > indent!.length;
    if (marker ? !deeper : !deeper && ((gap && (inline || !item)) || (list && !item))) break;
    block.push(line);
    gap = false;
    list ||= item;
  }
  const text = block.join("\n");
  const paths = [...text.matchAll(/`([^`\n]+)`/g)]
    .map((match) => match[1]!.replace(/:\d+(?:-\d+)?$/, ""))
    .filter((path) => !/\s/.test(path) && (path.includes("/") || FILE_NAME.test(path)));
  if (paths.length) return [...new Set(paths)];
  return /^\W*none\b/i.test(text) ? [] : undefined;
}

/** The numbered steps of a plan, or none where they cannot be told apart. */
export function planSteps(plan: string): PlanStep[] {
  const all = plan.replace(/\n+$/, "").split("\n");
  const lines = unfenced(all);
  for (const form of FORMS) {
    const found = lines.flatMap((line, at) => {
      const groups = line === null ? undefined : form.exec(line)?.groups;
      return groups ? [{ at, n: Number(groups.n), level: groups.marks?.length, title: groups.title! }] : [];
    });
    if (!found.length || found.some((step, i) => step.n !== i + 1)) continue;
    return found.map(({ at, n, level = 6, title }, i) => {
      // The last step also ends at a heading of its own level or higher.
      let end = found[i + 1]?.at ?? lines.findIndex((line, j) => j > at && (HEADING.exec(line ?? "")?.[1]!.length ?? 7) <= level);
      if (end < 0) end = all.length;
      const own = lines.slice(at, end);
      const name = title.replace(/\*\*|__/g, "").replace(/^[\s:.)\u2013\u2014-]+/, "").trim();
      const goal = goalOf(own) || name;
      const change = filesOf(own, false);
      const read = filesOf(own, true);
      return {
        n,
        title: name,
        goal: goal.length > GOAL_LIMIT ? `${goal.slice(0, GOAL_LIMIT)}…` : goal,
        first: at + 1,
        last: end,
        ...(change && { change }),
        ...(read && { read }),
      };
    });
  }
  return [];
}

function fileSet(files: string[] | undefined): string {
  if (!files) return "could not be read from the plan, so open the step";
  return files.map((file) => `\`${file}\``).join(", ") || "none";
}

/**
 * What stands for the plan in the brief, which gets the plan as a file: for a reviewer with a row for each step. Gives
 * nothing for a missing or blank plan.
 */
export function linkedPlan(plan: string | undefined, reviewing: boolean, files: BriefFiles): string | undefined {
  if (!plan?.trim()) return undefined;
  const text = `${plan.trim()}\n`;
  const link = `The whole plan is in the file \`${files.add("plan", "plan", text)}\`.`;
  if (!reviewing) return `${link} Open it when a finding, a failed check or the goal turns on what the plan asks.`;
  const steps = planSteps(text);
  if (!steps.length) return `${link} Its steps could not be told apart, so read the whole plan.`;
  const rows = steps.map(({ n, goal, first, last, change, read }) =>
    `- Step ${n}, lines ${first}-${last} of that file: ${goal}\n  - Files to change: ${fileSet(change)}\n` +
    `  - Files only to read: ${fileSet(read)}`);
  return `${link} Its steps, each with its lines in that file. A file set leaves out a name that has no slash and no ` +
    `common file extension, such as \`Makefile\`, so open the step for the exact set:\n\n${rows.join("\n")}`;
}
