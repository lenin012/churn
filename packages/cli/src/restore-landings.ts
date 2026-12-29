// `churn restore-landings`: records when earlier landings of one project on its default branch were committed (ADR 0110).
import { execFileSync } from "node:child_process";
import { assertAdmitted } from "./admission.ts";
import { hasRecords, openAsIs, openDb, setRestoredLanding, timingRecords } from "./db.ts";
import { knownDefaultBranch } from "./onboard-preflight.ts";
import { mainCheckout } from "./start.ts";
import { dbDirs } from "./state.ts";
import { defaultLandingOf, timingGroups } from "./timing.ts";

/** The committer time of a commit that is on the branch; nothing where Git does not show one. */
function committedAt(repo: string, branch: string, commit: string): string | undefined {
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  try {
    // Fails too for a commit that is gone.
    git("merge-base", "--is-ancestor", commit, `refs/heads/${branch}`);
    const seconds = git("log", "-1", "--no-show-signature", "--format=%ct", commit).trim();
    return /^\d+$/.test(seconds) ? new Date(Number(seconds) * 1000).toISOString() : undefined;
  } catch {
    return undefined;
  }
}

export async function restoreLandings(): Promise<void> {
  const repo = mainCheckout(process.cwd());
  await assertAdmitted(repo);
  const branch = await knownDefaultBranch(repo);
  if (!branch) throw new Error(`the default branch of ${repo} is not known, so no landing time was restored`);
  // By order id: a killed move leaves an order in two databases.
  const restored = new Set<string>();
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
        const orders = timingRecords(db).orders.filter((order) => order.repo === repo);
        // Git is asked about every commit before the first write, so that no write lock is held meanwhile.
        const found = [...timingGroups(orders).values()].flatMap((group) => {
          const landing = defaultLandingOf(group);
          if (!landing?.mergedCommit || landing.mergedAt || landing.restoredLandedAt) return [];
          const { orderId, mergedCommit: commit } = landing;
          const at = committedAt(repo, branch, commit);
          return at ? [{ orderId, commit, target: branch, committedAt: at }] : [];
        });
        for (const { orderId, ...landing } of found) {
          if (setRestoredLanding(db, orderId, landing)) restored.add(orderId);
        }
      } finally {
        db.close();
      }
    } catch (error) {
      const { message } = error as Error;
      throw new Error(message.includes(path) ? message : `cannot restore landing times in ${path}: ${message}`);
    }
  }
  console.log(JSON.stringify({ repo, restoredLandingTimes: restored.size }));
}
