// `churn merge`: lands a work order whose tasks have all passed, as the very commit that its checks passed on.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { realpathSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import type { CheckSpec, FactoryDefinition } from "@churn/contracts";
import { commitSource, declaredChecks, LaneError, laneDefinition, loadUserConfig } from "@churn/definition";
import type { StatePaths } from "@churn/journal";
import { wtDriver } from "@churn/wt";
import { assertRecordAdmitted, authorityFrom } from "./admission.ts";
import {
  changedChecks, changedDeclarations, type Check, definitionAt, DefinitionRejected, firstFile, landingFiles, logName,
  filesTree, guardedRunCheck, ownChecks, withEvidence,
} from "./checks.ts";
import {
  addMerge, addPendingLanding, addRuntimeWait, approvedOwnerGate, blockOrder, type Db, defaultLanding,
  dropPendingLanding, dropRuntimeWait, failedChecks, featureOf, fileProof, firstPassEvidence, fixStep, foremanOrder,
  hasMerge,
  hasOwnerGateRecord, hasPassingProof, mergedCommit, homePatchOf, isLanding, laneDefinitionOf, latestReview, lock,
  type Merger, type MergeFailure, mergeRefusal, mergeUnderWay, newestAttempt, oneOrderFeature, openDb, type Order,
  orderById, type OwnerStep, recordGateRun, recordMergeFailure, recordProof, removeMerge, requiredChecks, runtimeWait,
  setDefaultLanding, setLanding, setMerged, setMergeChecking, transaction, workOf,
} from "./db.ts";
import { landingRefusal } from "./delegated-hand-in.ts";
import { firstPassOf } from "./landing-first-pass.ts";
import { mergeDetached, superviseDelegated, wakeDetached, wakeQueued, wakeReleased, wakeUnhandled } from "./detach.ts";
import { type LaneDefinitionDraft, operationProblem } from "./draft.ts";
import { askLeadAgain } from "./lead-run.ts";
import { isLineAssembly } from "./line-assembly.ts";
import { writeMemory } from "./memory.ts";
import { matchedPaths, orderGit } from "./order-git.ts";
import { hasOwnerGate, readEvidence } from "./owner-gate.ts";
import {
  isReleaseSource, landedNotice, readWithOwnLoader, settleRuntimeWait, UPDATE_STEP, waitMessage,
} from "./pending-runtime-update.ts";
import { afterLanding } from "./periodic-full-checks.ts";
import { sourceFor } from "./project-home.ts";
import { validateSource } from "./validate-definition.ts";
import { changeId, reviewRole } from "./review.ts";
import { type Factory, loadFactory } from "./start.ts";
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
export class OwnerStepError extends Error {
  step: OwnerStep;
  constructor(message: string, step: OwnerStep) {
    super(message);
    this.step = step;
  }
}

/**
 * What governs the order's landing: its lane as the current `definition` declares it (ADR 0081). A removed lane blocks,
 * and no other route stands in.
 */
export function landingDefinition({ orderId, lane }: Order, definition: FactoryDefinition): FactoryDefinition {
  try {
    return laneDefinition(definition, lane);
  } catch (error) {
    if (!(error instanceof LaneError)) throw error;
    const ids = Object.keys(definition.lanes ?? {});
    const listed = ids.length ? `its lanes are: ${ids.join(", ")}` : "it declares none";
    throw new OwnerStepError(`this factory no longer has the lane "${lane}"; ${listed}`, {
      action: { kind: "fix" },
      next: `Restore the lane "${lane}" and run \`churn merge ${orderId}\`, or hand in a replacement order` +
        (ids.length ? " on one of the listed lanes" : ""),
    });
  }
}

function landingTarget(feature: ReturnType<typeof featureOf>, definition: FactoryDefinition) {
  return feature?.target ?? definition.merge.target;
}

/** Resolve the same recorded order and target used by the merge command. */
export async function mergeComparison(orderId: string, repo: string) {
  const db = openDb(pathsOfOrder(orderId).db);
  try {
    const order = orderById(db, orderId);
    if (realpathSync(order.repo) !== realpathSync(repo)) throw new Error("order is outside the bound project");
    const definition = landingDefinition(order, (await loadFactory(order.repo, undefined, { wt: false })).definition);
    return { repo: order.repo, branch: order.branch, target: landingTarget(featureOf(db, orderId), definition) };
  } finally {
    db.close();
  }
}

/**
 * Why an order whose lane was removed is not merged. It is blocked with the owner's step only if nothing else refuses the
 * merge: until then its work goes on under its pin.
 */
export function refuseRemovedLane(db: Db, orderId: string, by: Merger, { message, step }: OwnerStepError) {
  return transaction(db, () => {
    const refusal = mergeRefusal(db, orderId, by);
    if (refusal) return { refusal, blocked: false };
    return { refusal: message, blocked: blockOrder(db, orderId, `merge: ${message}`, step) };
  });
}

/**
 * A handoff to the owner's merge, after they have read what it would land on `target`, with the way to send it back
 * instead. `head` is the branch's commit, where it is known.
 */
