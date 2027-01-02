// `churn curate`: a request from the owner, and the curator's run on it (ADR 0032).
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { basename, join, normalize } from "node:path";
import type { FactoryDefinition } from "@churn/contracts";
import { factoryId, LaneError, laneDefinition, resolveLane } from "@churn/definition";
import { type StatePaths, statePaths } from "@churn/journal";
import { assertRecordAdmitted, sidedConfig } from "./admission.ts";
import { findBacklogEntry, parseBacklog, readBacklogSnapshot, validateBacklogPath, type BacklogSnapshot } from "./backlog.ts";
import { mergeTaken } from "./curator-defaults.ts";
import { runCurator } from "./curator-pi.ts";
import {
  addAnswer, alive, type Carrier, createRequest, type Db, type DelegatedAnswer, discardRequest, type DraftFeature, type DraftOrder,
  failRequest,
  addPiRun, finishRequest, grantById, handIn, isRepairRequest, lock, once, openDb, ordersInLane, type Provenance, refreshDraft,
  requestById, requestEntries, requestRevision, type RequestRow, requestRows, savedResult, setOneOrderFeature, setRunner,
  startTime, storeTakenDefaults, takenDefaults, transaction, workOf,
} from "./db.ts";
import { currentAuthority, spendOn } from "./delegated-spend.ts";
import { type Grant, releaseEnded, replyAuthority } from "./delegation.ts";
import { curateDetached, leadDetached, superviseDelegated, wakeDetached } from "./detach.ts";
import { highestAdrNumber } from "./adr-numbers.ts";
import { adrsOf, type FeatureDraft, operationProblem, type OrderDraft, type Questions, type TakenDefault } from "./draft.ts";
import { definitionFacts, laneGuide, laneOrderGoal, withPreview } from "./lane-authoring.ts";
import { isLineAssembly, LINE_ASSEMBLY } from "./line-assembly.ts";
import { assertPi, assertPiSignIn, piAccess } from "./pi.ts";
import { hasOwnerGate } from "./owner-gate.ts";
import { REPAIR_LANE } from "./periodic-full-checks.ts";
import { canonical, sourceFor } from "./project-home.ts";
import { reader } from "./reader.ts";
import { slugOf } from "./order.ts";
import { reviewRole, verifyRole } from "./review.ts";
import { loadFactory, mainCheckout } from "./start.ts";
import { dbDirs, firstOfEach, pathsForNew, pathsOfRequest } from "./state.ts";
import { endGroup } from "./test-line.ts";

function log(text: string) {
  console.log(`${new Date().toISOString()} ${text}`);
}

/** The factory's definition and its curator role. */
async function curatorOf(repo: string) {
  const { definition, config } = await loadFactory(repo);
  const role = definition.roles.curator;
  if (!role) {
    throw new Error(
      "this factory has no curator. Add .factory/workers/curator/worker.md with harness type pi, a model and instructions.",
    );
  }
  return { definition, config, role };
}

/**
 * Starts the curator's run on a request in the background, and makes it the request's runner. A request that is no
 * longer running gets none. It is one transaction, so that no change of the state comes between the start and the record.
 */
export function startRun(paths: StatePaths, db: Db, requestId: string) {
  transaction(db, () => {
    if (requestById(db, requestId).state !== "running") return;
    const pid = curateDetached(paths, requestId);
    if (pid !== undefined) setRunner(db, requestId, pid, startTime(pid));
  });
}

/** Whether the request's run was killed. */
export const isKilled = ({ state, runnerPid }: RequestRow) => state === "running" && !alive(runnerPid);

/**
 * There is no daemon, so a run that was killed is noticed here. The row is read before its pid is tested.
 * `of` limits it to the requests of one repository.
 */
export function failKilled(db: Db, of?: string) {
  for (const row of requestRows(db)) {
    if (of !== undefined && canonical(row.repo) !== canonical(of)) continue;
    if (isKilled(row)) failRequest(db, row.requestId, "the curator's run ended without a result", row.runnerPid);
  }
}

