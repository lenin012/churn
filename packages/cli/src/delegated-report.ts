// What the owner is told of delegated work, and what of a landed commit is proved (ADRs 0078 to 0080). Only reads.
import { execFileSync } from "node:child_process";
import type { CheckSpec, FactoryDefinition } from "@churn/contracts";
import { laneDefinition } from "@churn/definition";
import { definitionAt, eligibleFiles } from "./checks.ts";
import {
  countRetries, type Db, fileProof, grantOperations, grantRows, grantWork, hasPassingProof, isLanding, landedFacts,
  latestReview, milestoneRows, oneOrderFeature, operationById, packetRows, readSnapshot, requestEntries, requiredChecks,
  delegatedLandings, unverified,
} from "./db.ts";
import { claims, currentDraft } from "./delegated-hand-in.ts";
import { spendOf } from "./delegated-spend.ts";
import type { Criterion, Grant } from "./delegation.ts";
import { loadFactory } from "./start.ts";
import { currentState } from "./supervision-state.ts";
import { driverGrantState } from "./driver-grant.ts";
import { canonical } from "./project-home.ts";

/** The checks that were declared for a lane at a landed commit, or nothing when they cannot be read. */
export type ChecksOf = (commit: string, home: string | null, lane: string | null) => Record<string, CheckSpec> | undefined;

/** Reads them before the report, which cannot wait for them. */
export async function checksOfLandings(
  repo: string,
  landings: { commit: string; home: string | null }[],
): Promise<ChecksOf> {
  const found = new Map<string, FactoryDefinition>();
  for (const { commit, home } of landings) {
    try {
      found.set(`${commit}:${home}`, home === null
        ? await definitionAt(repo, commit)
        : (await loadFactory(repo, home, { wt: false })).definition);
    } catch {
      // What is not read proves nothing.
    }
  }
  return (commit, home, lane) => {
    const definition = found.get(`${commit}:${home}`);
    if (!definition || (lane !== null && !Object.hasOwn(definition.lanes ?? {}, lane))) return;
    const { checks, layeredChecks } = laneDefinition(definition, lane);
    if (layeredChecks?.enabled) return checks;
    // Without the switch a level means nothing, so what reads these finds one only where it counts.
    return Object.fromEntries(Object.entries(checks).map(([name, { level: _, ...spec }]) => [name, spec]));
  };
}

export interface Judged {
  criterion: string;
  status: "verified" | "reviewed, not proved" | "unverified";
  reason?: string;
}

const collapse = (text: string) => text.replace(/\s+/g, " ").trim();

const isFile = (repo: string, commit: string, path: string) => {
  try {
    const type = execFileSync("git", ["-C", repo, "cat-file", "-t", `${commit}:${path}`], {
      encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
    });
    return type.trim() === "blob";
  } catch {
    return false;
  }
};

/** Why a criterion is not proved. What the factory's checks do not tell stays `unknown`, whatever lands next. */
type Gap = string | { unknown: string };

/**
 * Why the test files are not proved to have run on the landed commit. Every required check must have passed on exactly
 * that commit, and each file must have been taken: by the `runFiles` glob of one of them, or in a run of a declared
 * check on that file.
 */
function unproved(db: Db, repo: string, orderId: string, files: string[], checksOf: ChecksOf): Gap | undefined {
  const { commit, home, lane } = landedFacts(db, orderId)!;
  const declared = checksOf(commit!, home, lane);
  if (!declared) return { unknown: "the checks of the landed commit cannot be read" };
  const full = home !== null || lane !== null || isLanding(db, orderId) || Boolean(oneOrderFeature(db, orderId)) ||
    Object.values(declared).some((check) => check.workerDefault === false || check.runFiles || check.level);
  const named = requiredChecks(db, orderId);
  const passed = (name: string, proof: string, command: string | undefined) =>
    hasPassingProof(db, orderId, proof, commit!, full ? "merge" : undefined,
      home === null ? undefined : { commit: home, command: command! });
  const required = [...new Set([...(full ? Object.keys(declared) : []), ...named])]
    // A project home drops a check that it no longer declares.
    .filter((name) => home === null || Object.hasOwn(declared, name))
    // An ordinary merge of layered checks runs no whole `full` one, so it answers only where a merge did run it.
    .filter((name) => declared[name]?.level !== "full" || passed(name, name, declared[name]!.run));
  /** Whether a merge ran this file alone, also for a `full` check that is not required. */
  const ranAlone = (file: string) =>
    Object.entries(declared).some(([name, { runFiles }]) =>
      runFiles && passed(name, fileProof(name, file), runFiles.run));
  if (!required.length && !files.some(ranAlone)) return { unknown: "no check is required of it" };
  const failed = required.find((name) => !passed(name, name, declared[name]?.run));
  if (failed !== undefined) return `check ${failed} has no passed proof on the landed commit`;
  for (const file of files) {
    if (!isFile(repo, commit!, file)) return `${file} is not a file at the landed commit`;
    const ran = ranAlone(file) || required.some((name) => {
      const runFiles = declared[name]?.runFiles;
      return runFiles && eligibleFiles(repo, commit!, runFiles.files).has(file);
    });
    if (!ran) return { unknown: `no passed check is known to run ${file}` };
  }
}

