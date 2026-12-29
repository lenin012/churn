// The definition that an earlier attempt was launched with, found again by the hash in its launch record (ADR 0104).
import { execFileSync } from "node:child_process";
import type { FactoryDefinition, UserConfig } from "@churn/contracts";
import { commitSource, loadDefinition, type Source } from "@churn/definition";
import { hasCommit, sourceFor } from "./project-home.ts";
import type { AttemptRecord } from "./start.ts";

/** A commit that cannot be read or does not load is no match. */
async function read(source: () => Source) {
  try {
    // The default branch only validates, so `wt` need not run.
    const loaded = await loadDefinition({ ...source(), defaultBranch: undefined });
    return loaded.ok ? loaded : undefined;
  } catch {
    return undefined;
  }
}

/** A finder for one repository. It loads each commit once. */
export function definitionFinder(config: UserConfig, repo: string) {
  const loads = new Map<string, ReturnType<typeof read>>();
  const load = (key: string, source: () => Source) => {
    let loaded = loads.get(key);
    if (!loaded) loads.set(key, (loaded = read(source)));
    return loaded;
  };
  const at = (commit: string) => load(`code ${commit}`, () => commitSource(repo, commit));

  /** `homeCommit` is that of the attempt's row, for a record that names none. Never reads a checkout's files. */
  return async (record: Partial<AttemptRecord>, homeCommit: string | null): Promise<FactoryDefinition | undefined> => {
    const hash = record.definition;
    if (typeof hash !== "string") return undefined;
    const pin = record.homeCommit ?? homeCommit;
    if (pin) {
      const pinned = await load(`home ${pin}`, () => sourceFor(config, repo, pin).source);
      return pinned?.hash === hash ? pinned.definition : undefined;
    }

    const base = typeof record.base === "string" && hasCommit(repo, record.base) ? record.base : undefined;
    const first = base ? await at(base) : undefined;
    if (first?.hash === hash) return first.definition;
    const target = record.target ?? "main";
    const tips = [...(base ? [base] : []), ...(hasCommit(repo, target) ? [target] : [])];
    if (!tips.length) return undefined;
    const guidance = Object.values(first?.definition.roles ?? {}).flatMap((role) => role.guidance.map((g) => g.path));
    // Newest first. The full history, so that a definition that only a merged branch had is not passed over.
    let commits;
    try {
      commits = execFileSync(
        "git",
        ["--literal-pathspecs", "-C", repo, "rev-list", "--full-history", ...tips, "--", ".factory", ...new Set(guidance)],
        { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] },
      ).split("\n").filter(Boolean);
    } catch {
      // A history with missing objects leaves only this attempt unresolved.
      return undefined;
    }
    for (const commit of commits) {
      const loaded = await at(commit);
      if (loaded?.hash === hash) return loaded.definition;
    }
    return undefined;
  };
}