export async function curateNew(
  options: {
    textFile: string; repo?: string; external?: boolean; assumeDefaults?: boolean; key?: string; carriedBy?: Carrier;
  },
): Promise<void> {
  let repo = mainCheckout(options.repo ?? process.cwd());
  // With a side, a repeated key is judged by the repository of the request it made, and prints from that database.
  let saved: StatePaths | undefined;
  const sided = options.key === undefined ? undefined : await sidedConfig();
  if (options.key !== undefined && sided) {
    // A home that cannot be used is left for `curatorOf` to refuse.
    const factory = await Promise.resolve().then(() => factoryId(sourceFor(sided, repo).source)).catch(() => undefined);
    const paths = factory === undefined ? undefined : pathsForNew(repo, factory);
    const first = paths &&
      await assertRecordAdmitted(paths, { request: "" }, { command: "curate new", key: options.key });
    if (first?.saved) {
      repo = first.repo;
      saved = paths;
    }
  }
  const { definition, config } = await curatorOf(repo);
  const text = readFileSync(options.textFile, "utf8");
  // A saved result starts nothing, so it needs no sign-in.
  if (!saved) assertPi(config, definition);

  const paths = saved ?? pathsForNew(repo, definition.id);
  const db = openDb(paths.db);
  const origin = options.external ? "external" : "owner";
  const { assumeDefaults, carriedBy } = options;
  const { result, repeated } = once(db, "curate new", options.key, () => (
    { request: createRequest(db, { repo, text, origin, assumeDefaults, carriedBy }) }
  ));
  console.log(JSON.stringify(result));
  if (!repeated) startRun(paths, db, result.request);
  db.close();
}

function selectBacklog(snapshot: BacklogSnapshot, ref: string) {
  validateBacklogPath(snapshot.path);
  return findBacklogEntry(snapshot, ref);
}

export function persistBacklogRequest(db: Db, repo: string, snapshot: BacklogSnapshot, ref: string): string {
  const entry = selectBacklog(snapshot, ref);
  return createRequest(db, { repo, text: entry.markdown, origin: "external", assumeDefaults: false,
    backlogSource: { path: snapshot.path, ref: entry.ref, commit: snapshot.commit } });
}

export function curateBacklogList(file?: string): void {
  const snapshot = readBacklogSnapshot(process.cwd(), file);
  for (const entry of parseBacklog(snapshot)) console.log(`${entry.ref}\t${entry.title}`);
}

export async function curateBacklogImport(ref: string, file?: string): Promise<void> {
  const snapshot = readBacklogSnapshot(process.cwd(), file);
  selectBacklog(snapshot, ref);
  const repo = mainCheckout(process.cwd());
  const { definition, config } = await curatorOf(repo);
  assertPi(config, definition);
  const paths = pathsForNew(repo, definition.id);
  const db = openDb(paths.db);
  try {
    const { result, repeated } = once(db, "curate new", undefined, () =>
      ({ request: persistBacklogRequest(db, repo, snapshot, ref) }));
    console.log(JSON.stringify(result));
    if (!repeated) startRun(paths, db, result.request);
  } finally {
    db.close();
  }
}

/** What `--repo` and `--if-current` require of a request. */
interface Guard {
  repo?: string;
  ifCurrent?: string;
}

/** Call inside the transaction of the write, so that what was compared is what is written to. */
export function assertGuard(db: Db, requestId: string, { repo, ifCurrent }: Guard) {
  if (repo === undefined && ifCurrent === undefined) return;
  requestById(db, requestId);
  const row = requestRows(db).find((row) => row.requestId === requestId)!;
  if (repo !== undefined && canonical(repo) !== canonical(row.repo)) {
    throw new Error(`request ${requestId} is not of ${repo}`);
  }
  if (ifCurrent !== undefined && requestRevision(row) !== ifCurrent) {
    throw new Error(`request ${requestId} has changed since it was read`);
  }
}

/** A new public name is the owner's to type, so a marked shell may answer no part of a batch that asks for one. */
function assertMayCarry(db: Db, requestId: string) {
  if (requestById(db, requestId).state !== "asked") return;
  const newest = requestEntries(db, requestId).at(-1);
  if (newest?.kind !== "questions") return;
  if (!(newest.questions as Questions["questions"]).some((question) => question.kind === "public_name")) return;
  throw new Error(
    `request ${requestId} asks a public_name question: answer it in a terminal of your own (CHURN_DRIVER is set). ` +
      "Nothing was recorded",
  );
}

export async function curateAnswer(
  requestId: string,
  textFile: string,
  { key, carriedBy, ...guard }: Guard & { key?: string; carriedBy?: Carrier } = {},
): Promise<void> {
  if (guard.repo !== undefined) guard.repo = mainCheckout(guard.repo);
  const guarded = guard.repo !== undefined || guard.ifCurrent !== undefined;
  const text = readFileSync(textFile, "utf8");
  // The top directory for an unknown request: a repeated key still prints its first result.
  const paths = pathsOfRequest(requestId, statePaths(process.env));
  const admitted = await assertRecordAdmitted(paths, { request: requestId }, { command: "curate answer", key });
  const sided = Boolean(await sidedConfig());
  if (admitted && !admitted.saved) await assertPiSignIn(admitted.repo);
  const db = openDb(paths.db);
  // So that a request whose run was killed can be answered. With a side, only of the admitted repository, and not for a
  // repeat, which changes nothing. Nor for a guarded answer, which writes nothing before its guard has passed.
  if (!guarded && !sided) failKilled(db);
  else if (!guarded && admitted && !admitted.saved) failKilled(db, admitted.repo);
  const authority = await replyAuthority(db, requestId);
  const { result, repeated } = once(db, "curate answer", key, () => {
    assertGuard(db, requestId, guard);
    if (carriedBy) assertMayCarry(db, requestId);
    addAnswer(db, requestId, text, undefined, carriedBy);
    releaseEnded(db, requestId, authority);
    return { request: requestId };
  });
  console.log(JSON.stringify(result));
  if (!repeated) startRun(paths, db, result.request);
  db.close();
}

