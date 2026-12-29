// The typed findings of a review: what a report must hold, and how it is shown (ADR 0114).

export const KINDS = ["wrong-behavior", "missing-test", "weakened-check", "outside-plan", "other"] as const;

export interface Finding {
  id: string;
  file: string;
  startLine: number;
  endLine: number;
  kind: (typeof KINDS)[number];
  required: boolean;
  text: string;
  state: "open" | "fixed";
}

const isText = (value: unknown) => typeof value === "string" && value.trim() !== "";
const isLine = (value: unknown) => Number.isInteger(value) && (value as number) > 0;

/** What each field must be, and how to say that it is not. */
const FIELDS: Record<keyof Finding, [(value: unknown) => boolean, string]> = {
  id: [(value) => typeof value === "string" && /^[A-Za-z0-9][\w-]{0,39}$/.test(value),
    "must be up to 40 letters, digits, _ or -, and start with a letter or digit"],
  file: [isText, "must be a text that is not blank"],
  startLine: [isLine, "must be a positive integer"],
  endLine: [isLine, "must be a positive integer"],
  kind: [(value) => KINDS.includes(value as Finding["kind"]), `must be one of ${KINDS.join(", ")}`],
  required: [(value) => typeof value === "boolean", "must be true or false"],
  text: [isText, "must be a text that is not blank"],
  state: [(value) => value === "open" || value === "fixed", 'must be "open" or "fixed"'],
};

function shapeProblems(value: unknown[]): string[] {
  const problems: string[] = [];
  const ids = new Set<unknown>();
  value.forEach((entry, index) => {
    const at = `findings[${index}]`;
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      problems.push(`${at}: must be an object`);
      return;
    }
    const finding = entry as Record<string, unknown>;
    for (const [field, [fits, must]] of Object.entries(FIELDS)) {
      if (!Object.hasOwn(finding, field)) problems.push(`${at}.${field}: is missing`);
      else if (!fits(finding[field])) problems.push(`${at}.${field}: ${must}`);
    }
    for (const field of Object.keys(finding)) {
      if (!Object.hasOwn(FIELDS, field)) problems.push(`${at}.${field}: is not a field of a finding`);
    }
    if (isLine(finding.startLine) && isLine(finding.endLine) && (finding.endLine as number) < (finding.startLine as number)) {
      problems.push(`${at}.endLine: must not be before startLine`);
    }
    if (ids.has(finding.id)) problems.push(`${at}.id: is used more than once`);
    ids.add(finding.id);
  });
  return problems;
}

/** The findings of a report with this outcome, after those that the order's reviews recorded before. */
export function checkFindings(
  value: unknown,
  earlier: Finding[],
  outcome: string,
): { findings: Finding[] } | { problems: string[] } {
  if (!Array.isArray(value)) return { problems: ["findings: must be an array"] };
  const problems = shapeProblems(value);
  if (problems.length) return { problems };
  const findings = value as Finding[];

  const before = new Map(earlier.map((finding) => [finding.id, finding]));
  findings.forEach((finding, index) => {
    const at = `findings[${index}]`;
    const known = before.get(finding.id);
    if (!known) {
      if (finding.state !== "open") problems.push(`${at}.state: a new finding must be "open"`);
      return;
    }
    for (const field of ["text", "kind"] as const) {
      if (finding[field] !== known[field]) problems.push(`${at}.${field}: must stay as it was for ${finding.id}`);
    }
    if (known.state === "open" && known.required && finding.state === "open" && !finding.required) {
      problems.push(`${at}.required: must stay true while ${finding.id} is open`);
    }
  });
  const given = new Set(findings.map((finding) => finding.id));
  for (const { id, state, required } of earlier) {
    if (state === "open" && required && !given.has(id)) {
      problems.push(`findings: the earlier finding ${id} is missing; give it as "open" or "fixed"`);
    }
  }

  const blocking = findings.some((finding) => finding.state === "open" && finding.required);
  if (outcome === "approve" && blocking) problems.push("findings: approve allows no open required finding");
  if ((outcome === "changes_requested" || outcome === "too_large") && !blocking) {
    problems.push(`findings: ${outcome} needs at least one open required finding`);
  }
  return problems.length ? { problems } : { findings };
}

// A line break in a text could otherwise start a line that the report counts as another finding.
const oneLine = (text: string) => text.replace(/[\r\n\u2028\u2029]+/g, " ");

export function findingLines(findings: Finding[]): string[] {
  return findings.map(({ id, file, startLine, endLine, kind, required, text, state }) => {
    const label = state === "fixed" ? `fixed [${kind}]` : required ? `required [${kind}]` : "note";
    return `${label} ${oneLine(file)}:${startLine}-${endLine} ${id}: ${oneLine(text)}`;
  });
}

export function reviewText(summary: string, findings: Finding[] | null): string {
  return findings === null ? summary : [summary, "", ...findingLines(findings)].join("\n");
}