export function ownerMerge(
  message: string,
  { orderId, repo, branch }: Order,
  target: string,
  protectedPaths: string[],
  head?: string,
) {
  const diff = `git -C ${quoted(repo)} diff ${quoted(`${target}...${branch}`)}`;
  const read = head ? `Read the change at commit \`${head.slice(0, 7)}\`` : "Read the change";
  return new OwnerStepError(message, {
    action: { kind: "merge", protectedPaths },
    next: `${read} with \`${diff}\`, then run \`churn merge ${orderId}\`. To send it back instead, put what to change ` +
      `in a file and run \`churn say ${orderId} --text-file <file>\``,
  });
}

export async function merge(orderId: string): Promise<void> {
  const paths = pathsOfOrder(orderId);
  await assertRecordAdmitted(paths, { order: orderId });
  const db = openDb(paths.db);
  try {
    const order = orderById(db, orderId);
    // A merge killed before it removed the branch is finished by running it again.
    // A patch order's branch holds no merge, and its wake removes it.
    const leftover = order.state === "merged" && !homePatchOf(db, orderId) &&
      Boolean(await wtDriver.resolve(order.repo, `refs/heads/${order.branch}`));
    const options = { leftover, review: false, gate: false, layered: false };
    let unreadable = false;
    // The factory of a waiting project may not load. What has already landed needs none to be finished.
    const wait = runtimeWait(db, order.repo);
    if (wait) {
      const finishing = order.state === "merged" || (wait.orderId === orderId && (await landedBefore(db, order)));
      // The row of a killed merge makes `churn update` refuse, and a reconcile decides what became of its landing.
      if (!finishing && wait.landedAt === null && !mergeUnderWay(db, wait.orderId)) {
        throw new Error(`the merge of ${wait.orderId} ended before it was known to land; run \`churn reconcile\``);
      }
      if (!finishing) throw new Error(waitMessage(wait));
    } else {
      const factory = await loadFactory(order.repo);
      let { definition } = factory;
      // A merged order only has its branch removed, and a cancelled one is refused as such.
      if (order.state === "open" || order.state === "blocked") {
        try {
          definition = landingDefinition(order, definition);
        } catch (error) {
          if (!(error instanceof OwnerStepError)) throw error;
          const { refusal, blocked } = refuseRemovedLane(db, orderId, "owner", error);
          if (blocked) await askLeadAgain(db, paths, order.repo);
          throw new Error(refusal);
        }
        const head = await wtDriver.resolve(order.repo, `refs/heads/${order.branch}`);
        const pinned = await wtDriver.resolve(order.repo, `refs/heads/${definition.merge.target}`);
        if (head && eligible(paths, order, { feature: featureOf(db, orderId), ...factory }, head, pinned)) {
          // Any other problem is for the merge to report.
          unreadable = await definitionAt(order.repo, head).then(() => false, (e) => e instanceof DefinitionRejected);
        }
      }
      options.review = Boolean(reviewRole(definition));
      options.gate = hasOwnerGate(order, definition);
      options.layered = Boolean(definition.layeredChecks?.enabled);
    }
    const refusal = addMerge(db, orderId, "owner", () => mergeDetached(paths, order, "owner"), options);
    if (refusal) throw new Error(refusal);
    console.log(JSON.stringify({ order: orderId, slug: order.slug }));
    if (unreadable) await tellOfLanding(db, order);
  } finally {
    db.close();
  }
}

/**
 * Whether the commit may be read with its own loader where the selected release cannot read it (ADR 0106): a landing
 * on the default branch of that release's source, with no project home.
 */
const eligible = (
  paths: StatePaths,
  order: Order,
  { feature, homeCommit }: { feature: unknown; homeCommit: string | null },
  head: string,
  pinned: string | undefined,
) => !feature && homeCommit === null && head !== pinned && isReleaseSource(paths.top, order.repo);

/** Waits for the merge to end or its wait to land, and tells the owner of a landed one on stderr. */
async function tellOfLanding(db: Db, { orderId, repo }: Order) {
  for (;;) {
    // Before the wait: a merge that had ended by then records nothing more.
    const underWay = mergeUnderWay(db, orderId);
    const wait = runtimeWait(db, repo);
    if (wait?.orderId === orderId && wait.landedAt !== null) return console.error(landedNotice(wait));
    if (!underWay) return;
    await sleep(1000);
  }
}

/**
 * Runs each required check that has no passing proof for `head`. Returns those still without one. A factory opts into
 * the full gate by giving any check `workerDefault: false` or `runFiles`: what lands then needs a merge's own proof of
 * every declared check, and a merge that lands nothing needs none. A landing order's merge is always such a gate.
 * Otherwise the owner's merge, and one that lands nothing, require the checks that the tasks name. The foreman's also requires those that failed before, and every
 * declared check when the tasks name none. A factory with a project home always has the full gate, and a check that its
 * tasks name and it no longer declares is dropped. An order in a named lane always has the full gate too. `factory` is
 * the approved one, as the order's lane sees it. With `layeredChecks` enabled the gate is full too, but no check of
 * level `full` runs here as a whole, whatever names it. Of one with `runFiles`, the files that `head` adds or changes
 * since `pinned` run, each with a proof of its own (ADR 0094).
 */