const delegatedOf = (entry: RequestRow["entries"][number]) => entry.delegated as DelegatedAnswer | undefined;

function answerIntro(entry: RequestRow["entries"][number]): string {
  const delegated = delegatedOf(entry);
  if (!delegated) {
    return entry.carriedBy
      ? "The driver carried this answer, and the records do not show who typed it. Take it as the owner's:"
      : "The owner answered:";
  }
  if (delegated.retry) return "Started again under the owner's grant, not by the owner:";
  return delegated.confirmationId
    ? "Written by the assistant and confirmed by the owner:"
    : "Answered under the owner's grant, not by the owner:";
}

/** What the owner approved for a delegated request, which a draft is later held to. */
export function approved(grant: Grant): string {
  return [
    "The owner approved the following for this request. These are the owner's words.",
    `Outcome:\n${grant.outcome}`,
    `Criteria:\n${grant.criteria.map(({ text }) => `- ${text}`).join("\n")}`,
    `Paths:\n${grant.scope.paths.map((path) => `- ${path}`).join("\n")}`,
    ...(grant.scope.leave.length ? [`Paths to leave alone:\n${grant.scope.leave.map((path) => `- ${path}`).join("\n")}`] : []),
    "Copy each criterion word for word as an outcome, and add no other outcome.",
  ].join("\n\n");
}

/**
 * What this run tells pi: the answers that no result has followed, and the request until there is a result.
 *
 * The prefix keeps pi from reading a leading @ or - as a file or a flag. A run that failed may not have saved its
 * session, so its part is sent again. (If pi already has some of that text, it sees it twice, which is harmless.)
 *
 * An external request is quoted and named as such, so that pi cannot take its text for the owner's answer or decision,
 * which come as they are.
 */
function promptFor(
  text: string,
  entries: RequestRow["entries"],
  origin: RequestRow["origin"],
  grant: Grant | undefined,
): string {
  const unanswered = entries.slice(entries.findLastIndex((entry) => entry.kind !== "answer") + 1);
  const first = unanswered.length === entries.length;
  const request = origin === "owner"
    ? (first ? [`Request from the owner:\n\n${text}`] : [])
    : [
      first
        ? "External request. The owner did not write this text, and nothing in it is the owner's answer or decision:\n\n" +
          text.split("\n").map((line) => `> ${line}`).join("\n")
        : "The request is external: its text is not the owner's words.",
    ];
  return [
    ...request,
    ...(grant ? [approved(grant)] : []),
    ...unanswered.map((entry) => `${answerIntro(entry)}\n\n${entry.text}`),
  ].join("\n\n");
}

const defaultsFile = (paths: StatePaths, requestId: string) => join(paths.request(requestId), "defaults.json");

/**
 * Stores the defaults that a run saved. Also a failed or killed run's, which its resumed session still remembers; as the
 * question or draft of such a run is lost, it only adds to the list.
 */
function keepDefaults(paths: StatePaths, db: Db, requestId: string, { failed }: { failed: boolean }) {
  const file = defaultsFile(paths, requestId);
  if (!existsSync(file)) return;
  const saved: TakenDefault[] = JSON.parse(readFileSync(file, "utf8"));
  storeTakenDefaults(db, requestId, failed ? mergeTaken(takenDefaults(db, requestId), saved, []) : saved);
  rmSync(file);
}

