import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { loadUserConfig, resolveLane } from "@churn/definition";
import { createHcDriver } from "@churn/hc";
import { type StatePaths, statePaths } from "@churn/journal";
import { assertRecordAdmitted } from "./admission.ts";
import {
  addAnswer, addInput, cancelOrder, cancelTargets, type Carrier, closePacket, createOrder, type Db, holdOrder,
  isRevision, locked, nextEvent, once, openDb, orderById, ownerHold, packetById, pendingStops, queuedCandidates, releaseOrder, releaseWork,
  retireTask, transaction,
} from "./db.ts";
import { startRun } from "./curate.ts";
import { currentState } from "./supervision-state.ts";
import { releaseEnded, replyAuthority } from "./delegation.ts";
import { leadDetached, wakeDetached, wakeWork } from "./detach.ts";
import { assertNotLineAssembly } from "./line-assembly.ts";
import { assertPi, assertPiSignIn } from "./pi.ts";
import { finishStop } from "./reconcile.ts";
import { loadFactory, mainCheckout } from "./start.ts";
import { dbDirs, pathsForNew, pathsOfOrder } from "./state.ts";

export const isSlug = /^[a-z0-9][a-z0-9_-]*$/;

export const slugOf =(title: string) =>
  title.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 40).replace(/^-+|-+$/g, "") || "order";

export async function order(options: {
  title: string;
  goalFile: string;
  repo?: string;
  slug?: string;
  direct: boolean;
  lane?: string;
  /** Makes it an adaptation of the project home, which returns a patch. No flag of `churn order` gives it. */
  homePatch?: boolean;
}): Promise<void> {
  if (options.slug !== undefined && !isSlug.test(options.slug)) throw new Error("--slug must be a slug: a-z, 0-9, - and _");
  const repo = mainCheckout(options.repo ?? process.cwd());
  const { definition, hash, config, homeCommit } = await loadFactory(repo);
  if (options.homePatch && !homeCommit) throw new Error(`${repo} has no project home, so there is none to adapt`);
  const goal = readFileSync(options.goalFile, "utf8");
  assertPi(config, definition);
  // An adaptation of the home changes the factory itself, so no lane takes it.
  const lane = options.homePatch ? null : resolveLane(definition, options.lane);
  assertNotLineAssembly(definition, lane);

  const paths = pathsForNew(repo, definition.id);
  const db = openDb(paths.db);
  const made = createOrder(db, {
    factory: definition.id,
    repo,
    slug: options.slug ?? slugOf(options.title),
    title: options.title,
    goal,
    direct: options.direct,
    definitionHash: hash,
    homeCommit,
    homePatch: options.homePatch,
    lane,
    leadPid: definition.roles.lead ? process.pid : undefined,
  });
  console.log(JSON.stringify({ order: made.orderId, slug: made.slug, event: made.eventId }));
  if (definition.roles.lead) leadDetached(db, paths, repo);
  else wakeDetached(paths, made);
  db.close();
}

export async function say(orderId: string, textFile: string, key?: string, carriedBy?: Carrier): Promise<void> {
  const text = readFileSync(textFile, "utf8");
  // A repeated key prints the first result even if it names no order, so the key is still looked up.
  // Keys are stored per database, so an unknown order is looked up where its project's would be.
  const factory = orderId.split("/")[0];
  const own = dbDirs().find((dir) => dir.root !== dir.top && basename(dir.root) === factory);
  const paths = pathsOfOrder(orderId, own ?? statePaths(process.env));
  const admitted = await assertRecordAdmitted(paths, { order: orderId }, { command: "say", key });
  // A saved result starts nothing, so it needs no sign-in.
  if (admitted && !admitted.saved) await assertPiSignIn(admitted.repo, admitted.pin);
  const db = openDb(paths.db);
  const authority = await replyAuthority(db, orderId);
  const { result, repeated } = once(db, "say", key, () => {
    const event = addInput(db, orderId, text, "say", carriedBy);
    releaseEnded(db, orderId, authority);
    return { order: orderId, slug: orderById(db, orderId).slug, event };
  });
  const revision = isRevision(db, result.event);
  db.close();
  const merging = locked(join(paths.order(result.slug), "merge.lock"));
  console.log(JSON.stringify(result));
  if (revision) {
    console.error(
      "Taken as a direction to revise: a reply approves and lands nothing. " +
        "The change comes back to you if it still needs your merge.",
    );
  }
  if (merging) console.error("A merge is running: this reply may not be read");
  if (!repeated) wakeDetached(paths, { orderId, slug: result.slug });
}

/**
 * The owner's choice on a packet, for the owner's handlers only. The state is compared again: if anything changed, the
 * packet is stale and nothing is done.
 */
