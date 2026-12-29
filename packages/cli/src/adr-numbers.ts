// The ADR numbers that a project's default branch already uses (ADR 0098).
import { execFileSync } from "node:child_process";
import { basename } from "node:path";
import type { AdrNumbering } from "@churn/contracts";

/** The highest number of an ADR in `directory` on the branch `target`, or 0 if it has none. */
export function highestAdrNumber(repo: string, target: string, { directory, filenamePattern }: AdrNumbering): number {
  const listed = execFileSync(
    "git",
    ["-C", repo, "ls-tree", "-z", "--name-only", "--full-tree", `refs/heads/${target}`, "--", `${directory}/`],
    { encoding: "utf8" },
  );
  const pattern = new RegExp(filenamePattern);
  let highest = 0;
  for (const path of listed.split("\0")) {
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
