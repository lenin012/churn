// `sf merge`: lands a work order whose tasks have all passed, as the very commit that its checks passed on.
import { join } from "node:path";
import { type StatePaths, statePaths } from "@sf/journal";
import { wtDriver } from "@sf/wt";
import { runCheck } from "./checks.ts";
import {
  blockOrder, type Db, hasPassingProof, lockOrder, mergeRefusal, newestAttempt, openDb, type Order, orderById, recordProof,
  requiredChecks, setMerged,
} from "./db.ts";
import { mergeDetached } from "./detach.ts";
import { loadFactory } from "./start.ts";

/** How often a target that moved under us is rebased onto again. */
const RETRIES = 3;

function log(text: string) {
  console.log(`${new Date().toISOString()} ${text}`);
}

export async function merge(orderId: string): Promise<void> {
  const paths = statePaths(process.env);
  const db = openDb(paths.db);
  try {
    const order = orderById(db, orderId);
    const refusal = mergeRefusal(db, orderId);
    // A merge killed before it removed the branch is finished by running it again.
    const leftover = order.state === "merged" && (await wtDriver.resolve(order.repo, `refs/heads/${order.branch}`));
    if (refusal && !leftover) throw new Error(refusal);
    console.log(JSON.stringify({ order: orderId, slug: order.slug }));
    mergeDetached(paths, order);
  } finally {
    db.close();
  }
}

/** Runs each required check that has no passing proof for `head`. Returns the names still without one. */
async function prove(db: Db, paths: StatePaths, order: Order, worktree: string, head: string): Promise<string[]> {
  const { definition, assertAccount } = await loadFactory(order.repo);
  assertAccount(worktree);
  const required = requiredChecks(db, order.orderId);
  for (const name of required) {
    if (hasPassingProof(db, order.orderId, name, head)) continue;
    if (!Object.hasOwn(definition.checks, name)) throw new Error(`check "${name}" is no longer declared`);
    log(`running ${name} on ${head.slice(0, 7)}`);
    const logPath = join(paths.order(order.slug), "merge", head.slice(0, 7), `${name}.log`);
    const proof = await runCheck({ name, ...definition.checks[name]! }, worktree, logPath);
    recordProof(db, newestAttempt(db, order.orderId), { name, commit: head, logPath, ...proof });
  }
  return required.filter((name) => !hasPassingProof(db, order.orderId, name, head));
}

/** Rebases, proves, and fast-forwards. Returns the commit that landed. */
async function land(db: Db, paths: StatePaths, order: Order): Promise<string> {
  const { definition } = await loadFactory(order.repo);
  const { target } = definition.merge;
  const worktree = await wtDriver.find(order.repo, order.branch);
  if (!worktree) throw new Error(`no worktree for ${order.branch}`);
  if (worktree.dirty) throw new Error(`uncommitted changes in ${worktree.path}`);

  for (let tries = 0; tries <= RETRIES; tries++) {
    const rebased = await wtDriver.rebase(worktree.path, target);
    if (rebased.status === "conflict") throw new Error(`conflict with ${target} in ${rebased.files.join(", ")}`);
    const { head } = rebased;
    const failed = await prove(db, paths, order, worktree.path, head);
    if (failed.length) throw new Error(`${failed.join(", ")} failed on ${head.slice(0, 7)}`);
    // Otherwise the checks may have run on something other than the commit.
    const after = await wtDriver.find(order.repo, order.branch);
    if (after?.head !== head || after.dirty) throw new Error(`the worktree changed while the checks ran: ${worktree.path}`);

    const result = await wtDriver.fastForward(worktree.path, target);
    if (result.status === "failed") throw new Error(result.message);
    if (result.status === "target_moved") continue;
    if (result.targetHead !== head) {
      throw new Error(`${target} is at ${result.targetHead.slice(0, 7)}, not at the proved commit ${head.slice(0, 7)}`);
    }
    return head;
  }
  throw new Error(`${target} moved during each of ${RETRIES + 1} tries`);
}

export async function mergeRun(orderId: string): Promise<void> {
  const paths = statePaths(process.env);
  const db = openDb(paths.db);
  let unlock: (() => void) | undefined;
  try {
    unlock = lockOrder(join(paths.order(orderById(db, orderId).slug), "wake.lock"));
    const order = orderById(db, orderId);
    log(`merge ${orderId}`);
    if (order.state !== "merged") {
      // The order may have changed since `sf merge` or the foreman asked. That is no failure of the merge.
      const refusal = mergeRefusal(db, orderId);
      if (refusal) return log(`not merged: ${refusal}`);
      const commit = await land(db, paths, order);
      setMerged(db, orderId, commit);
      log(`merged ${commit}`);
    }
    const { branchKept } = await wtDriver.remove(order.repo, order.branch);
    if (branchKept) log(`kept the branch ${order.branch}: it has commits that did not land`);
  } catch (error) {
    const reason = `merge: ${(error as Error).message.trim().replace(/\s*\n\s*/g, " ")}`;
    // This leaves a merged order alone, so a failed removal is only logged.
    blockOrder(db, orderId, reason);
    log(reason);
    process.exitCode = 1;
  } finally {
    db.close();
    unlock?.();
  }
}