/** Each approved criterion on the commit that a work order landed, and those that lack their automated proof. */
export function judgeOrder(db: Db, grant: Grant, orderId: string, checksOf: ChecksOf) {
  const { requestId } = landedFacts(db, orderId)!;
  const draft = requestId === null
    ? undefined
    : currentDraft(requestEntries(db, requestId));
  const results = draft ? claims(draft).results : [];
  const lacking: Criterion[] = [];
  const unknown: Criterion[] = [];
  const criteria = grant.criteria.map((criterion): Judged => {
    const unmet = (reason: string): Judged => ({ criterion: criterion.id, status: "unverified", reason });
    if (criterion.evidence === "visual") return unmet("no visual or interaction evidence");
    const proofs = results
      .filter(({ text }) => collapse(text) === collapse(criterion.text))
      .flatMap((result) => result.proofs);
    if (!proofs.length) return unmet("its outcome is not in the handed-in draft");
    if (criterion.check === "inspect" && proofs.every(({ check }) => check === "inspect")) {
      const feature = oneOrderFeature(db, orderId);
      const reviewed = feature
        ? !unverified(db, orderId, feature.verifier)
        : latestReview(db, orderId)?.outcome === "approve";
      return reviewed ? { criterion: criterion.id, status: "reviewed, not proved" } : unmet("no review approves it");
    }
    const reason = proofs.every(({ check }) => check === "test")
      ? unproved(db, grant.repo, orderId, proofs.map(({ where }) => where), checksOf)
      : { unknown: "its proof is not a test" };
    if (!reason) return { criterion: criterion.id, status: "verified" };
    lacking.push(criterion);
    if (typeof reason === "string") return unmet(reason);
    unknown.push(criterion);
    return unmet(reason.unknown);
  });
  return { criteria, lacking, unknown };
}

/**
 * The first criterion whose proof a follow-up could still give, once nothing else of the grant is unfinished, also
 * nothing that the owner took back. One that any landing verifies, or leaves unknown, needs none.
 */
export async function repairableCriterion(db: Db, grant: Grant): Promise<Criterion | undefined> {
  const work = grantWork(db, grant.grantId);
  if (work.some(({ status }) => !["merged", "cancelled", "handed_in", "discarded"].includes(status!))) return;
  const checksOf = await checksOfLandings(grant.repo, delegatedLandings(db).filter(({ repo }) => repo === grant.repo));
  const judged = work.filter(({ status }) => status === "merged")
    .map(({ subject }) => judgeOrder(db, grant, subject, checksOf));
  const settled = ({ id }: Criterion) => judged.some(({ criteria, unknown }) =>
    unknown.some((criterion) => criterion.id === id) ||
    criteria.some(({ criterion, status }) => criterion === id && status === "verified"));
  return judged.flatMap(({ lacking }) => lacking).find((criterion) => !settled(criterion));
}

/** The id of the one follow-up that supervision may submit under a grant. */
export const followUpId = (grantId: string) => `followup:${grantId}`;

export type Result = "landed and verified" | "landed, with unverified criteria" | "not landed" | "cancelled" | "stalled";

interface Work {
  subject: string;
  result: Result;
  commit?: string;
  criteria?: Judged[];
  followUp?: string;
  recommendation?: string;
}

/** The best that any landed order shows of each criterion. */
function overall(grant: Grant, works: Work[]): Result {
  if (works.some(({ result }) => result === "stalled")) return "stalled";
  if (works.some(({ result }) => result === "not landed") || !works.length) return "not landed";
  const landed = works.filter(({ criteria }) => criteria);
  if (!landed.length) return "cancelled";
  const verified = grant.criteria.every(({ id }) =>
    landed.some(({ criteria }) => criteria!.some((judged) => judged.criterion === id && judged.status === "verified")));
  return verified ? "landed and verified" : "landed, with unverified criteria";
}