export async function resolvePacket(
  { db, paths, wake = wakeDetached, start = startRun, now = new Date() }:
    { db: Db; paths: StatePaths; wake?: typeof wakeDetached; start?: typeof startRun; now?: Date },
  packetId: string,
  stateKey: string,
  choice: string,
): Promise<"resolved" | "stale"> {
  const packet = packetById(db, packetId);
  if (!packet) throw new Error(`no packet ${packetId}`);
  const { choices } = packet.body as { choices: { id: string }[] };
  if (!choices.some(({ id }) => id === choice)) throw new Error(`the packet lists no choice ${choice}`);
  const authority = await replyAuthority(db, packet.subjectId);
  let after: (() => void) | undefined;
  const result = transaction(db, () => {
    const current = currentState(db, packet.subjectId, now);
    if (packetById(db, packetId)!.state !== "open" || packet.stateKey !== stateKey || current?.stateKey !== stateKey) {
      closePacket(db, packetId, "stale", null);
      return "stale";
    }
    const { subjectId } = packet;
    if (choice === "take_over") releaseWork(db, subjectId);
    if (choice === "retry") {
      if (current.work.kind === "order") {
        addInput(db, subjectId, "Try again.");
        const { slug } = orderById(db, subjectId);
        after = () => wake(paths, { orderId: subjectId, slug });
      } else {
        addAnswer(db, subjectId, "Try again.");
        after = () => start(paths, db, subjectId);
      }
      releaseEnded(db, subjectId, authority, now);
    }
    closePacket(db, packetId, "resolved", choice);
    return "resolved";
  });
  after?.();
  return result;
}

export async function release(orderId: string): Promise<void> {
  const paths = pathsOfOrder(orderId);
  await assertRecordAdmitted(paths, { order: orderId });
  const db = openDb(paths.db);
  try {
    const { wake, ...released } = releaseOrder(db, orderId);
    console.log(JSON.stringify({ order: orderId, ...released }));
    if (wake) await wakeInTurn(db, paths, [{ orderId, slug: released.slug }]);
  } finally {
    db.close();
  }
}

/** Fills the free workers, and wakes `orders`. A queued start with no event takes its turn in the queue instead. */
export function wakeInTurn(db: Db, paths: StatePaths, orders: { orderId: string; slug: string }[]) {
  const queued = new Set(queuedCandidates(db).map(({ orderId }) => orderId));
  return wakeWork(db, paths, orders.filter(({ orderId }) => nextEvent(db, orderId) || !queued.has(orderId)));
}

/** Ends what runs for stopped attempts, and says which of them are not settled yet. */
export async function finishStops(db: Db, paths: StatePaths, attemptIds: string[]) {
  if (!attemptIds.length) return;
  const hc = createHcDriver();
  try {
    for (const attemptId of attemptIds) {
      await finishStop(db, hc, paths, attemptId);
      if (pendingStops(db).some((stop) => stop.attemptId === attemptId)) {
        console.error(`attempt ${attemptId} is still being stopped; if it stays so, run \`churn reconcile\``);
      }
    }
  } finally {
    await hc.close();
  }
}

/** Without `yes`, a feature is only listed, and nothing changes. */
export async function cancel(orderId: string, { yes = false } = {}): Promise<void> {
  const paths = pathsOfOrder(orderId);
  await assertRecordAdmitted(paths, { order: orderId });
  const db = openDb(paths.db);
  try {
    if (!yes) {
      const { feature, orders } = cancelTargets(db, orderId);
      if (feature) {
        console.log([
          `Feature "${feature.title}". Nothing has changed. A cancel of it cancels these work orders:`,
          ...orders.map((order) => `  ${order.orderId}  ${order.slug}  ${order.state}`),
          `To cancel them, run: churn cancel ${orderId} --yes`,
        ].join("\n"));
        return;
      }
    }
    const { slug, stopped, woken, waiting, cancelled } = cancelOrder(db, orderId, { confirmed: yes });
    console.log(
      JSON.stringify({ order: orderId, slug, woken: woken.map((order) => order.orderId), waiting, cancelled }),
    );
    // Together: the wakes may wait for the provider, and the stops may be slow or fail.
    const results = await Promise.allSettled([
      woken.length ? wakeInTurn(db, paths, woken) : undefined,
      finishStops(db, paths, stopped),
    ]);
    for (const result of results) if (result.status === "rejected") throw result.reason;
  } finally {
    db.close();
  }
}

export async function retire(orderId: string, task: number, reason: string): Promise<void> {
  const paths = pathsOfOrder(orderId);
  await assertRecordAdmitted(paths, { order: orderId });
  const db = openDb(paths.db);
  try {
    const order = orderById(db, orderId);
    const { definition } = await loadFactory(order.repo, order.homeCommit);
    const reviewRoles = Object.values(definition.roles).filter((role) => role.kind === "review").map((role) => role.name);
    const { slug, retired, event } = retireTask(db, orderId, task, { by: "owner", reason, reviewRoles });
    console.log(JSON.stringify({ order: orderId, slug, task, retired, event }));
    if (event) wakeDetached(paths, { orderId, slug });
  } finally {
    db.close();
  }
}

export async function hold(orderId: string, until?: string): Promise<void> {
  const paths = pathsOfOrder(orderId);
  await assertRecordAdmitted(paths, { order: orderId });
  const db = openDb(paths.db);
  try {
    const result = holdOrder(db, orderId, "owner", until);
    const { slug } = orderById(db, orderId);
    if (result.held) await finishStops(db, paths, result.stopped);
    // A hold until a merged order changes nothing, also not an earlier hold.
    console.log(JSON.stringify({ order: orderId, slug, held: Boolean(ownerHold(db, orderId)) }));
  } finally {
    db.close();
  }
}

export async function factories(): Promise<void> {
  const config = await loadUserConfig(process.env.CHURN_CONFIG_DIR!);
  console.log(JSON.stringify({ factories: config.factories.map(({ path }) => ({ repo: path, name: basename(path) })) }));
}
