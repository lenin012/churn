// `churn restore-landings`: fills what earlier default-branch landings of one project did not observe: when they were
// committed (ADR 0110), and their changed lines and first pass (ADR 0112).
import { execFileSync } from "node:child_process";
import { assertAdmitted } from "./admission.ts";
import {
  type Db, firstPassEvidence, hasRecords, openAsIs, openDb, setRestoredLanding, setRestoredMetric, timingRecords,
} from "./db.ts";
import { firstPassOf } from "./landing-first-pass.ts";
import { countLandings } from "./landing-history.ts";
import { knownDefaultBranch } from "./onboard-preflight.ts";
import { mainCheckout } from "./start.ts";
import { dbDirs, firstOfEach } from "./state.ts";
import { defaultLandingOf, timingGroups } from "./timing.ts";

/** The committer time of a commit that is on the branch; null where Git shows none, nothing if it is not on it. */
function committedAt(repo: string, branch: string, commit: string): string | null | undefined {
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  try {
    // Fails too for a commit that is gone.
    git("merge-base", "--is-ancestor", commit, `refs/heads/${branch}`);
    const seconds = git("log", "-1", "--no-show-signature", "--format=%ct", commit).trim();
    return /^\d+$/.test(seconds) ? new Date(Number(seconds) * 1000).toISOString() : null;
  } catch {
    return undefined;
  }
}

/** Restores what it can in one database, and gives its groups as they are afterwards. */
function restoreIn(db: Db, repo: string, branch: string, restored: Record<"time" | "lines" | "firstPass", Set<string>>) {
  const read = () => {
    const records = timingRecords(db);
    const orders = records.orders.filter((order) => order.repo === repo);
    return { records, groups: [...timingGroups(orders)] };
  };
  const { records, groups } = read();
  // Git is asked about every commit before the first write, so that no write lock is held meanwhile.
  const found = groups.flatMap(([, group]) => {
    const landing = defaultLandingOf(group);
    if (!landing?.mergedCommit) return [];
    const { orderId, mergedCommit: commit } = landing;
    const needsTime = !landing.mergedAt && !landing.restoredLandedAt;
    const needsLines = landing.landedLines === null && landing.restoredLines === null;
    const at = needsTime || needsLines ? committedAt(repo, branch, commit) : undefined;
    const ids = new Set(group.map((order) => order.orderId));
    return [{
      orderId,
      commit,
      at: needsTime ? at : undefined,
      count: needsLines && at !== undefined
        ? {
          commit,
          slugs: new Set(group.map((order) => order.slug)),
          attempts: records.attempts.filter((a) => ids.has(a.orderId) && a.result !== "not_started"),
        }
        : undefined,
      firstPass: landing.firstPass === null && landing.restoredFirstPass === null
        ? firstPassOf(firstPassEvidence(db, orderId))
        : null,
    }];
  });
  const toCount = found.flatMap(({ orderId, count }) => (count ? [{ orderId, ...count }] : []));
  const lines = countLandings(repo, toCount);

  for (const { orderId, commit, at, firstPass } of found) {
    if (at && setRestoredLanding(db, orderId, { commit, target: branch, committedAt: at })) restored.time.add(orderId);
    if (firstPass === null) continue;
    const metric = { commit, metric: "first_pass", value: Number(firstPass), source: "group_records" } as const;
    if (setRestoredMetric(db, orderId, { ...metric, base: null, target: null })) restored.firstPass.add(orderId);
  }
  toCount.forEach(({ orderId, commit }, i) => {
    const counted = lines[i];
    if (!counted) return;
    const { lines: value, base, source } = counted;
    const metric = { commit, metric: "changed_lines", value, source, base, target: branch } as const;
    if (setRestoredMetric(db, orderId, metric)) restored.lines.add(orderId);
  });
  return read().groups;
}

export async function restoreLandings(): Promise<void> {
  const repo = mainCheckout(process.cwd());
  await assertAdmitted(repo);
  const branch = await knownDefaultBranch(repo);
  if (!branch) throw new Error(`the default branch of ${repo} is not known, so no landing was restored`);
  // By order id: a killed move leaves an order in two databases.
  const restored = { time: new Set<string>(), lines: new Set<string>(), firstPass: new Set<string>() };
  const groups: ReturnType<typeof restoreIn> = [];
  for (const { db: path } of dbDirs()) {
    try {
      // A database of other projects only is neither upgraded nor created.
      const asIs = openAsIs(path);
      try {
        if (!hasRecords(asIs, repo)) continue;
      } finally {
        asIs.close();
      }
      const db = openDb(path);
      try {
        groups.push(...restoreIn(db, repo, branch, restored));
      } finally {
        db.close();
      }
    } catch (error) {
      const { message } = error as Error;
      throw new Error(message.includes(path) ? message : `cannot restore landings in ${path}: ${message}`);
    }
  }
  // As the report counts: each group once, from the first database that has it.
  const landings = firstOfEach(groups, ([key]) => key).flatMap(([, group]) => defaultLandingOf(group) ?? []);
  console.log(JSON.stringify({
    repo,
    restoredLandingTimes: restored.time.size,
    restoredChangedLines: restored.lines.size,
    unknownChangedLines: landings.filter((order) => order.landedLines === null && order.restoredLines === null).length,
    restoredFirstPass: restored.firstPass.size,
    unknownFirstPass: landings.filter((order) => order.firstPass === null && order.restoredFirstPass === null).length,
  }));
}
