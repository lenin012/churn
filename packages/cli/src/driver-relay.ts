import { type Authority, digest } from "./admission.ts";
import type { StatePaths } from "@churn/journal";
import { join } from "node:path";
import { assertGuard, handInDraft, type HandedIn } from "./curate.ts";
import { assertGrantHandIn } from "./delegated-hand-in.ts";
import {
  addAnswer, addInput, alive, clearRunner, type Db, type DelegatedAnswer, type FollowUp, heldForLead, holdOrder,
  insertOperation, isUnsettled, leadRuns, nextEvent, operationById, orderById, orderRevision, ownerHold, passLeadRun,
  pendingFollowUp, pendingStops, queuedStart, releaseOrder, requestRows, retireTask, settleFollowUp, transaction,
  tryLock, waitsFor,
} from "./db.ts";
import { authorizeDriverGrant, type DriverAction, driverGrant } from "./driver-grant.ts";
import { leadDetached, wakeDetached } from "./detach.ts";
import { type Grant, releaseEnded, replyAuthority } from "./delegation.ts";
import { canonical } from "./project-home.ts";

type OrderInput = { id: string; key: string; revision: string; grantId?: string };
type Answer = OrderInput & { text: string };

function guardedDriverEffect(
  db: Db, authority: Authority, input: OrderInput, action: DriverAction, hash: string,
  effect: (grant: Grant) => { result: unknown; followUp?: FollowUp }, target: "request" | "order" = "request",
): { result: unknown; repeated: boolean } {
  const grant = input.grantId ? { grantId: input.grantId, state: "active" } : driverGrant(db, authority.repo);
  if (!grant || grant.state !== "active") throw new Error("No live driver grant; run the action yourself");
  return transaction(db, () => {
    const live = authorizeDriverGrant(db, grant.grantId, authority, action);
    if (target === "request") assertGuard(db, input.id, { repo: authority.repo });
    else if (canonical(orderById(db, input.id).repo) !== canonical(authority.repo)) {
      throw new Error(`work order ${input.id} is not of ${authority.repo}`);
    }
    const prior = operationById(db, authority.repo, input.key);
    if (prior) {
      if (prior.grantId !== grant.grantId || prior.action !== action || prior.target !== input.id ||
        prior.revision !== input.revision || prior.inputHash !== hash) throw new Error("operation key already used");
      return { repeated: true, result: prior.result };
    }
    if (target === "request") assertGuard(db, input.id, { ifCurrent: input.revision });
    else if (orderRevision(db, input.id) !== input.revision) throw new Error(`work order ${input.id} has changed since it was read`);
    const { result, followUp } = effect(live);
    insertOperation(db, { id: input.key, repo: authority.repo, grantId: grant.grantId, confirmationId: null,
      actor: "driver", model: null, action, target: input.id, revision: input.revision,
      inputHash: hash, outcome: "committed", result }, followUp);
    return { repeated: false, result };
  });
}

/** What of a stored follow-up a replay still starts: the records may have moved on since the action. */
function remaining(db: Db, input: OrderInput, followUp: FollowUp): FollowUp | undefined {
  if (followUp.kind === "curate") {
    const row = requestRows(db).find((request) => request.requestId === input.id);
    const answer = row?.entries.at(-1)?.delegated as DelegatedAnswer | undefined;
    return row?.state === "running" && answer?.operationId === input.key ? followUp : undefined;
  }
  const free = (orderId: string) => orderById(db, orderId).state === "open" && !ownerHold(db, orderId) &&
    !waitsFor(db, orderId).length && !heldForLead(db, orderId);
  if (followUp.kind === "wake") {
    const orders = followUp.orders.filter(({ orderId, event }) => free(orderId) && isUnsettled(db, event));
    return orders.length ? { kind: "wake", orders } : undefined;
  }
  if (followUp.kind === "release") {
    return free(input.id) && (nextEvent(db, input.id) || queuedStart(db, input.id)) ? followUp : undefined;
  }
  if (followUp.kind === "stop") {
    const pending = new Set(pendingStops(db).map((stop) => stop.attemptId));
    const attempts = followUp.attempts.filter((attempt) => pending.has(attempt));
    return attempts.length ? { kind: "stop", attempts } : undefined;
  }
  const { repo } = orderById(db, followUp.orders[0]!);
  const unled = unledHolders(db, repo, followUp.holder).length > 0;
  return unled && followUp.orders.some((orderId) => heldForLead(db, orderId)) ? followUp : undefined;
}

