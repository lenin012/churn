// `sf merge`: lands a work order whose tasks have all passed, as the very commit that its checks passed on.
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import type { StatePaths } from "@sf/journal";
import { wtDriver } from "@sf/wt";
import { runCheck } from "./checks.ts";
import {
  addMerge, blockOrder, type Db, failedChecks, featureOf, fixStep, foremanOrder, hasMerge, hasPassingProof, isLanding,
  latestReview, lock, type Merger, type MergeFailure, mergeRefusal, newestAttempt, openDb, type Order, orderById,
  type OwnerStep, recordMergeFailure, recordProof, removeMerge, requiredChecks, setLanding, setMerged, setMergeChecking,
} from "./db.ts";
import { mergeDetached, wakeDetached, wakeReleased } from "./detach.ts";
import { askLeadAgain } from "./lead-run.ts";
import { writeMemory } from "./memory.ts";
import { changeId, reviewRole } from "./review.ts";
import { loadFactory } from "./start.ts";
import { pathsOfOrder } from "./state.ts";
import { repoLockPath, takeTurn } from "./test-line.ts";

type OnStart = (group: number) => Promise<void>;

/** How often a target that moved under us is rebased onto again. */
const RETRIES = 3;

function log(text: string) {
  console.log(`${new Date().toISOString()} ${text}`);
}

/** One word for the shell, whatever it holds: the owner pastes the command. */
const quoted = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;

/** A stop that leaves the owner a step of its own. */
class OwnerStepError extends Error {
  step: OwnerStep;
  constructor(message: string, step: OwnerStep) {
    super(message);
    this.step = step;
  }
}

/** A handoff to the owner's merge, after they have read what it would land on `target`. */
function ownerMerge(message: string, { orderId, repo, branch }: Order, target: string, protectedPaths: string[]) {
  const diff = `git -C ${quoted(repo)} diff ${quoted(`${target}...${branch}`)}`;
  return new OwnerStepError(message, {
    action: { kind: "merge", protectedPaths },
    next: `Read the change with \`${diff}\`, then run \`sf merge ${orderId}\``,
  });
}

export async function merge(orderId: string): Promise<void> {
  const paths = pathsOfOrder(orderId);
  const db = openDb(paths.db);
  try {
    const order = orderById(db, orderId);
    // A merge killed before it removed the branch is finished by running it again.
    const leftover = order.state === "merged" && Boolean(await wtDriver.resolve(order.repo, `refs/heads/${order.branch}`));
    const review = Boolean(reviewRole((await loadFactory(order.repo)).definition));
    const refusal = addMerge(db, orderId, "owner", () => mergeDetached(paths, order, "owner"), { leftover, review });
    if (refusal) throw new Error(refusal);
    console.log(JSON.stringify({ order: orderId, slug: order.slug }));
  } finally {
    db.close();
  }
}

/**
 * Runs each required check that has no passing proof for `head`. Returns those still without one. A factory opts into
 * the full gate by giving any check `workerDefault: false` or `runFiles`: what lands then needs a merge's own proof of
 * every declared check, and a merge that lands nothing needs none. A landing order's merge is always such a gate.
 * Otherwise the owner's merge, and one that lands nothing, require the checks that the tasks name. The foreman's also requires those that failed before, and every
 * declared check when the tasks name none.
 */
async function prove(
  db: Db,
  paths: StatePaths,
  order: Order,
  by: Merger,
  { worktree, head, targetName, onStart }: { worktree: string; head: string; targetName: string; onStart: OnStart },
) {
  const { definition, assertAccount } = await loadFactory(order.repo);
  assertAccount(worktree);
  let required = requiredChecks(db, order.orderId);
  const target = await wtDriver.resolve(order.repo, `refs/heads/${targetName}`);
  const full =
    isLanding(db, order.orderId) ||
    Object.values(definition.checks).some((check) => check.workerDefault === false || check.runFiles);
  if (full && head === target) return [];
  if (head !== target && (full || by === "foreman")) {
    const declared = Object.keys(definition.checks);
    if (!required.length && !declared.length && by === "foreman") {
      const why = "no check proved it: its tasks name none and the factory declares none; only the owner merges it";
      throw ownerMerge(why, order, targetName, []);
    }
    const wanted = [
      ...(full || !required.length ? declared : []),
      ...required,
      ...(by === "foreman" ? failedChecks(db, order.orderId) : []),
    ];
    // In the declared order, because an install check must run first. One no longer declared stays, to be refused.
    required = [...new Set([...declared.filter((name) => wanted.includes(name)), ...wanted])];
  }
  // A worker runs only a part of such a factory's checks, so its proofs do not count.
  const proved = (name: string) => hasPassingProof(db, order.orderId, name, head, full ? "merge" : undefined);
  const logOf = (name: string) => join(paths.order(order.slug), "merge", head.slice(0, 7), `${name}.log`);
  for (const name of required) {
    if (proved(name)) continue;
    if (!Object.hasOwn(definition.checks, name)) throw new Error(`check "${name}" is no longer declared`);
    log(`running ${name} on ${head.slice(0, 7)}`);
    const logPath = logOf(name);
    const proof = await runCheck({ name, ...definition.checks[name]! }, worktree, logPath, process.env, { onStart });
    recordProof(db, newestAttempt(db, order.orderId), { name, commit: head, logPath, ...proof });
  }
  return required
    .filter((name) => !proved(name))
    .map((name) => ({ name, logPath: logOf(name) }));
}

