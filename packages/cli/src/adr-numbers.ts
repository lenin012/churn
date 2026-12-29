// The ADR numbers that a project uses and reserves (ADR 0098).
import { execFileSync } from "node:child_process";
import { basename } from "node:path";
import type { AdrNumbering } from "@churn/contracts";
import type { ReservedAdr } from "./db.ts";
import { collapse } from "./draft.ts";

/** The part of a brief that names the order's reserved numbers, or "" if it has none. */
export function adrNumbersSection(numbers: ReservedAdr[]): string {
  if (!numbers.length) return "";
  const { directory, filenamePattern } = numbers[0]!;
  return `

## ADR numbers

This work order has these ADR numbers:

${numbers.map(({ number, decision }) => `- ${number}: ${collapse(decision)}`).join("\n")}

Put each ADR in \`${directory}\`, with a file name that matches \`${filenamePattern}\`.
Write the number as the pattern asks, such as with leading zeros.
Use only these numbers for new ADRs. Take another only if a check reports a duplicate, and then as that check says.`;
}

/** The highest number of an ADR in `directory` on the branch `target`, or 0 if it has none. */
export function highestAdrNumber(repo: string, target: string, { directory, filenamePattern }: AdrNumbering): number {
  const listed = execFileSync(
    "git",
    ["-C", repo, "ls-tree", "-z", "--name-only", "--full-tree", `refs/heads/${target}`, "--", `${directory}/`],
    { encoding: "utf8" },
  );
  const pattern = new RegExp(filenamePattern);
  let highest = 0;
  for (const path of listed.split("\0").filter(Boolean)) {
    const match = pattern.exec(basename(path));
    if (!match) continue;
    const number = Number(match[1]);
    if (!/^\d+$/.test(match[1] ?? "") || !Number.isSafeInteger(number)) {
      throw new Error(`${path} matches x-churn.adrNumbering.filenamePattern, but its group is not a usable number`);
    }
    highest = Math.max(highest, number);
  }
  return highest;
}
