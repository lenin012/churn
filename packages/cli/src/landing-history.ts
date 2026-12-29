// The lines that a landing changed, as the Git history of its repository shows them.
import { execFileSync } from "node:child_process";
import type { Records } from "./timing.ts";

type Attempts = Records["attempts"];

/**
 * The lines that the feature or order changed, as it landed: from below its own commits at the top of `commit` to
 * `commit`. Null when its commits do not show where it starts, as after a conflict folded some of them into one.
 */
export function changedLines(repo: string, commit: string, slugs: Set<string>, attempts: Attempts): number | null {
  return changedLinesOf(repo, [{ commit, slugs, attempts }])[0]!;
}

export interface Landing { commit: string; slugs: Set<string>; attempts: Attempts }

const linesOf = (numstat: string[]) => numstat.reduce((lines, row) => {
  const [added, removed] = row.split("\t");
  return lines + (Number(added) || 0) + (Number(removed) || 0);
}, 0);

/** `changedLines` of each landing, with a few `git` processes for all of them together. */
export function changedLinesOf(repo: string, landings: Landing[]): (number | null)[] {
  const git = (args: string[], input = "") => execFileSync("git", ["-C", repo, ...args],
    { encoding: "utf8", input, maxBuffer: Infinity, stdio: ["pipe", "pipe", "ignore"] });
  const history = new Map<string, { sha: string; parent: string | undefined; body: string }>();
  const read = (commit: string) => {
    const [top, ...rest] = git(["log", "-z", "--first-parent", "--max-count=1000", "--format=%H %P%n%B", commit])
      .split("\0").filter(Boolean).map((text) => {
        const end = text.indexOf("\n");
        const [sha, parent] = text.slice(0, end).split(" ");
        return { sha: sha!, parent: parent || undefined, body: text.slice(end + 1) };
      });
    for (const entry of [top!, ...rest]) history.set(entry.sha, entry);
    history.set(commit, top!);
    return top!;
  };
  /** The commit and the one below the landing's own commits; null when the history does not show them. */
  const pairOf = ({ commit, slugs, attempts }: Landing): [head: string, base: string] | null => {
    try {
      const landed = new Set<string>();
      let entry = history.get(commit) ?? read(commit);
      const head = entry.sha;
      let base: string | undefined;
      for (let n = 0; n < 1000; n++) {
        const trailer = /^Work order (\S+), attempt (\S+)\.$/m.exec(entry.body);
        if (!trailer || !slugs.has(trailer[1]!)) {
          base = entry.sha;
          break;
        }
        landed.add(trailer[2]!);
        if (!entry.parent) break;
        entry = history.get(entry.parent) ?? read(entry.parent);
      }
      const committed = attempts.filter((a) => a.headCommit && a.headCommit !== a.baseCommit);
      if (!base || !landed.size || committed.some((a) => !landed.has(a.attemptId))) return null;
      return [head, base];
    } catch {
      // The repository or the commit is gone.
      return null;
    }
  };
  const one = ([head, base]: [string, string]) => {
    try {
      return linesOf(git(["diff", "--numstat", "--no-ext-diff", "--no-textconv", base, head, "--"]).split("\n"));
    } catch {
      return null;
    }
  };
  /** The options that make `diff-tree` count as `git diff` does; null when no option can. */
  const diffOptions = () => {
    let settings = "";
    try {
      settings = git(["config", "-z", "--get-regexp", "^diff\\.(renames|ignoresubmodules|(.+\\.)?algorithm)$"]);
    } catch {
      // None is set.
    }
    // A later setting wins. One without a value is true.
    const set = new Map(settings.split("\0").filter(Boolean).map((setting) => {
      const [key, value] = setting.split("\n");
      return [key!, value?.toLowerCase() ?? "true"];
    }));
    if ([...set.keys()].some((key) => key !== "diff.renames" && key !== "diff.algorithm")) return null;
    const renames = set.get("diff.renames") ?? "true";
    const algorithm = set.get("diff.algorithm");
    return [
      ["copies", "copy"].includes(renames) ? "-C" : ["false", "no", "off", "0", ""].includes(renames) ? "--no-renames" : "-M",
      ...(algorithm === undefined ? [] : [`--diff-algorithm=${algorithm}`]),
    ];
  };
  /** The lines of each pair from one `diff-tree`; null when it cannot give them. */
  const together = (pairs: [string, string][]): number[] | null => {
    const options = diffOptions();
    if (!options) return null;
    try {
      const blocks: { header: string; rows: string[] }[] = [];
      const output = git(["diff-tree", "--stdin", "--always", "-r", "--numstat", "--no-ext-diff", "--no-textconv",
        ...options], pairs.map(([head, base]) => `${head} ${base}\n`).join(""));
      for (const row of output.split("\n").filter(Boolean)) {
        if (row.includes("\t")) blocks.at(-1)!.rows.push(row);
        else blocks.push({ header: row, rows: [] });
      }
      const matched = blocks.length === pairs.length && blocks.every((b, i) => b.header.startsWith(pairs[i]![0]));
      return matched ? blocks.map((block) => linesOf(block.rows)) : null;
    } catch {
      return null;
    }
  };

  const pairs = landings.map(pairOf);
  const found = pairs.filter((pair) => pair !== null);
  const counted = found.length > 1 ? together(found) : null;
  let next = 0;
  return pairs.map((pair) => (pair === null ? null : counted ? counted[next++]! : one(pair)));
}