/** The paths that the branch changes and that match a gitignore-style pattern. Git's own matcher decides. */
export async function protectedChanges(worktree: string, target: string, patterns: string[]): Promise<string[]> {
  // Without a pattern, `ls-files -i` fails.
  if (!patterns.length) return [];
  // `--with-tree` adds the files that the branch deletes, which its index no longer lists.
  const args = ["ls-files", "-c", "-i", "-z", `--with-tree=${target}`, ...patterns.flatMap((pattern) => ["-x", pattern])];
  const matched = new Set(execFileSync("git", ["-C", worktree, ...args], { encoding: "utf8", maxBuffer: Infinity }).split("\0"));
  return (await wtDriver.changedPaths(worktree, target)).filter((path) => matched.has(path));
}

/**
 * Rebases, proves, and fast-forwards. Returns the commit that landed, or the failure that a worker can fix. A slice,
 * which has no `onStart`, lands on its feature branch with a review and no check.
 */
async function land(
  db: Db,
  paths: StatePaths,
  order: Order,
  by: Merger,
  onStart: OnStart | undefined,
): Promise<{ commit: string } | { failure: MergeFailure }> {
  const { definition } = await loadFactory(order.repo);
  const feature = featureOf(db, order.orderId);
  const target = feature?.target ?? definition.merge.target;
  if (feature && !reviewRole(definition)) throw new Error("a slice lands only in a factory with a review stage");
  const worktree = await wtDriver.find(order.repo, order.branch);
  if (!worktree) throw new Error(`no worktree for ${order.branch}`);
  if (worktree.dirty) throw new Error(`uncommitted changes in ${worktree.path}`);
  if (await wtDriver.unresolved(worktree.path)) throw new Error("the branch holds an unresolved conflict");
  // A merge killed after its fast-forward. A rebase would move the branch past the commit that landed.
  if (
    feature?.landingCommit === worktree.head &&
    (await wtDriver.isAncestor(order.repo, worktree.head, `refs/heads/${target}`))
  ) {
    return { commit: worktree.head };
  }

  for (let tries = 0; tries <= RETRIES; tries++) {
    const rebased = await wtDriver.rebase(worktree.path, target);
    if (rebased.status === "conflict") return { failure: { cause: "conflict", files: rebased.files } };
    const { head } = rebased;
    if (by === "foreman") {
      // The patterns are the main checkout's, so a branch cannot loosen them.
      const changed = await protectedChanges(worktree.path, target, definition.protectedPaths);
      if (changed.length) {
        const why = `changes protected paths ${changed.join(", ")}; only the owner merges it`;
        throw ownerMerge(why, order, target, [...new Set(changed)]);
      }
    }
    // On every try, and before the checks: what lands is what was approved.
    if (reviewRole(definition) && !isLanding(db, order.orderId)) {
      const review = latestReview(db, order.orderId);
      if (review?.outcome !== "approve" || review.change !== changeId(worktree.path, target)) {
        return { failure: { cause: "review" } };
      }
    }
    if (onStart) {
      const checks = await prove(db, paths, order, by, { worktree: worktree.path, head, targetName: target, onStart });
      if (checks.length) return { failure: { cause: "check", commit: head, checks } };
      // Otherwise the checks may have run on something other than the commit.
      const after = await wtDriver.find(order.repo, order.branch);
      if (after?.head !== head || after.dirty) throw new Error(`the worktree changed while the checks ran: ${worktree.path}`);
    }
    // Recorded first, so that a merge killed after the fast-forward knows that the commit landed.
    if (feature) setLanding(db, order.orderId, head);

    const result = await wtDriver.fastForward(worktree.path, target);
    if (result.status === "failed") throw new Error(result.message);
    if (result.status === "target_moved") continue;
    if (result.targetHead !== head) {
      throw new Error(`${target} is at ${result.targetHead.slice(0, 7)}, not at the proved commit ${head.slice(0, 7)}`);
    }
    return { commit: head };
  }
  throw new Error(`${target} moved during each of ${RETRIES + 1} tries`);
}

