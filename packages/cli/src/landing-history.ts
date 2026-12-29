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

/** `changedLines` of each landing, by its commit trailers alone, as the readers count it. */
export function changedLinesOf(repo: string, landings: Landing[]): (number | null)[] {
  return countLandings(repo, landings, { trailersOnly: true }).map((counted) => counted?.lines ?? null);
}

/** The lines of a landing, the commit that they were counted from, and what showed that commit. */
export interface Counted { lines: number; base: string; source: "attempt_ranges" | "trailers" }

/**
 * Counts each landing with a few `git` processes for all of them together. It starts from the ranges that the attempts
 * recorded, or else from the trailers, and gives null where neither shows the target just before the landing.
 */
export function countLandings(
  repo: string, landings: Landing[], { trailersOnly = false } = {},
): (Counted | null)[] {
  const git = (args: string[], input = "") => execFileSync("git", ["-C", repo, ...args],
    { encoding: "utf8", input, maxBuffer: Infinity, stdio: ["pipe", "pipe", "ignore"] });
  type Entry = { sha: string; parent: string | undefined; merge: boolean; body: string };
  const history = new Map<string, Entry>();
  const read = (commit: string) => {
    const [top, ...rest] = git(["log", "-z", "--first-parent", "--max-count=1000", "--format=%H %P%n%B", commit])
      .split("\0").filter(Boolean).map((text) => {
        const end = text.indexOf("\n");
        const [sha, parent, second] = text.slice(0, end).split(" ");
        return { sha: sha!, parent: parent || undefined, merge: Boolean(second), body: text.slice(end + 1) };
      });
    for (const entry of [top!, ...rest]) history.set(entry.sha, entry);
    history.set(commit, top!);
    return top!;
  };
  const entryOf = (commit: string) => history.get(commit) ?? read(commit);
  const trailerOf = (entry: Entry) => /^Work order (\S+), attempt (\S+)\.$/m.exec(entry.body);
  /**
   * The base of the chain of attempt ranges that ends at `top`, if the chain has every attempt that committed. Each link
   * must be on the first-parent history of `top`: a rebase or a merge of the target leaves an older base in the chain.
   */
  const rangeBase = (top: Entry, slugs: Set<string>, committed: Attempts): string | null => {
    const links = new Set<Attempts[number]>();
    let base = top.sha;
    for (;;) {
      const link = committed.find((a) => a.headCommit === base && !links.has(a));
      if (!link?.baseCommit) break;
      links.add(link);
      base = link.baseCommit;
    }
    if (!links.size || links.size < committed.length) return null;
    const passed = new Set<string>();
    let entry = top;
    for (let n = 0; n < 1000 && entry.sha !== base; n++) {
      const trailer = trailerOf(entry);
      // Another order's commit in the range was on the target before this landing.
      if (entry.merge || !entry.parent || (trailer && !slugs.has(trailer[1]!))) return null;
      passed.add(entry.sha);
      entry = entryOf(entry.parent);
    }
    return entry.sha === base && [...links].every((a) => passed.has(a.headCommit!)) ? base : null;
  };
  /** The commit below the landing's own commits, where each attempt that committed has a trailer on one of them. */
  const trailerBase = (top: Entry, slugs: Set<string>, committed: Attempts): string | null => {
    const landed = new Set<string>();
    let entry = top;
    let base: string | undefined;
    for (let n = 0; n < 1000; n++) {
      const trailer = trailerOf(entry);
      if (!trailer || !slugs.has(trailer[1]!)) {
        base = entry.sha;
        break;
      }
      if (entry.merge && !trailersOnly) return null;
      landed.add(trailer[2]!);
      if (!entry.parent) break;
      entry = entryOf(entry.parent);
    }
    return base && landed.size && committed.every((a) => landed.has(a.attemptId)) ? base : null;
  };
  /** The commit, the one below the landing, and what showed it; null when the history does not show them. */
  const rangeOf = ({ commit, slugs, attempts }: Landing) => {
    try {
      const top = entryOf(commit);
      const committed = attempts.filter((a) => a.headCommit && a.headCommit !== a.baseCommit);
      const recorded = trailersOnly ? null : rangeBase(top, slugs, committed);
      const base = recorded ?? trailerBase(top, slugs, committed);
      const source: Counted["source"] = recorded ? "attempt_ranges" : "trailers";
      return base ? { pair: [top.sha, base] as [head: string, base: string], source } : null;
    } catch {
      // The repository or the commit is gone.
      return null;
    }
  };
  const one =([head, base]: [string, string]) => {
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

  const ranges = landings.map(rangeOf);
  const found = ranges.flatMap((range) => (range ? [range.pair] : []));
  const counted = found.length > 1 ? together(found) : null;
  let next = 0;
  return ranges.map((range) => {
    if (!range) return null;
    const lines = counted ? counted[next++]! : one(range.pair);
    return lines === null ? null : { lines, base: range.pair[1], source: range.source };
  });
}