async function prove(
  db: Db,
  paths: StatePaths,
  order: Order,
  by: Merger,
  { factory, worktree, head, pinned, targetName, onStart }: {
    factory: Factory;
    worktree: string;
    head: string;
    pinned: string;
    targetName: string;
    onStart: OnStart;
  },
) {
  const { definition, assertAccount, homeCommit } = factory;
  assertAccount(worktree);
  const homed = homeCommit !== null;
  const known = (names: string[]) => (homed ? names.filter((name) => Object.hasOwn(definition.checks, name)) : names);
  let required = known(requiredChecks(db, order.orderId));
  const layered = Boolean(definition.layeredChecks?.enabled);
  /** A check that no ordinary merge runs as a whole. A name that is no longer declared is none of them, so it is still refused. */
  const deferred = (name: string) => layered && definition.checks[name]?.level === "full";
  const full =
    layered ||
    homed ||
    order.lane !== null ||
    isLanding(db, order.orderId) ||
    Boolean(oneOrderFeature(db, order.orderId)) ||
    Object.values(definition.checks).some((check) => check.workerDefault === false || check.runFiles);
  if (full && head === pinned) return [];
  // Before any command runs.
  const selected = !layered || head === pinned ? [] : Object.entries(definition.checks)
    .filter(([name, spec]) => deferred(name) && spec.runFiles)
    .map(([name, spec]) => ({ name, files: landingFiles({ name, ...spec }, worktree, pinned, head) }))
    .filter(({ files }) => files.length);
  if (head !== pinned && (full || by === "foreman")) {
    const declared = Object.keys(definition.checks).filter((name) => !deferred(name));
    if (required.every(deferred) && !declared.length && !selected.length && by === "foreman") {
      const why = "no check proved it: its tasks name none and the factory declares none; only the owner merges it";
      throw ownerMerge(why, order, targetName, [], head);
    }
    const wanted = known([
      ...(full || !required.length ? declared : []),
      ...required,
      ...(by === "foreman" ? failedChecks(db, order.orderId).filter((name) => !ofALane(definition, name)) : []),
    ]);
    // In the declared order, because an install check must run first. One no longer declared stays, to be refused.
    required = [...new Set([...declared.filter((name) => wanted.includes(name)), ...wanted])];
  }
  required = required.filter((name) => !deferred(name));
  // A lane's own check reads evidence outside the commit, so only its run in this merge counts.
  const own = ownChecks(factory.shared, definition);
  const ran = new Map<string, boolean>();
  // A worker runs only a part of such a factory's checks, so its proofs do not count.
  const proved = (name: string, file?: string) => {
    const home = homeCommit === null
      ? undefined
      : { commit: homeCommit, command: file === undefined ? definition.checks[name]!.run : definition.checks[name]!.runFiles!.run };
    const proof = file === undefined ? name : fileProof(name, file);
    if (own.includes(name)) return ran.get(proof) ?? false;
    return hasPassingProof(db, order.orderId, proof, head, full ? "merge" : undefined, home);
  };
  const validate = () => validateSource(homeCommit === null
    ? commitSource(order.repo, head)
    : sourceFor(factory.config, order.repo, homeCommit).source);
  // Before any command runs. A `runFiles` that the order was not made under is proved on one file, as a changed one is.
  let picked: { name: string; file: string }[] = [];
  if (homeCommit !== null && order.homeCommit !== homeCommit) {
    const before = (await loadFactory(order.repo, order.homeCommit, { lane: order.lane })).definition.checks;
    picked = Object.entries(definition.checks)
      .filter(([name, spec]) =>
        !deferred(name) && spec.runFiles && !isDeepStrictEqual(before[name]?.runFiles, spec.runFiles))
      .map(([name, spec]) => ({ name, file: fileToProve({ name, ...spec }, worktree, head) }));
  }
  const runs: { name: string; files?: string[]; afterWhole?: boolean }[] = [
    ...required.map((name) => ({ name })),
    ...picked.map(({ name, file }) => ({ name, files: [file], afterWhole: true })),
    ...selected,
  ];
  const failed: { name: string; logPath: string }[] = [];
  for (const { name, files, afterWhole } of runs) {
    // One file is not run for a check that failed as a whole.
    if (afterWhole && !proved(name)) continue;
    const missing = files?.filter((file) => !proved(name, file));
    if (missing ? !missing.length : proved(name)) continue;
    if (!Object.hasOwn(definition.checks, name)) throw new Error(`check "${name}" is no longer declared`);
    const [check] = withEvidence([{ name, ...definition.checks[name]! }], own, { db, paths, order, definition });
    const at = { worktree, head, files: missing, homeCommit, onStart };
    const { logPath, passed } = await runAndRecord(db, paths, order, { ...check!, definition: validate }, at);
    for (const proof of missing?.map((file) => fileProof(name, file)) ?? [name]) ran.set(proof, passed);
    if (!passed) failed.push({ name, logPath });
  }
  return failed;
}

/**
 * Whether the name is another lane's `<lane>:<name>`, which the gate of a changed declaration can have recorded as
 * failed. It is no check of the order.
 */
const ofALane = ({ checks, lanes = {} }: FactoryDefinition, name: string) =>
  !Object.hasOwn(checks, name) && Object.keys(lanes).some((id) => name.startsWith(`${id}:`));