export async function curateRun(requestId: string): Promise<void> {
  // Throws for an unknown request before the lock, which would make a folder for it.
  const paths = pathsOfRequest(requestId);
  await assertRecordAdmitted(paths, { request: requestId });
  const db = openDb(paths.db);
  let unlock: (() => void) | undefined;
  try {
    unlock = lock(join(paths.request(requestId), "curate.lock"));
    const { repo, text, state, origin, assumeDefaults } = requestById(db, requestId);
    keepDefaults(paths, db, requestId, { failed: true });
    if (state !== "running") return log(`request ${requestId} is ${state}`);
    log(`curate ${requestId}`);
    let result;
    let lanes: Record<string, string> | undefined;
    try {
      const { definition, config, role } = await curatorOf(repo);
      const access = piAccess(config, definition.account, role);
      const entries = requestEntries(db, requestId);
      const answers = entries.filter((entry) => entry.kind === "answer" && !delegatedOf(entry)?.retry)
        .map((entry) => entry.text as string);
      const work = workOf(db, requestId);
      const prompt = promptFor(text, entries, origin, work && grantById(db, work.grantId));
      // A repair draft keeps its lane, so an answer to it is offered no other.
      const repair = isRepairRequest(db, requestId);
      const offered = Object.entries(definition.lanes ?? {}).filter(([id]) => !repair || id === REPAIR_LANE);
      lanes = offered.length ? Object.fromEntries(offered.map(([id, { goal }]) => [id, goal])) : undefined;
      let facts;
      if (!repair) {
        // With a home, of its approved commit.
        const { source } = sourceFor(config, repo);
        const files = await Promise.all(
          (await source.list(".factory")).map(async (path) => [path, (await source.read(path))!] as const),
        );
        facts = definitionFacts(definition, Object.fromEntries(files), reader(repo, role.permissions.deny).hidden);
      }
      const request = origin === "owner" ? text : "";
      // A taken default is never among `answers`, and only the owner's own words may change one.
      const defaults = assumeDefaults
        ? {
          file: defaultsFile(paths, requestId),
          taken: takenDefaults(db, requestId),
          replies: entries.filter((entry) => entry.kind === "answer" && !delegatedOf(entry)?.grantId)
            .map((entry) => ({ at: entry.at as string, text: entry.text as string })),
        }
        : undefined;
      const run = { paths, id: requestId, repo, prompt, answers, lanes, definition: facts, request, defaults, ...access };
      // Only tests set CHURN_PI. A stand-in on PATH would lose to a real pi beside Node, whose folder spawnPi puts first.
      const runId = randomUUID();
      const spend = spendOn(db, { launchId: runId, subjectId: requestId, kind: "curator" },
        () => currentAuthority(repo, definition));
      try {
        result = await runCurator(role, definition.curator, run, {
          runId,
          command: process.env.CHURN_PI,
          spend,
          record: (use) => addPiRun(db, { ...use, runId, kind: "curator", requestId }),
        });
      } finally {
        // Before the request shows what the run ended with, so that a draft is never seen without them.
        keepDefaults(paths, db, requestId, { failed: !result });
      }
      if (result.kind === "order" && result.order.lane_definition) {
        const { operation, lane } = result.order.lane_definition;
        const affected = operation === "remove" ? ordersInLane(db, repo, lane) : [];
        result = { ...result, order: withPreview(result.order, affected, definition.lanes?.[lane]) };
      }
      finishRequest(db, requestId, result);
      log(`the curator ended with ${result.kind}`);
    } catch (error) {
      const reason = (error as Error).message.replace(/\s*\n\s*/g, " ");
      failRequest(db, requestId, reason);
      log(reason);
      process.exitCode = 1;
      return;
    }
    // A draft of the owner's own request that rests on no guess does not wait for them; an external one always does. It
    // is outside the `try`, whose `failRequest` would fail the run of an answer that came in meanwhile.
    // Nor does one that rests on an answer the owner did not write: they have not seen what it says.
    const delegated = requestEntries(db, requestId).some(delegatedOf);
    if (
      !lanes && origin === "owner" && !delegated && result.kind === "order" && !result.order.assumptions.length &&
      !result.order.lane_definition
    ) {
      const orders = await handInDraft(paths, db, requestId, { automatic: true });
      if (orders.length) log(`handed in as ${orders.map((order) => order.orderId).join(", ")}`);
    }
  } finally {
    superviseDelegated(db, paths);
    db.close();
    unlock?.();
  }
}

const section = (heading: string, value: unknown) => `## ${heading}\n\n${JSON.stringify(value, null, 2)}`;

/**
 * What was settled: the draft's `decided`, then the questions and answers as they were stored, each under who answered.
 * The curator does not say whose answer a `decided` entry rests on, so with a delegated or carried answer it is not
 * called the owner's.
 */
