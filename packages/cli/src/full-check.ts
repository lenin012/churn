// `churn full-check`: every check of one commit, in a copy of its own. It is a diagnostic: it takes no turn, and no
// record, proof or selection comes of it.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  checkAccount, commitSource, declaredChecks, laneDefinition, loadDefinition, loadUserConfig,
} from "@churn/definition";
import type { StatePaths } from "@churn/journal";
import { assertAdmitted } from "./admission.ts";
import { excerpt } from "./check-log.ts";
import { type Check, logName, ownChecks, runCheck, withEvidence } from "./checks.ts";
import { type Order, openDbForReading, orderById, readSnapshot, recordsOf } from "./db.ts";
import { knownDefaultBranch } from "./onboard-preflight.ts";
import { sourceFor } from "./project-home.ts";
import { candidateEnvironment, copyAt, resolveCommit } from "./release-prepare.ts";
import { mainCheckout } from "./start.ts";
import { dbDirs, firstOfEach } from "./state.ts";

const TAIL_LINES = 40;

interface Recorded {
  order: Order;
  paths: StatePaths;
}

const hasRef = (repo: string, ...args: string[]) => {
  try {
    execFileSync("git", ["-C", repo, ...args], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};

/** The repository's work orders whose branch is there. */
function branchedOrders(repo: string): Recorded[] {
  const found = dbDirs().flatMap((paths) => {
    try {
      const db = openDbForReading(paths.db);
      try {
        return readSnapshot(db, () =>
          recordsOf(db, repo).orders.map(({ orderId }) => ({ order: orderById(db, orderId), paths })));
      } finally {
        db.close();
      }
    } catch (error) {
      console.error(`not read: ${paths.db}: ${(error as Error).message}`);
      return [];
    }
  });
  return firstOfEach(found, ({ order }) => order.orderId)
    .filter(({ order }) => hasRef(repo, "rev-parse", "--verify", "--quiet", `refs/heads/${order.branch}`));
}

/** The commit that `rev` names, and the work order that it is of; without one it is of the default branch. */
async function resolve(repo: string, rev: string): Promise<{ commit: string; recorded?: Recorded; branch?: string }> {
  const orders = branchedOrders(repo);
  const named = orders.find(({ order }) => rev === order.branch || rev === `refs/heads/${order.branch}`);
  if (named) return { commit: await resolveCommit(repo, `refs/heads/${named.order.branch}`), recorded: named };
  const commit = await resolveCommit(repo, rev);
  const contains = (branch: string) => hasRef(repo, "merge-base", "--is-ancestor", commit, `refs/heads/${branch}`);
  const branch = await knownDefaultBranch(repo);
  if (branch !== undefined && contains(branch)) return { commit, branch };
  const holding = orders.filter(({ order }) => contains(order.branch));
  if (holding.length === 1) return { commit, recorded: holding[0]! };
  const why = holding.length
    ? `the branches ${holding.map(({ order }) => order.branch).join(", ")} all hold ${commit}`
    : `neither the default branch nor the branch of a work order holds ${commit}`;
  throw new Error(`${why}: give a branch name instead`);
}

/** The checks of the commit, as the default branch or the order's lane declares them. */
async function checksOf(repo: string, commit: string, recorded?: Recorded): Promise<Check[]> {
  const config = await loadUserConfig(process.env.CHURN_CONFIG_DIR!);
  const pin = recorded?.order.homeCommit;
  await assertAdmitted(repo, config, pin);
  const home = sourceFor(config, repo, pin);
  const source = home.homeCommit === null ? commitSource(repo, commit) : home.source;
  console.log(home.homeCommit === null
    ? "the factory is the one at that commit"
    : `the factory is that of the project home at ${home.homeCommit}, ${recorded ? "the order's pin" : "the approved one"}`);
  // Without a default branch, because reading it runs `wt`.
  const loaded = await loadDefinition({ ...source, defaultBranch: undefined });
  if (!loaded.ok) {
    const errors = loaded.problems.map((p) => `.factory/${p.file}${p.path}: ${p.message}`).join("\n");
    throw new Error(`invalid factory definition: ${errors}`);
  }
  const view = recorded ? laneDefinition(loaded.definition, recorded.order.lane) : loaded.definition;
  const problem = checkAccount(config, view.account, repo);
  if (problem) throw new Error(problem.message);
  const declared = recorded ? view.checks : declaredChecks(view);
  const checks: Check[] = Object.entries(declared).map(([name, spec]) => ({ name, ...spec }));
  if (!recorded) return checks;
  const db = openDbForReading(recorded.paths.db);
  try {
    const own = ownChecks(Object.keys(loaded.definition.checks), view);
    return readSnapshot(db, () => withEvidence(checks, own, { db, ...recorded, definition: view }));
  } finally {
    db.close();
  }
}

export async function fullCheck(rev: string): Promise<void> {
  const repo = mainCheckout(process.cwd());
  const { commit, recorded, branch } = await resolve(repo, rev);
  console.log(`full check of ${commit}, of ${recorded ? `work order ${recorded.order.orderId}` : `the branch ${branch}`}`);
  const checks = await checksOf(repo, commit, recorded);
  if (!checks.length) throw new Error(`no check is declared, so nothing would check ${commit}`);

  const folder = mkdtempSync(join(tmpdir(), "churn-full-check-"));
  const copy = join(folder, "copy");
  const scratch = join(folder, "scratch");
  const logs = join(folder, "logs");
  const clean = () => {
    rmSync(copy, { recursive: true, force: true });
    rmSync(scratch, { recursive: true, force: true });
  };
  // A signal during a check ends the process without the `finally` below.
  process.on("exit", clean);
  const failed: string[] = [];
  try {
    console.log(`logs in ${logs}`);
    copyAt(repo, commit, copy);
    const env = candidateEnvironment(scratch);
    for (const check of checks) {
      console.log(`running ${check.name}`);
      const logPath = join(logs, logName(check.name));
      const { passed, timedOut } = await runCheck(check, copy, logPath, env, { quiet: true });
      console.log(`${check.name} ${passed ? "passed" : timedOut ? "timed out" : "failed"}, log ${logPath}`);
      if (passed) continue;
      failed.push(check.name);
      console.log(excerpt(logPath, TAIL_LINES));
    }
  } finally {
    process.off("exit", clean);
    clean();
  }
  console.log(failed.length ? `failed on ${commit}: ${failed.join(", ")}` : `every check passed on ${commit}`);
  if (failed.length) process.exitCode = 1;
}