/** The first file of `head` that proves a new or changed `runFiles`. */
function fileToProve(check: Check, worktree: string, head: string): string {
  const file = firstFile(check, worktree, head);
  if (file === undefined) {
    throw new Error(`${check.name} has no file to run at ${head.slice(0, 7)} that matches \
${JSON.stringify(check.runFiles!.files)}: add a matching tracked file or correct runFiles.files`);
  }
  return file;
}

const mergeLogs = (paths: StatePaths, order: Order, head: string) =>
  join(paths.order(order.slug), "merge", head.slice(0, 7));

/**
 * Runs a check on `head`, or its `runFiles` command once on `files`, and records the result as a proof of the commit,
 * one for each file.
 */
async function runAndRecord(
  db: Db,
  paths: StatePaths,
  order: Order,
  check: Check,
  { worktree, head, files, homeCommit = null, onStart }: {
    worktree: string;
    head: string;
    files?: string[];
    homeCommit?: string | null;
    onStart: OnStart;
  },
) {
  const names = files?.map((file) => fileProof(check.name, file)) ?? [check.name];
  const logPath = join(mergeLogs(paths, order, head), logName(check.name, files));
  const runDir = mergeLogs(paths, order, head);
  mkdirSync(runDir, { recursive: true });
  const verified = () => {
    try {
      const git = (ref: string) => orderGit(["-C", worktree, "rev-parse", "--verify", ref], { encoding: "utf8" }).trim();
      const tree = git(`${head}^{tree}`);
      const index = orderGit(["-C", worktree, "write-tree"], { encoding: "utf8" }).trim();
      return git("HEAD") === head && index === tree && filesTree(worktree, runDir) === tree;
    } catch {
      return false;
    }
  };
  const verify = () => {
    if (!verified()) throw new Error(`the check input could not be verified at ${head}: ${worktree}`);
  };
  verify();
  const listed = files ? ` with ${files.map((file) => JSON.stringify(file)).join(", ")}` : "";
  log(`running ${check.name} on ${head.slice(0, 7)}${listed}`);
  const header = files && `files ${JSON.stringify(files)}\n`;
  const startedAt = new Date().toISOString();
  const proof = await guardedRunCheck(check, worktree, runDir, logPath, process.env, { files, header, onStart });
  if ("mutationReason" in proof) throw new Error(proof.mutationReason);
  verify();
  for (const name of names) {
    recordGateRun(db, order.orderId, name, head, startedAt);
    recordProof(db, newestAttempt(db, order.orderId), { name, commit: head, logPath, homeCommit, ...proof });
  }
  // Also false when nothing was recorded, as for a stopped attempt.
  const home = homeCommit === null ? undefined : { commit: homeCommit, command: proof.command };
  const passed = proof.passed &&
    names.every((name) => hasPassingProof(db, order.orderId, name, head, "merge", home));
  if (!passed) log(`${check.name} failed, log ${logPath}`);
  return { logPath, passed };
}

/**
 * What `proveChanged` compares for an order of `lane`: the order's own checks under their plain names, and of the other
 * lanes' additions only those that changed. A lane that `after` lacks keeps only the factory-wide checks there, so that
 * its additions run as removed ones.
 */
function gateChecks(lane: string | null, before: FactoryDefinition, after: FactoryDefinition, changed: string[]) {
  const of = (definition: FactoryDefinition) => {
    const { [lane ?? ""]: own, ...lanes } = definition.lanes ?? {};
    const others = Object.entries(declaredChecks({ ...definition, lanes }))
      .filter(([name]) => !Object.hasOwn(definition.checks, name) && changed.includes(name));
    return { ...(own?.checks ?? definition.checks), ...Object.fromEntries(others) };
  };
  // The order's own lane's additions, which alone are told of its evidence.
  const added = (definition: FactoryDefinition) =>
    ownChecks(Object.keys(definition.checks), definition.lanes?.[lane ?? ""] ?? definition);
  return { before: of(before), after: of(after), own: [...added(before), ...added(after)] };
}

/**
 * The gate for a commit that changes the declared checks (ADR 0062): every check of `after` as the commit declares it,
 * those that it removes as the target declares them, and one file for each new or changed `runFiles`. No earlier proof
 * counts. Returns those that failed.
 */
async function proveChanged(
  db: Db,
  paths: StatePaths,
  order: Order,
  { before, after, changed, own, unread }: {
    before: Record<string, CheckSpec>;
    after: Record<string, CheckSpec>;
    changed: string[];
    own: string[];
    /** Why the selected release cannot read the definition of `head`, where its own loader has read it. */
    unread?: string;
  },
  { definition, worktree, head, onStart }: {
    definition: FactoryDefinition;
    worktree: string;
    head: string;
    onStart: OnStart;
  },
) {
  const removed = Object.keys(before).filter((name) => !Object.hasOwn(after, name));
  // What this release cannot read passes on the reading of the commit's own loader (ADR 0106).
  const validate = unread
    ? async () => ({
      ok: true,
      lines: [`the loader of commit ${head.slice(0, 7)} itself read the definition (ADR 0106): ${unread}`],
    })
    : () => validateSource(commitSource(order.repo, head));
  const checks = withEvidence(
    [
      ...Object.entries(after).map(([name, spec]) => ({ name, ...spec, definition: validate })),
      ...removed.map((name) => ({ name, ...before[name]!, definition: validate })),
    ],
    own,
    { db, paths, order, definition },
  );
  const gone = requiredChecks(db, order.orderId).find((name) => !checks.some((check) => check.name === name));
  if (gone !== undefined) throw new Error(`check "${gone}" is no longer declared`);
  // Before any command runs.
  const picked = checks
    .filter(({ name, runFiles }) =>
      Object.hasOwn(after, name) && runFiles && !isDeepStrictEqual(before[name]?.runFiles, runFiles))
    .map((check) => ({ check, file: fileToProve(check, worktree, head) }));
  const why = unread
    ? "the selected release cannot read the definition, so every declared check runs"
    : `the change declares other checks: ${changed.join(", ")}`;
  log(`${why}; its commands run with the owner's rights`);

  const failed = new Map<string, string>();
  const run = async (check: Check, file?: string) => {
    const files = file === undefined ? undefined : [file];
    const { logPath, passed } = await runAndRecord(db, paths, order, check, { worktree, head, files, onStart });
    if (!passed) failed.set(check.name, logPath);
  };
  for (const check of checks) await run(check);
  for (const { check, file } of picked) {
    if (!failed.has(check.name)) await run(check, file);
  }
  return [...failed].map(([name, logPath]) => ({ name, logPath }));
}

