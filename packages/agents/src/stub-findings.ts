// The finding records that a scripted reviewer's verdict needs, so that a script can say just the verdict.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";

interface Earlier {
  id: string;
  required: boolean;
  state: "open" | "fixed";
}

const VERDICT = /^[*`]*\s*OUTCOME:\s*(approve|changes_requested|too_large)\b/;

/** `message` with valid findings before its verdict line, if the attempt asks for them and it gives none. */
export function scriptedFindings(briefPath: string, message: string): string {
  let format: { earlier: Earlier[] } | undefined;
  try {
    format = JSON.parse(readFileSync(join(dirname(briefPath), "attempt.json"), "utf8")).review?.findings;
  } catch {
    return message;
  }
  const lines = message.split("\n");
  const at = lines.findLastIndex((line) => VERDICT.test(line.trim()));
  if (!format || at < 0 || /^\s*```+json/m.test(message)) return message;

  const open = format.earlier.filter((finding) => finding.state === "open" && finding.required);
  let findings: object[];
  if (VERDICT.exec(lines[at]!.trim())![1] === "approve") {
    findings = open.map((finding) => ({ ...finding, state: "fixed" }));
  } else if (open.length) {
    findings = open;
  } else {
    findings = [{
      id: `F${format.earlier.length + 1}`, file: "stub", startLine: 1, endLine: 1, kind: "other", required: true,
      text: "As the summary says.", state: "open",
    }];
  }
  return lines.toSpliced(at, 0, "```json", JSON.stringify({ findings }), "```").join("\n");
}