/** A grant's work: each work order, and each request that has made none yet. */
function resultsOf(db: Db, grant: Grant, checksOf: ChecksOf, now: Date): Work[] {
  return grantWork(db, grant.grantId).flatMap(({ subject, kind, status }): Work[] => {
    if (kind === "request" && status === "handed_in") return [];
    if (kind === "request" && status === "discarded") return [{ subject, result: "cancelled" }];
    const facts = kind === "order" ? landedFacts(db, subject) : undefined;
    if (facts?.state === "cancelled") return [{ subject, result: "cancelled" }];
    if (facts?.state === "merged" && facts.commit !== null) {
      const { criteria, lacking } = judgeOrder(db, grant, subject, checksOf);
      const result: Result = criteria.every(({ status }) => status === "verified")
        ? "landed and verified"
        : "landed, with unverified criteria";
      const first = operationById(db, grant.repo, followUpId(grant.grantId));
      return [{
        subject, result, commit: facts.commit, criteria,
        ...(!lacking.length ? {} : first
          ? { followUp: first.target }
          : { recommendation: "The owner decides whether the missing proof is wanted." }),
      }];
    }
    const stalled = currentState(db, subject, now)?.state === "stalled";
    return [{ subject, result: stalled ? "stalled" : "not landed" }];
  });
}

/** The operations of a grant, each answer with its options, its choice and its justification, and no other text. */
function operationsOf(db: Db, grantId: string) {
  return grantOperations(db, grantId).map(({ result, ...operation }) => {
    // An owner's result is the whole grant, which the report gives already.
    const shown = operation.actor === "owner" && operation.outcome === "committed"
      ? { state: result.state, version: result.version }
      : result;
    const entry = operation.outcome === "committed" && operation.actor !== "owner"
      ? requestEntries(db, operation.target)
        .map(({ delegated }) => delegated as any)
        .find((delegated) => delegated?.operationId === operation.id)
      : undefined;
    return {
      ...operation,
      result: shown,
      ...(entry?.justification === undefined ? {} : { justification: entry.justification }),
      ...(entry?.questions
        ? { answers: entry.questions.map(({ options, chosen }: any) => ({ options, chosen })) }
        : {}),
    };
  });
}

function report(db: Db, grant: Grant, checksOf: ChecksOf, now: Date) {
  const { grantId, level, outcome, criteria, scope, actions, choices, limits, expiresAt, version } = grant;
  const ended = (grant.state === "active" || grant.state === "paused") && expiresAt <= now.toISOString();
  const work = grantWork(db, grantId);
  const money = spendOf(db, grantId);
  const results = level === "outcome" ? resultsOf(db, grant, checksOf, now) : [];
  return {
    grantId, repo: grant.repo, level, version, outcome, criteria, scope, actions, choices, limits, expiresAt,
    state: ended ? "expired" : grant.state,
    ceiling: money.ceiling === null ? null : money,
    inFlight: work
      .filter(({ releasedAt, status }) =>
        releasedAt === null && !["merged", "cancelled", "handed_in", "discarded"].includes(status!))
      .map(({ subject, kind, state, since, due }) => ({ subject, kind, state, since, due })),
    retries: work.map(({ subject }) => {
      const used = countRetries(db, subject, grantId);
      return { subject, used, left: Math.max(0, limits.retries - used) };
    }),
    operations: operationsOf(db, grantId),
    packets: packetRows(db, grant.repo)
      .filter((packet) => packet.grantId === grantId && packet.state === "open")
      .map(({ id, subjectId, stateKey, body }) => ({ id, subject: subjectId, stateKey, body })),
    milestones: milestoneRows(db, grantId),
    work: results,
    result: level === "outcome" ? overall(grant, results) : null,
  };
}

/** Every grant of the repository, from one state of the database. */
export function delegatedReport(db: Db, repo: string, now = new Date(), checksOf: ChecksOf = () => undefined,
  excluded: ReadonlySet<string> = new Set()) {
  const read = () => ({
    grants: grantRows(db).filter((grant) => grant.repo === repo && !excluded.has(grant.grantId)).map((grant) => report(db, grant, checksOf, now)),
  });
  return db.isTransaction ? read() : readSnapshot(db, read);
}

/** The driver's committed actions, without their inputs or other result text. */
export function driverGrantReport(db: Db, repo: string, now = new Date()) {
  const read = () => grantRows(db)
    .filter((grant) => grant.route.startsWith("driver:") && canonical(grant.repo) === canonical(repo))
    .map((grant) => ({
      grantId: grant.grantId, expiresAt: grant.expiresAt, state: driverGrantState(grant, now),
      operations: grantOperations(db, grant.grantId).flatMap<{ id: string; action: string; request?: string;
        orders?: string[]; order?: string; task?: number }>(({ id, actor, action, target, outcome, result }) => {
        if (actor !== "driver" || outcome !== "committed") return [];
        if (action === "answer") return [{ id, action, request: target }];
        if (action === "hand_in") return [{ id, action, request: target,
          orders: Array.isArray(result?.orders) ? result.orders.flatMap((item: any) =>
            typeof item?.order === "string" ? [item.order] : []) : [] }];
        if (action === "retire_task") return [{ id, action, order: target,
          ...(typeof result?.task === "number" ? { task: result.task } : {}) }];
        if (["reply", "hold", "release"].includes(action)) return [{ id, action, order: target }];
        return [];
      }),
    }));
  return db.isTransaction ? read() : readSnapshot(db, read);
}