/**
 * Why the change from `before` to `after` is not the lane edit that was proposed. The stages are not compared: the owner
 * may have revised them, and reads the diff. `landed` is a merge killed after its fast-forward, which has only the result.
 */
export function laneEditProblem(
  { operation, lane }: LaneDefinitionDraft,
  before: FactoryDefinition,
  after: FactoryDefinition,
  landed: boolean,
): string | undefined {
  if (!landed) {
    const wrong = operationProblem(operation, lane, Object.keys(before.lanes ?? {}));
    if (wrong) return wrong;
  }
  const lanes = after.lanes ?? {};
  const present = Object.hasOwn(lanes, lane);
  if (operation === "remove") {
    if (present) return `the lane "${lane}" is to be removed, but is still declared`;
  } else if (!present) {
    return `the lane "${lane}" is to be ${operation === "add" ? "added" : "changed"}, but is not declared`;
  } else if (operation === "change" && !landed && isDeepStrictEqual(before.lanes![lane], lanes[lane])) {
    return `the lane "${lane}" is to be changed, but is as it was`;
  }
  const checks = changedChecks(before.checks, after.checks);
  if (checks.length) return `a lane edit keeps the factory-wide checks, but this changes ${checks.join(", ")}`;
}

/** The paths that the branch changes and that match a gitignore-style pattern. Git's own matcher decides. */
export async function protectedChanges(worktree: string, target: string, patterns: string[]): Promise<string[]> {
  const matched = matchedPaths(worktree, target, patterns);
  if (!matched.size) return [];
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
): Promise<{ commit: string; homeCommit: string | null } | { failure: MergeFailure }> {
  const first = await loadFactory(order.repo);
  let definition = landingDefinition(order, first.definition);
  const feature = featureOf(db, order.orderId);
  const targetName = () => landingTarget(feature, definition);
  const refuseUnreviewedSlice = () => {
    if (feature && !reviewRole(definition)) throw new Error("a slice lands only in a factory with a review stage");
  };
  refuseUnreviewedSlice();
  const worktree = await wtDriver.find(order.repo, order.branch);
  if (!worktree) throw new Error(`no worktree for ${order.branch}`);
  /** Why what would land on `target` is not what the owner approved at the order's owner gate, if it has one. */
  const unapproved = (target: string): string | undefined => {
    if (!hasOwnerGate(order, definition) && !hasOwnerGateRecord(db, order.orderId)) return undefined;
    const approved = approvedOwnerGate(db, order.orderId);
    if (!approved) return "the owner gate has no approval of the latest review";
    if (approved.change !== changeId(worktree.path, target)) return "the change is not the one approved at the owner gate";
    try {
      const { digest } = readEvidence(join(paths.order(order.slug), "evidence"), worktree.path);
      if (digest === approved.digest) return undefined;
      return "the evidence or a mockup is not what was approved at the owner gate";
    } catch (error) {
      return `the evidence approved at the owner gate cannot be read: ${(error as Error).message}`;
    }
  };
  // With a side, before the rebase moves the branch, and also for a feature branch, which runs no check.
  const assertWorktree = ({ config, assertAccount }: typeof first) => {
    if (config.side !== undefined) assertAccount(worktree.path);
  };
  assertWorktree(first);
  if (worktree.dirty) throw new Error(`uncommitted changes in ${worktree.path}`);
  if (await wtDriver.unresolved(worktree.path)) throw new Error("the branch holds an unresolved conflict");
  // A merge killed after its fast-forward. A rebase would move the branch past the commit that landed.
  if (
    feature?.landingCommit === worktree.head &&
    (await wtDriver.isAncestor(order.repo, worktree.head, `refs/heads/${targetName()}`))
  ) {
    return { commit: worktree.head, homeCommit: first.homeCommit };
  }

  // What the loader of a commit itself read of it, so that a commit is installed once.
  let own: { head: string; reason: string; definition: FactoryDefinition } | undefined;
  for (let tries = 0; tries <= RETRIES; tries++) {
    const target = targetName();
    const rebased = await wtDriver.rebase(worktree.path, target);
    if (rebased.status === "conflict") return { failure: { cause: "conflict", files: rebased.files } };
    const { head } = rebased;
    const pinned = await wtDriver.resolve(order.repo, `refs/heads/${target}`);
    if (!pinned) throw new Error(`no branch ${target}`);
    // Read after the pin, so that the authority is that of the target being landed onto.
    const loaded = await loadFactory(order.repo);
    definition = landingDefinition(order, loaded.definition);
    const factory = { ...loaded, definition };
    // Refuses an order whose home was registered or removed meanwhile.
    sourceFor(factory.config, order.repo, order.homeCommit);
    assertWorktree(factory);
    refuseUnreviewedSlice();
    if (targetName() !== target || !(await wtDriver.isAncestor(order.repo, pinned, head))) continue;
    /** Why the selected release cannot read `head`, once its own loader has read it instead. */
    let unread: string | undefined;
    const definitions = async () => {
      const before = await definitionAt(order.repo, pinned);
      try {
        return { before, after: await definitionAt(order.repo, head) };
      } catch (error) {
        const landing = { feature, homeCommit: factory.homeCommit };
        if (!(error instanceof DefinitionRejected) || !eligible(paths, order, landing, head, pinned)) throw error;
        if (by === "foreman") {
          const why = `the selected Churn release cannot read the definition at ${head.slice(0, 7)}; ` +
            "only the owner merges it";
          throw ownerMerge(why, order, target, [], head);
        }
        if (own?.head !== head) {
          const logs = mergeLogs(paths, order, head);
          const definition = await readWithOwnLoader(order.repo, head, { logs, rejection: error.message, onStart });
          own = { head, reason: error.message, definition };
        }
        unread = own.reason;
        // Its own loader's definition came through JSON, so the target's is compared as it would.
        return { before: JSON.parse(JSON.stringify(before)) as FactoryDefinition, after: own.definition };
      }
    };
    // Loaded here only for a lane edit, so that another order meets its errors in the usual order.
    const proposal = !feature && factory.homeCommit === null ? laneDefinitionOf(db, order.orderId) : undefined;
    if (proposal) {
      const { before, after } = await definitions();
      const problem = laneEditProblem(proposal, before, after, head === pinned);
      if (problem) throw new Error(`.factory/factory.yaml: ${problem}`);
      if (by === "foreman") {
        const changed = await protectedChanges(worktree.path, pinned, definition.protectedPaths);
        const why = `changes the definition of lane "${proposal.lane}"; only the owner merges it`;
        throw ownerMerge(why, order, target, [...new Set(changed)], head);
      }
    }
    // By the definition in force, not the candidate's, so that a change cannot take itself off the shipped route.
    const shipped = isLineAssembly(definition, order.lane);
    if (shipped) {
      const outside = (await wtDriver.changedPaths(worktree.path, pinned)).filter((path) => !path.startsWith(".factory/"));
      if (outside.length) {
        throw new Error(`lane "${order.lane}" changes only .factory/, and this also changes ${outside.join(", ")}`);
      }
    }
    if (by === "foreman") {
      // The patterns are the main checkout's, so a branch cannot loosen them.
      const changed = await protectedChanges(worktree.path, pinned, definition.protectedPaths);
      if (changed.length) {
        const why = `changes protected paths ${changed.join(", ")}; only the owner merges it`;
        throw ownerMerge(why, order, target, [...new Set(changed)], head);
      }
      if (shipped) {
        const why = `changes the factory definition in lane "${order.lane}"; only the owner merges it`;
        throw ownerMerge(why, order, target, [], head);
      }
      if (workOf(db, order.orderId)) {
        const refusal = landingRefusal(db, order.orderId, () => authorityFrom(order.repo, factory.config, definition),
          await wtDriver.changedPaths(worktree.path, pinned));
        if (refusal) throw ownerMerge(`${refusal}; only the owner merges it`, order, target, [], head);
      }
      // The policy may have changed since the foreman, or the wake, read it.
      if (factory.homeCommit !== null && definition.merge.policy !== "auto") {
        throw ownerMerge("the approved merge policy is manual; only the owner merges it", order, target, [], head);
      }
    }
    // A slice declares what it likes: its feature's landing proves it. With a project home, no `.factory/` in the code
    // is read.
    let declared: Parameters<typeof proveChanged>[3] | undefined;
    if (!feature && factory.homeCommit === null) {
      const { before, after } = await definitions();
      // Also in the commit that is landed onto, whatever the checkout holds.
      landingDefinition(order, before);
      const changed = changedDeclarations(before, after);
      // The selected release cannot see every difference in what it cannot read.
      if (changed.length || unread) {
        declared = { ...gateChecks(order.lane, before, after, changed), changed, unread };
      }
      if (declared && by === "foreman") {
        const why = `changes the declared checks ${changed.join(", ")}; only the owner merges it`;
        throw ownerMerge(why, order, target, [], head);
      }
    }
    // On every try, and before the checks: what lands is what was approved.
    const ungated = unapproved(pinned);
    if (ungated) return { failure: { cause: "review", why: ungated } };
    // A one-order feature needs no approval of the exact change: `mergeRefusal` wants its review and what followed.
    if (reviewRole(definition) && !isLanding(db, order.orderId) && !oneOrderFeature(db, order.orderId)) {
      const review = latestReview(db, order.orderId);
      if (review?.outcome !== "approve" || review.change !== changeId(worktree.path, pinned)) {
        return { failure: { cause: "review" } };
      }
    }
    if (onStart) {
      const at = { worktree: worktree.path, head, onStart };
      if (declared) factory.assertAccount(worktree.path);
      const checks = declared
        ? await proveChanged(db, paths, order, declared, { ...at, definition })
        : await prove(db, paths, order, by, { ...at, factory, pinned, targetName: target });
      if (checks.length) return { failure: { cause: "check", commit: head, checks } };
      // Otherwise the checks may have run on something other than the commit.
      const after = await wtDriver.find(order.repo, order.branch);
      if (after?.head !== head || after.dirty) throw new Error(`the worktree changed while the checks ran: ${worktree.path}`);
    }
    // What was compared and proved is this commit on that target.
    if ((await wtDriver.resolve(order.repo, `refs/heads/${target}`)) !== pinned) continue;
    // Nor may the approval have moved: then the next try proves it under the new one.
    const config = await loadUserConfig(process.env.CHURN_CONFIG_DIR!);
    if (sourceFor(config, order.repo).homeCommit !== factory.homeCommit) continue;
    // A grant may have been paused, revoked or left to expire while the checks ran.
    if (by === "foreman") {
      const refusal = landingRefusal(db, order.orderId, () => authorityFrom(order.repo, config, definition));
      if (refusal) throw ownerMerge(`${refusal}; only the owner merges it`, order, target, [], head);
    }
    // The evidence lies outside the commit, and may have changed while the checks ran.
    const changedSince = unapproved(pinned);
    if (changedSince) return { failure: { cause: "review", why: changedSince } };
    // Recorded first, so that a merge killed after the fast-forward knows that the commit landed.
    if (feature) setLanding(db, order.orderId, head);
    // An empty merge lands nothing, so it leaves no record that could pass for a landing.
    else if (head !== pinned) {
      const attemptId = newestAttempt(db, order.orderId);
      const changedLines = landedLines(worktree.path, pinned, head);
      transaction(db, () => {
        setDefaultLanding(db, order.orderId, {
          attemptId, target, commit: head, homeCommit: factory.homeCommit, changedLines,
          firstPass: firstPassOf(firstPassEvidence(db, order.orderId)),
        });
        if (unread) {
          addRuntimeWait(db, { repo: order.repo, orderId: order.orderId, target, commit: head, reason: unread });
        }
      });
    }

    // Also before the fast-forward, so that a killed merge leaves its landing to be counted.
    const counted = !feature && head !== pinned && Boolean(definition.layeredChecks?.enabled);
    if (counted) {
      const every = definition.layeredChecks!.fullEveryMerges!;
      addPendingLanding(db, { repo: order.repo, orderId: order.orderId, commit: head, tip: pinned, every });
    }

    const result = await wtDriver.fastForward(worktree.path, target);
    if (counted && result.status !== "merged") dropPendingLanding(db, order.orderId, head);
    if (result.status === "failed") throw new Error(result.message);
    if (result.status === "target_moved") {
      if (unread) dropRuntimeWait(db, order.repo, head);
      continue;
    }
    if (result.targetHead !== head) {
      throw new Error(`${target} is at ${result.targetHead.slice(0, 7)}, not at the proved commit ${head.slice(0, 7)}`);
    }
    return { commit: head, homeCommit: factory.homeCommit };
  }
  throw new Error(`${targetName()} moved during each of ${RETRIES + 1} tries`);
}