/** The holders of the repository's orders that are no run of the lead: the process that handed them in, and dead ones. */
const unledHolders = (db: Db, repo: string, holder: number): number[] =>
  leadRuns(db).filter((run) => run.repo === repo && (run.pid === holder || !alive(run.pid))).map((run) => run.pid);

const unfinished = (error: unknown) => new Error(
  `The action is recorded, but ${(error as Error).message}. The same call with the same key finishes it.`,
  { cause: error });

/**
 * Starts what a committed action has left to start. The write lock lets only one of two concurrent calls start it, and
 * a start that fails rolls back, so that it stays pending.
 */
function startFollowUp(
  db: Db, authority: Authority, input: OrderInput, repeated: boolean, start: (followUp: FollowUp) => void,
  failed?: () => void,
): void {
  try {
    transaction(db, () => {
      let followUp = pendingFollowUp(db, authority.repo, input.key);
      if (!followUp) return;
      if (repeated) followUp = remaining(db, input, followUp);
      if (followUp) start(followUp);
      settleFollowUp(db, authority.repo, input.key);
    });
  } catch (error) {
    try {
      failed?.();
    } catch {
      // A replay does not need the cleanup, and its caller needs the error that asks for one.
    }
    throw unfinished(error);
  }
}

/**
 * `startFollowUp` for work that is awaited, which `finish` says whether it did. A lock of the operation, not of the
 * database, lets only one call at a time do it; another leaves it to that one.
 */
async function finishFollowUp(
  paths: StatePaths, db: Db, authority: Authority, input: OrderInput, repeated: boolean,
  finish: (followUp: FollowUp) => Promise<boolean>,
): Promise<void> {
  const unlock = tryLock(join(paths.root, "driver-relay", `${digest([authority.repo, input.key])}.lock`));
  if (!unlock) return;
  try {
    let followUp = pendingFollowUp(db, authority.repo, input.key);
    if (!followUp) return;
    if (repeated) followUp = remaining(db, input, followUp);
    if (followUp && !(await finish(followUp))) return;
    settleFollowUp(db, authority.repo, input.key);
  } catch (error) {
    throw unfinished(error);
  } finally {
    unlock();
  }
}

export async function replyDriver(db: Db, authority: Authority, input: Answer, wake: () => void): Promise<unknown> {
  const reply = await replyAuthority(db, input.id);
  const { result, repeated } = guardedDriverEffect(db, authority, input, "reply", digest([input.text]), ({ grantId }) => {
    const event = addInput(db, input.id, input.text, { blockedOnly: true, delegated: grantId });
    releaseEnded(db, input.id, reply);
    const { slug } = orderById(db, input.id);
    return {
      result: { order: input.id, slug, event },
      followUp: { kind: "wake", orders: [{ orderId: input.id, slug, event }] },
    };
  }, "order");
  startFollowUp(db, authority, input, repeated, wake);
  return result;
}

export async function holdDriver(
  paths: StatePaths, db: Db, authority: Authority, input: OrderInput & { until?: string },
  finish: (stopped: string[]) => Promise<void>,
): Promise<unknown> {
  const hash = digest([input.until ?? null]);
  const { result, repeated } = guardedDriverEffect(db, authority, input, "hold", hash, () => {
    if (input.until !== undefined && canonical(orderById(db, input.until).repo) !== canonical(authority.repo)) {
      throw new Error(`work order ${input.until} is not of ${authority.repo}`);
    }
    const held = holdOrder(db, input.id, "driver", input.until);
    return {
      result: { order: input.id, slug: orderById(db, input.id).slug, held: Boolean(ownerHold(db, input.id)) },
      followUp: held.held && held.stopped.length ? { kind: "stop", attempts: held.stopped } : undefined,
    };
  }, "order");
  await finishFollowUp(paths, db, authority, input, repeated, async (followUp) => {
    const { attempts } = followUp as Extract<FollowUp, { kind: "stop" }>;
    await finish(attempts);
    // A stop that did not end may only have been reported, not thrown.
    return !pendingStops(db).some((stop) => attempts.includes(stop.attemptId));
  });
  return result;
}

export async function releaseDriver(
  paths: StatePaths, db: Db, authority: Authority, input: OrderInput,
  wake: (order: { orderId: string; slug: string }) => Promise<void>,
): Promise<unknown> {
  const { result, repeated } = guardedDriverEffect(db, authority, input, "release", digest([]), () => {
    const { wake: wakes, ...released } = releaseOrder(db, input.id);
    return {
      result: { order: input.id, ...released },
      followUp: wakes ? { kind: "release", slug: released.slug } : undefined,
    };
  }, "order");
  await finishFollowUp(paths, db, authority, input, repeated, async (followUp) => {
    await wake({ orderId: input.id, slug: (followUp as Extract<FollowUp, { kind: "release" }>).slug });
    return true;
  });
  return result;
}