/** Deletes the order's branch if it is still at the commit that landed. */
function deleteLanded({ repo, branch }: Order, commit: string): boolean {
  try {
    execFileSync("git", ["-C", repo, "update-ref", "-d", `refs/heads/${branch}`, commit], { stdio: "pipe" });
    return true;
  } catch {
    return false;
  }
}

export async function mergeRun(orderId: string, by: Merger): Promise<void> {
  const paths = pathsOfOrder(orderId);
  const db = openDb(paths.db);
  const unlocks: (() => void)[] = [];
  let turn: Awaited<ReturnType<typeof takeTurn>> | undefined;
  try {
    const { repo, slug } = orderById(db, orderId);
    // openDb waited for the asker's transaction, so a missing row means that the asker was killed before it committed.
    if (!hasMerge(db, orderId, process.pid)) return log(`not merged: the merge of ${orderId} was never recorded`);
    const feature = featureOf(db, orderId);
    // One merge at a time for a repository, in the order they asked. Always this turn before the order's locks.
    // A slice runs no check, so it takes no turn: only the landings on its feature branch wait for each other.
    log(`waiting for the merges of ${feature ? feature.target : repo}`);
    const asked = Date.now();
    if (!feature) turn = await takeTurn(db, paths, { orderId, repo, log });
    unlocks.push(lock(join(paths.order(slug), "wake.lock")));
    // A wake holds wake.lock too, so `sf say` needs this one to tell that a merge is running.
    unlocks.push(lock(join(paths.order(slug), "merge.lock")));
    // After the order's locks, which a wake of another order never holds together with this one.
    if (feature) unlocks.push(lock(repoLockPath(paths, `${repo}\0${feature.target}`)));
    setMergeChecking(db, orderId, process.pid);
    const waited = Math.floor((Date.now() - asked) / 1000);
    const order = orderById(db, orderId);
    log(`merge ${orderId} after waiting ${waited} s, asked by the ${by}`);
    if (order.state !== "merged") {
      // The order may have changed since `sf merge` or the foreman asked. That is no failure of the merge.
      const { definition } = await loadFactory(order.repo);
      const refusal = mergeRefusal(db, orderId, by, Boolean(reviewRole(definition)));
      if (refusal) return log(`not merged: ${refusal}`);
      const landed = await land(db, paths, order, by, turn?.onStart);
      if ("failure" in landed) {
        const { failure } = landed;
        const what =
          failure.cause === "conflict"
            ? `conflict with ${feature?.target ?? definition.merge.target} in ${failure.files.join(", ")}`
            : failure.cause === "review"
              ? "the change needs a new review"
              : `${failure.checks.map((check) => check.name).join(", ")} failed on ${failure.commit.slice(0, 7)}`;
        const foreman = foremanOrder(db, newestAttempt(db, orderId));
        if (!foreman) throw new Error(what);
        if (!recordMergeFailure(db, orderId, failure, definition.limits.attempts)) {
          // The owner's reply starts the count again, so it is the step even after the owner's own merge.
          throw new OwnerStepError(what, {
            action: { kind: "fix" },
            next: `The repairs are used up: a reply allows more. Run \`sf say ${orderId} --text-file <file>\``,
          });
        }
        wakeDetached(paths, foreman);
        return log(`not merged, and the foreman is told: ${what}`);
      }
      setMerged(db, orderId, landed.commit);
      log(`merged ${landed.commit}`);
      // A locked order is woken too: its wake may have read "still waiting" just before the merge.
      await wakeReleased(db, paths);
      await askLeadAgain(db, paths, repo);
    }
    const { branchKept } = await wtDriver.remove(order.repo, order.branch);
    // wt deletes only what is in main, and a slice landed on its feature branch.
    if (branchKept && !(feature && deleteLanded(order, featureOf(db, orderId)!.landingCommit!))) {
      log(`kept the branch ${order.branch}: it has commits that did not land`);
    }
    // Last, so that a slow memory server delays no clean-up, and a merge that is run again still writes the page.
    if (!feature) writeMemory(db, paths, order, log);
  } catch (error) {
    const reason = `merge: ${(error as Error).message.trim().replace(/\s*\n\s*/g, " ")}`;
    // This leaves a merged order alone, so a failed removal is only logged.
    const step = error instanceof OwnerStepError ? error.step : fixStep(orderId, by);
    const blocked = blockOrder(db, orderId, reason, step);
    log(reason);
    process.exitCode = 1;
    if (blocked) await askLeadAgain(db, paths, orderById(db, orderId).repo);
  } finally {
    try {
      // Waits until nothing of the last check runs.
      await turn?.release();
    } finally {
      removeMerge(db, orderId, process.pid);
      db.close();
      for (const unlock of unlocks.reverse()) unlock();
    }
  }
}