/** Added plus deleted lines, where a binary file has none; null when Git cannot say, which stops no landing. */
function landedLines(worktree: string, base: string, head: string): number | null {
  try {
    const args = ["-C", worktree, "diff", "--numstat", "--no-ext-diff", "--no-textconv", base, head, "--"];
    return orderGit(args, { encoding: "utf8", maxBuffer: Infinity, stdio: ["ignore", "pipe", "pipe"] })
      .split("\n")
      .reduce((sum, row) => {
        const [added, deleted] = row.split("\t");
        return sum + (Number(added) || 0) + (Number(deleted) || 0);
      }, 0);
  } catch {
    return null;
  }
}

/**
 * The landing of a merge that was killed between its fast-forward and its record of the merge (ADR 0089). It only says
 * what has already landed: the record must be of the order's newest attempt and branch, and its target must still exist
 * and hold the commit, whatever landed on it since.
 */
async function landedBefore(db: Db, { orderId, repo, branch, state }: Order) {
  const landing = defaultLanding(db, orderId);
  if (!landing || state === "cancelled" || landing.attemptId !== newestAttempt(db, orderId)) return undefined;
  if ((await wtDriver.resolve(repo, `refs/heads/${branch}`)) !== landing.commit) return undefined;
  const target = `refs/heads/${landing.target}`;
  // The owner may have renamed the target since, and `isAncestor` throws for a ref that is gone.
  if (!(await wtDriver.resolve(repo, target))) return undefined;
  return (await wtDriver.isAncestor(repo, landing.commit, target)) ? landing : undefined;
}