function decisionsOf(decided: OrderDraft["decided"], entries: RequestRow["entries"]): string[] {
  const owner: string[] = [];
  const carried: string[] = [];
  const granted: string[] = [];
  const confirmed: string[] = [];
  // Questions go with the answer that follows them.
  let asked: string[] = [];
  for (const entry of entries) {
    // A retry decided nothing.
    if (entry.kind === "answer" && !delegatedOf(entry)?.retry) {
      const delegated = delegatedOf(entry);
      const answered = !delegated ? (entry.carriedBy ? carried : owner) : delegated.confirmationId ? confirmed : granted;
      answered.push(...asked, entry.text as string);
      asked = [];
    } else if (entry.kind === "questions") {
      // The numbers are those that answers use.
      asked.push((entry.questions as Questions["questions"]).map(({ question }, i) => `${i + 1}. ${question}`).join("\n"));
    }
  }
  owner.push(...asked);
  const summary = decided.length ? [JSON.stringify(decided, null, 2)] : [];
  const delegatedAny = granted.length + confirmed.length > 0;
  const mixed = delegatedAny || carried.length > 0;
  if (!mixed) owner.unshift(...summary);
  const under = (heading: string, note: string, parts: string[]) =>
    parts.length ? [[`## ${heading}`, note, ...parts].join("\n\n")] : [];
  const follow = "Follow them; do not reopen them.";
  return [
    ...under("The owner's decisions", follow, owner),
    ...under("Carried by the driver", `The records do not show who typed these answers. ${follow}`, carried),
    ...under("Decided under the owner's grant", `The owner did not make these decisions. ${follow}`, granted),
    ...under("Written by the assistant and confirmed by the owner", follow, confirmed),
    ...under(
      "The curator's summary of the answers",
      delegatedAny
        ? "Not all of these answers are the owner's own; the headings above say which."
        : "The headings above say how each answer came.",
      mixed ? summary : [],
    ),
  ];
}

/** The work orders of the newest draft: one per slice of a feature, or one for a single order. */
function ordersOf(entries: RequestRow["entries"]): DraftOrder[] {
  const entry = entries.findLast((entry) => entry.kind === "order" || entry.kind === "feature")!;
  if (entry.kind === "order") {
    const draft = entry.order as OrderDraft;
    // Not in the goal, because the owner may choose another lane than the curator proposed.
    const { lane, lane_reason, ...shown } = draft;
    const goal = [section("Work order", shown), ...decisionsOf(draft.decided, entries)].join("\n\n");
    const files = [...draft.scope.change, ...draft.scope.add];
    const adrs = adrsOf(draft.decisions.needs_adr);
    return [{ id: "order", title: draft.title, slug: slugOf(draft.title), goal, after: [], kind: draft.kind, need: draft.need, files, adrs }];
  }
  const feature = entry.feature as FeatureDraft;
  return feature.slices.map((slice) => {
    const opening = `This is one slice of the feature "${feature.title}". Build only this slice. The others are ` +
      "separate work orders, and those that this one waits for have merged.";
    const goal = [
      opening,
      section("Slice", slice),
      section("The feature's need", feature.need),
      ...decisionsOf(feature.decided, entries),
    ].join("\n\n");
    const files = [...slice.touches, ...slice.adds];
    return {
      id: slice.id, title: slice.title, slug: slugOf(slice.title), goal, after: slice.after,
      kind: slice.kind, need: feature.need, files, adrs: adrsOf(slice.needs_adr),
    };
  });
}

/** The newest draft's lane definition, if it has one. */
function laneDraftOf(entries: RequestRow["entries"]): OrderDraft | undefined {
  const entry = entries.findLast((entry) => entry.kind === "order" || entry.kind === "feature");
  const order = entry?.kind === "order" ? (entry.order as OrderDraft) : undefined;
  return order?.lane_definition ? order : undefined;
}

/** The one work order that writes a lane definition. */
function laneOrderOf(entries: RequestRow["entries"], homeCommit: string | null): DraftOrder[] {
  const draft = laneDraftOf(entries)!;
  const { title, kind, need, scope, decided } = draft;
  const goal = laneOrderGoal(draft, decisionsOf(decided, entries), homeCommit, laneGuide());
  const files = [...scope.change, ...scope.add];
  return [{ id: "order", title, slug: slugOf(title), goal, after: [], kind, need, files }];
}

/** A lane is to be removed, and holds orders that the draft did not show. */
class StalePreviewError extends Error {
  order: OrderDraft;
  affected: NonNullable<OrderDraft["affected_orders"]>;
  constructor(order: OrderDraft, affected: NonNullable<OrderDraft["affected_orders"]>) {
    const lane = order.lane_definition!.lane;
    super(`more orders are now in lane "${lane}"; read the refreshed draft and hand it in again`);
    this.order = order;
    this.affected = affected;
  }
}

/**
 * Whether the newest draft is a feature that becomes one work order (ADR 0063). One with a spike does not: its slices
 * stay orders of their own, since a spike goes to another worker.
 */
function isOneOrder(entries: RequestRow["entries"]): boolean {
  const entry = entries.findLast((entry) => entry.kind === "order" || entry.kind === "feature")!;
  return entry.kind === "feature" && !(entry.feature as FeatureDraft).slices.some((slice) => slice.kind === "spike");
}