export function retireTaskDriver(
  db: Db, authority: Authority, input: OrderInput & { task: number; reason: string },
  reviewRoles: string[], wake: () => void,
): unknown {
  const hash = digest([input.task, input.reason]);
  const { result, repeated } = guardedDriverEffect(db, authority, input, "retire_task", hash, () => {
    const { slug, retired, event } = retireTask(db, input.id, input.task, { by: "driver", reason: input.reason, reviewRoles });
    return {
      result: { order: input.id, slug, task: input.task, retired: { by: retired.by, at: retired.at }, event },
      followUp: event ? { kind: "wake", orders: [{ orderId: input.id, slug, event }] } : undefined,
    };
  }, "order");
  startFollowUp(db, authority, input, repeated, wake);
  return result;
}

export function answerDriver(db: Db, authority: Authority, input: Answer, wake: () => void): unknown {
  const { result, repeated } = guardedDriverEffect(db, authority, input, "answer", digest([input.text]), ({ grantId, choices }) => {
    const row = requestRows(db).find((request) => request.requestId === input.id)!;
    const latest = row.entries.at(-1);
    const questions = latest?.questions;
    if (row.state !== "asked" || latest?.kind !== "questions" || !Array.isArray(questions) || !questions.length ||
      questions.some((question) => !question || typeof question !== "object" ||
        typeof question.kind !== "string" || !choices.includes(question.kind))) {
      throw new Error(`The driver answers only a recorded batch that its grant covers: this grant covers only ${choices.join(", ")} questions`);
    }
    addAnswer(db, input.id, input.text, { grantId, operationId: input.key });
    return { result: { request: input.id }, followUp: { kind: "curate" } };
  });
  // A start that fails leaves this process named as the runner, which would look like a run that still goes.
  startFollowUp(db, authority, input, repeated, wake, () => clearRunner(db, input.id, process.pid));
  return result;
}

export async function handInDriver(
  paths: StatePaths, db: Db, authority: Authority,
  input: OrderInput & { lane?: string }, wake: typeof wakeDetached = wakeDetached,
): Promise<HandedIn> {
  let result!: HandedIn;
  let repeated = false;
  await handInDraft(paths, db, input.id, {
    by: "grant_hand_in", refreshStale: false, startOrders: false,
    commit: (hand, definition) => {
      const made = guardedDriverEffect(db, authority, input, "hand_in", digest([input.lane ?? null]), () => {
        const row = requestRows(db).find((request) => request.requestId === input.id)!;
        if (row.state !== "drafted") throw new Error("request is not drafted");
        assertGrantHandIn(db, input.id, input.lane === undefined
          ? undefined : "The driver hands in a draft only on its own lane; the owner chooses another.");
        const handed = hand();
        return { result: handed, followUp: handInFollowUp(db, handed, Boolean(definition.roles.lead)) };
      });
      ({ repeated } = made);
      result = made.result as HandedIn;
      return result;
    },
  });
  const repoOf = (orderId: string) => orderById(db, orderId).repo;
  startFollowUp(db, authority, input, repeated, (followUp) => {
    if (followUp.kind === "wake") {
      for (const order of followUp.orders) wake(paths, order);
    } else if (followUp.kind === "lead") {
      const repo = repoOf(followUp.orders[0]!);
      for (const pid of unledHolders(db, repo, followUp.holder)) passLeadRun(db, repo, pid, process.pid);
      leadDetached(db, paths, repo);
    }
    // Orders that no run took must not look held by this process, which goes on.
  }, () => passLeadRun(db, repoOf(result.orders[0]!.order), process.pid, 0));
  return result;
}

/** What the driver's hand-in still has to start: the lead, or the wake of each order that waits for none. */
function handInFollowUp(db: Db, { orders }: HandedIn, lead: boolean): FollowUp | undefined {
  if (lead) return { kind: "lead", orders: orders.map(({ order }) => order), holder: process.pid };
  const free = orders.filter(({ order }) => !waitsFor(db, order).length)
    .map(({ order, slug }) => ({ orderId: order, slug, event: nextEvent(db, order)!.eventId }));
  return free.length ? { kind: "wake", orders: free } : undefined;
}