/** Deletes the order's branch if it is still at the commit that landed. */
function deleteLanded({ repo, branch }: Order, commit: string): boolean {
  try {
    orderGit(["-C", repo, "update-ref", "-d", `refs/heads/${branch}`, commit], { stdio: "pipe" });
    return true;
  } catch {
    return false;
  }
}

/**
 * Decides the wait that the ending merge of the order recorded and did not confirm, by what its target holds: `wt` can
 * fail after it moved the target. A dropped wait wakes what it refused meanwhile.
 */
async function settleOwnWait(db: Db, paths: StatePaths, orderId: string) {
  try {
    const { repo } = orderById(db, orderId);
    if (runtimeWait(db, repo)?.orderId !== orderId) return;
    if ((await settleRuntimeWait(db, repo)) !== "dropped") return;
    await wakeQueued(db, paths);
    await wakeUnhandled(db, paths, []);
  } catch (error) {
    // Left for the next reconcile.
    log(`runtime wait: ${(error as Error).message}`);
  }
}

export async function mergeRun(orderId: string, by: Merger): Promise<void> {
  const paths = pathsOfOrder(orderId);
  // Outside the `finally` below: a refused run leaves its merge row, so that the merge is started again once admitted.
  await assertRecordAdmitted(paths, { order: orderId });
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
    // A wake holds wake.lock too, so `churn say` needs this one to tell that a merge is running.
    unlocks.push(lock(join(paths.order(slug), "merge.lock")));
    // After the order's locks, which a wake of another order never holds together with this one.
    if (feature) unlocks.push(lock(repoLockPath(paths, `${repo}\0${feature.target}`)));
    setMergeChecking(db, orderId, process.pid);
    const waited = Math.floor((Date.now() - asked) / 1000);
    const order = orderById(db, orderId);
    log(`merge ${orderId} after waiting ${waited} s, asked by the ${by}`);
    if (order.state !== "merged") {
      // Before the current policy, which has no say over what has already landed.
      let landed: Awaited<ReturnType<typeof land>> | undefined = await landedBefore(db, order);
      let definition: FactoryDefinition | undefined;
      if (!landed) {
        // A merge that was in line when the project began to wait. The wait's own merge, started again, goes on.
        const wait = runtimeWait(db, repo);
        if (wait && (wait.orderId !== orderId || wait.landedAt !== null)) {
          const changed = mergeRefusal(db, orderId, by);
          if (changed) return log(`not merged: ${changed}`);
          throw new OwnerStepError(waitMessage(wait), {
            action: { kind: "fix" },
            next: `Run \`${UPDATE_STEP}\`, then \`churn merge ${orderId}\``,
          });
        }
        // The order may have changed since `churn merge` or the foreman asked. That is no failure of the merge.
        const current = (await loadFactory(order.repo)).definition;
        // Before the lane, whose removal blocks the order.
        const changed = mergeRefusal(db, orderId, by);
        if (changed) return log(`not merged: ${changed}`);
        definition = landingDefinition(order, current);
        const gate = hasOwnerGate(order, definition);
        const refusal = mergeRefusal(db, orderId, by, Boolean(reviewRole(definition)), { gate });
        if (refusal) return log(`not merged: ${refusal}`);
        landed = await land(db, paths, order, by, turn?.onStart);
      }
      if ("failure" in landed) {
        // Only `land` fails, and it ran with a definition.
        const { merge: { target }, limits } = definition!;
        const { failure } = landed;
        const what =
          failure.cause === "conflict"
            ? `conflict with ${feature?.target ?? target} in ${failure.files.join(", ")}`
            : failure.cause === "review"
              ? `the change needs a new review${failure.why ? `: ${failure.why}` : ""}`
              : `${failure.checks.map((check) => check.name).join(", ")} failed on ${failure.commit.slice(0, 7)}`;
        const foreman = foremanOrder(db, newestAttempt(db, orderId));
        if (!foreman) throw new Error(what);
        if (!recordMergeFailure(db, orderId, failure, limits.attempts)) {
          // The owner's reply starts the count again, so it is the step even after the owner's own merge.
          throw new OwnerStepError(what, {
            action: { kind: "fix" },
            next: `The repairs are used up: a reply allows more. Run \`churn say ${orderId} --text-file <file>\``,
          });
        }
        wakeDetached(paths, foreman);
        return log(`not merged, and the foreman is told: ${what}`);
      }
      setMerged(db, orderId, landed.commit, landed.homeCommit);
      log(`merged ${landed.commit}`);
      const wait = runtimeWait(db, repo);
      if (wait?.orderId === orderId && wait.commit === landed.commit) log(landedNotice(wait));
      // A locked order is woken too: its wake may have read "still waiting" just before the merge.
      await wakeReleased(db, paths);
      await askLeadAgain(db, paths, repo);
    }
    // A waiting project starts nothing, and its factory may not load.
    if (!feature && !runtimeWait(db, repo)) {
      // The count of landings never blocks an order.
      try {
        const commit = mergedCommit(db, orderId);
        if (commit) await afterLanding(db, paths, repo, commit);
      } catch (error) {
        log(`full checks: ${(error as Error).message}`);
      }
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
      // While the merge row still keeps a new merge of the order out.
      await settleOwnWait(db, paths, orderId);
    } finally {
      removeMerge(db, orderId, process.pid);
      superviseDelegated(db, paths);
      db.close();
      for (const unlock of unlocks.reverse()) unlock();
    }
  }
}