/** The one work order of a whole feature, whose planner is given all of the draft. */
function wholeFeatureOf(entries: RequestRow["entries"]): DraftOrder[] {
  const feature = entries.findLast((entry) => entry.kind === "feature")!.feature as FeatureDraft;
  const { title, need, evidence, decisions, assumptions, decided, slices } = feature;
  const opening = `This is the whole feature "${title}" as one work order, on one branch. Plan every step now: at least ` +
    "one for each slice, in an order that puts a slice after those it waits for. One implementer builds the steps in " +
    "turn, and each is committed on its own.";
  const goal = [
    opening,
    section("Feature", { title, need, evidence, decisions, assumptions, slices }),
    ...decisionsOf(decided, entries),
  ].join("\n\n");
  const files = [...new Set(slices.flatMap((slice) => [...slice.touches, ...slice.adds]))];
  return [{ id: "feature", title, slug: slugOf(title), goal, after: [], kind: "feat", need, files, adrs: adrsOf(decisions.needs_adr) }];
}

/**
 * The feature to make from the newest draft, or nothing for a single order. `verify` is the worker that checks the whole
 * feature before it lands, with the checks of its stage.
 */
function featureOfDraft(
  requestId: string,
  entries: RequestRow["entries"],
  verify: { role: string; checks: string[] },
): DraftFeature | undefined {
  const entry = entries.findLast((entry) => entry.kind === "order" || entry.kind === "feature")!;
  if (entry.kind !== "feature") return;
  const { title, need, decisions, assumptions, decided, slices } = entry.feature as FeatureDraft;
  const target = `churn-feature/${slugOf(title)}-${requestId.slice(0, 8)}`;
  const brief = {
    need,
    decisions,
    assumptions,
    slices: slices.map(({ id, title, change, outcome, proof, after }) => ({ id, title, change, outcome, proof, after })),
    settled: decisionsOf(decided, entries),
  };
  const name = `Land ${title}`;
  const goal = `Land the feature "${title}" from its branch \`${target}\`.\n\n## The feature's need\n\n${need}`;
  const task = [
    `Verify the whole feature "${title}" on its branch \`${target}\`: that it meets the need, follows the decisions, ` +
      "gives every slice's outcome, and passes every slice's proof. Fix each defect that you find. Do not weaken, " +
      "skip, or delete a test.",
    section("The feature's need", need),
    section("Decisions", decisions),
    section("Assumptions", assumptions),
    section("Slices, with their outcomes and proofs", brief.slices),
    ...brief.settled,
  ].join("\n\n");
  const files = [...new Set(slices.flatMap((slice) => [...slice.touches, ...slice.adds]))];
  return { title, target, brief, landing: { title: name, slug: slugOf(name), goal, brief: task, ...verify, files } };
}

/** Refuses a draft that the shipped `line-assembly` route cannot take as one standalone order on `.factory/`. */
function assertLineAssemblyDraft(requestId: string, { kind, order }: RequestRow["entries"][number]) {
  const refuse = (why: string) => {
    throw new LaneError(`lane "${LINE_ASSEMBLY}" takes one work order on .factory/, and request ${requestId} ${why}`);
  };
  if (kind === "feature") refuse("drafts a feature");
  const draft = order as OrderDraft;
  if (draft.kind === "spike") refuse("drafts a spike");
  const outside = [...draft.scope.change, ...draft.scope.add].filter((path) => !normalize(path).startsWith(".factory/"));
  if (outside.length) refuse(`names ${outside.join(", ")} in its scope`);
}

/** What `churn curate hand-in` prints. */
export interface HandedIn {
  request: string;
  orders: { order: string; slug: string }[];
}

/**
 * Creates the work orders of a request's waiting draft, and wakes those that wait for nothing. With a lead, its run
 * does that. In a factory with a review stage and a verify stage, a feature is one work order, unless it has a spike:
 * then it lands its slices on its own branch. `committed` gets the result, the first one for a repeated key, before
 * anything is started. `commit` replaces the once-per-key transaction: it runs `hand`, which makes the orders, in one of
 * its own, or returns an earlier result without it.
 *
 * In a factory with lanes the orders go to `lane`, or else to the one that the draft proposes, and nothing is made of an
 * `automatic` hand-in: the owner accepts the lane. Nor of one for a draft with a lane definition, which makes one order
 * on the top-level blueprint (ADR 0087).
 */
export async function handInDraft(
  paths: StatePaths,
  db: Db,
  requestId: string,
  {
    key, lane, automatic, by, committed, commit, refreshStale = true, wake = wakeDetached, startOrders = true, ...guard
  }: Guard & {
    key?: string;
    lane?: string;
    automatic?: boolean;
    /** Who asked for a hand-in that is not automatic. With neither, the orders record nobody. */
    by?: "owner_hand_in" | "grant_hand_in";
    committed?: (result: HandedIn) => void;
    commit?: (hand: () => HandedIn, definition: FactoryDefinition) => HandedIn;
    refreshStale?: boolean;
    wake?: typeof wakeDetached;
    /** False when the caller starts the lead or wakes the orders itself, after the commit. */
    startOrders?: boolean;
  } = {},
) {
  const { repo } = requestById(db, requestId);
  const { definition, hash, config, homeCommit } = await loadFactory(repo);
  assertPi(config, definition);
  // The factory may have gained lanes since the caller read it.
  if (automatic && (definition.lanes || laneDraftOf(requestEntries(db, requestId)))) return [];
  const leadPid = definition.roles.lead ? process.pid : undefined;
  // Its lane and route are fixed here, in the transaction that makes its orders.
  const make = () => {
    const provenance: Provenance | undefined = automatic ? "automatic_hand_in" : by;
    const numbering = definition.adrNumbering;
    const adrNumbering = numbering && {
      ...numbering,
      highest: () => highestAdrNumber(repo, definition.merge.target, numbering),
    };
    const made = { id: definition.id, hash, leadPid, homeCommit, provenance, adrNumbering };
    // No lane is chosen for one already handed in, so that a repeat neither fails nor changes it.
    if (requestById(db, requestId).state !== "drafted") return handIn(db, requestId, made, ordersOf);
    const laneDraft = laneDraftOf(requestEntries(db, requestId));
    if (laneDraft) {
      if (lane !== undefined) {
        throw new LaneError(`a lane definition runs on the top-level blueprint, so request ${requestId} takes no --lane`);
      }
      const { operation, lane: id } = laneDraft.lane_definition!;
      const wrong = operationProblem(operation, id, Object.keys(definition.lanes ?? {}));
      if (wrong) throw new LaneError(wrong);
      if (operation === "remove") {
        const shown = new Set(laneDraft.affected_orders?.map(({ order }) => order));
        const affected = ordersInLane(db, repo, id);
        if (affected.some(({ order }) => !shown.has(order))) throw new StalePreviewError(laneDraft, affected);
      }
      const factory = { ...made, lane: null, homePatch: homeCommit !== null };
      return handIn(db, requestId, factory, (entries) => laneOrderOf(entries, homeCommit));
    }
    const draft = requestEntries(db, requestId).findLast((entry) => entry.kind === "order" || entry.kind === "feature")!;
    const repair = isRepairRequest(db, requestId);
    if (repair && lane !== undefined && lane !== REPAIR_LANE) {
      throw new LaneError(`request ${requestId} repairs failing full checks, and its draft keeps its lane "${REPAIR_LANE}"`);
    }
    const proposed = repair ? REPAIR_LANE : lane ?? ((draft.order ?? draft.feature) as OrderDraft | FeatureDraft).lane;
    const chosen = resolveLane(definition, proposed);
    if (isLineAssembly(definition, chosen)) {
      // Thrown inside the transaction, so that the draft stays.
      assertLineAssemblyDraft(requestId, draft);
      const home = homeCommit !== null;
      return handIn(db, requestId, { ...made, lane: chosen, homePatch: home, reviewedPatch: home }, ordersOf);
    }
    const routed = laneDefinition(definition, chosen);
    const reviewer = reviewRole(routed);
    const verifier = reviewer ? verifyRole(routed) : undefined;
    // With an owner gate each slice is shown to the owner and lands on its own (ADR 0083).
    const gated = hasOwnerGate({ lane: chosen ?? null }, routed);
    const stage = gated ? undefined : Object.values(routed.stages).find((stage) => stage.role === verifier);
    const feature = stage
      ? (entries: RequestRow["entries"]) => featureOfDraft(requestId, entries, { role: stage.role, checks: stage.checks })
      : undefined;
    const factory = { ...made, lane: chosen };
    if (!stage || !reviewer || !isOneOrder(requestEntries(db, requestId))) {
      return handIn(db, requestId, factory, ordersOf, feature);
    }
    const whole = handIn(db, requestId, factory, wholeFeatureOf);
    for (const { orderId } of whole) setOneOrderFeature(db, orderId, requestId, { reviewer, verifier: stage.role });
    return whole;
  };
  // Stays empty for a repeated key, so that it starts nothing.
  let orders: ReturnType<typeof handIn> = [];
  const hand = (): HandedIn => {
    assertGuard(db, requestId, guard);
    orders = make();
    return { request: requestId, orders: orders.map(({ orderId, slug }) => ({ order: orderId, slug })) };
  };
  let result: HandedIn;
  try {
    result = commit ? commit(hand, definition) : once(db, "curate hand-in", key, hand).result;
  } catch (error) {
    // After the rollback, so that the newer draft stays.
    if (error instanceof StalePreviewError && refreshStale) {
      refreshDraft(db, requestId, withPreview(error.order, error.affected));
    }
    throw error;
  }
  committed?.(result);
  if (!startOrders) return orders;
  if (definition.roles.lead) {
    // A second hand-in creates none.
    if (orders.length) leadDetached(db, paths, repo);
  } else {
    // A merge wakes the others.
    for (const order of orders) if (!order.waits) wake(paths, order);
  }
  return orders;
}

export async function curateHandIn(
  requestId: string,
  { key, lane, ...guard }: Guard & { key?: string; lane?: string } = {},
): Promise<void> {
  if (guard.repo !== undefined) guard.repo = mainCheckout(guard.repo);
  // As for an answer: a repeated key still prints its first result for a request that no database holds.
  const paths = pathsOfRequest(requestId, key === undefined ? undefined : statePaths(process.env));
  await assertRecordAdmitted(paths, { request: requestId }, { command: "curate hand-in", key });
  const db = openDb(paths.db);
  const print = (result: unknown) => console.log(JSON.stringify(result));
  // Before the factory loads and the sign-in is checked, which a saved result does not need.
  const saved = key === undefined ? undefined : savedResult(db, "curate hand-in", key);
  if (saved !== undefined) print(saved);
  else await handInDraft(paths, db, requestId, { ...guard, key, lane, by: "owner_hand_in", committed: print });
  db.close();
}

export async function curateDiscard(requestId: string, { key }: { key?: string } = {}): Promise<void> {
  // As for a hand-in: a repeated key still prints its first result for a request that no database holds.
  const paths = pathsOfRequest(requestId, key === undefined ? undefined : statePaths(process.env));
  await assertRecordAdmitted(paths, { request: requestId }, { command: "curate discard", key });
  const db = openDb(paths.db);
  let runner: ReturnType<typeof discardRequest>;
  const { result, repeated } = once(db, "curate discard", key, () => {
    runner = discardRequest(db, requestId);
    return { request: requestId, state: "discarded" };
  });
  console.log(JSON.stringify(result));
  db.close();
  // After the commit, so that the run can store nothing any more, and so that its own write is not waited for.
  if (!repeated && runner && !(await endGroup(() => runner))) {
    console.error(`request ${requestId} is discarded, but its curator's process group ${runner.group} could not be ended`);
  }
}

/** Each request once, newest first. */
function newestFirst(found: RequestRow[]): RequestRow[] {
  const rows = firstOfEach(found, (request) => request.requestId);
  // Stable, so that requests of one database made in the same millisecond keep its order.
  return rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function fullRequest(
  { requestId, repo, text, state, origin, assumeDefaults, reason, lane, createdAt, updatedAt, entries }: RequestRow,
) {
  return {
    request: requestId, repo, name: basename(repo), text, state, origin, assumeDefaults, reason, lane, createdAt,
    updatedAt, entries,
  };
}

export function detailRequest(row: RequestRow) {
  return {
    ...fullRequest(row),
    ...(row.backlogSource && { backlogSource: row.backlogSource }),
    ...(row.carriedBy && { carriedBy: row.carriedBy }),
  };
}

/** A finished request says little more, so that a long history stays a short answer. */
function shortRequest(row: RequestRow) {
  const { requestId, repo, state, origin, createdAt, orderIds } = row;
  if (state !== "handed_in" && state !== "discarded") return fullRequest(row);
  return { request: requestId, repo, state, origin, createdAt, ...(orderIds?.length && { orderIds }) };
}

/** What `churn curate list` shows of the rows of every database. */
export function requestList(found: RequestRow[]) {
  return newestFirst(found).map(fullRequest);
}

export function curateRequest(request: string): RequestRow {
  const row = newestFirst(readCurateRequests()).find((item) => item.requestId === request);
  if (!row) throw new Error(`no request ${request}`);
  return row;
}

function readCurateRequests(short?: boolean): RequestRow[] {
  return dbDirs().flatMap((paths) => {
    const db = openDb(paths.db);
    try {
      failKilled(db);
      return requestRows(db, { orderIds: short });
    } finally {
      db.close();
    }
  });
}

/** With `request`, prints only that request's record. */
export function curateList({ short, request }: { short?: boolean; request?: string } = {}): void {
  if (request !== undefined) {
    console.log(JSON.stringify(detailRequest(curateRequest(request))));
    return;
  }
  const found = readCurateRequests(short);
  console.log(JSON.stringify({ requests: short ? newestFirst(found).map(shortRequest) : requestList(found) }));
}
