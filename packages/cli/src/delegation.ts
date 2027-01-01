// Outcome grants, the project and session bounds that narrow them, and the gate of every delegated effect (ADR 0078).
import { randomUUID } from "node:crypto";
import { type Authority, authorityOf, digest, sidedConfig } from "./admission.ts";
import {
  boundGrants, confirmationById, countRetries, type Db, grantById, insertConfirmation, insertGrant, insertOperation,
  operationById, type OwnerStep, releaseWork, reviveIntents, type StoredOperation, targetOf, transaction,
  unfinishedWork, updateGrant, useConfirmation, workOf,
} from "./db.ts";
import { canonical } from "./project-home.ts";

export interface Criterion {
  id: string;
  text: string;
  check: "test" | "command" | "inspect";
  evidence: "automated" | "visual";
}

export interface Scope {
  /** Each an exact path or `dir/**`. */
  paths: string[];
  leave: string[];
}

export interface Limits {
  retries: number;
  concurrent: number;
  /** null is no ceiling. */
  ceilingMicros: number | null;
}

export interface GrantInput {
  level: "outcome" | "project" | "session";
  session?: string;
  requestId?: string;
  outcome?: string;
  criteria: Criterion[];
  scope: Scope;
  actions: string[];
  choices: string[];
  limits: Limits;
  expiresAt: string;
}

export interface Grant extends Authority, Pick<GrantInput, "level" | "criteria" | "scope" | "actions" | "choices" | "limits"> {
  grantId: string;
  session: string | null;
  requestId: string | null;
  outcome: string | null;
  state: "active" | "paused" | "revoked" | "expired";
  version: number;
  expiresAt: string;
  createdAt: string;
  updatedAt: string;
}

export type DelegationCode =
  | "unknown_grant" | "not_outcome" | "repo" | "side" | "account" | "route" | "paused" | "revoked" | "expired"
  | "not_paused" | "bad_path" | "bad_input" | "key_reused" | "replay" | "action" | "request" | "revision" | "over_limit"
  | "unconfirmed" | "confirmation_mismatch" | "confirmation_used" | "confirmation_expired" | "unpriced" | "exhausted"
  | "ineligible";

export class DelegationError extends Error {
  readonly code: DelegationCode;
  /** What the owner can do about a work order that this blocked. */
  readonly step: OwnerStep = {
    action: { kind: "reply" },
    next: "Change the grant under `/churn`, `Autopilot`, or revoke it and then reply",
  };
  constructor(code: DelegationCode, message: string) {
    super(message);
    this.code = code;
  }
}

function assertPattern(pattern: string) {
  const path = pattern.endsWith("/**") ? pattern.slice(0, -3) : pattern;
  if (path.split("/").some((part) => part === "" || part === "." || part === "..") || /[*?[\]{}\\]/.test(path)) {
    throw new DelegationError("bad_path", `"${pattern}" is not an exact path or dir/** inside the repository`);
  }
}

function assertLimits({ retries, concurrent, ceilingMicros }: Limits) {
  const count = (value: unknown) => Number.isSafeInteger(value) && (value as number) >= 0;
  if (!count(retries) || !count(concurrent) || (ceilingMicros !== null && !count(ceilingMicros))) {
    throw new DelegationError("bad_input", "limits are whole numbers of 0 or more; ceilingMicros may be null");
  }
}

/** The expiry as it is stored, so that expiries compare as text. */
export function expiry(value: string, now: Date): string {
  const at = new Date(value ?? Number.NaN);
  if (!(at > now)) throw new DelegationError("bad_input", "an expiry is required, and it must be in the future");
  return at.toISOString();
}

/** Stores an expiry that is seen, so that a clock set back does not revive the grant. */
function seen(db: Db, grant: Grant, now: Date): Grant {
  if (grant.state === "revoked" || grant.state === "expired" || grant.expiresAt > now.toISOString()) return grant;
  const expired: Grant = { ...grant, state: "expired", version: grant.version + 1, updatedAt: now.toISOString() };
  updateGrant(db, expired);
  return expired;
}

export function assertAuthority(grant: Grant, authority: Authority, fields: (keyof Authority)[]) {
  for (const field of fields) {
    if (grant[field] !== authority[field]) {
      throw new DelegationError(field, `grant ${grant.grantId} is bound to another ${field}`);
    }
  }
}

const BOUND: (keyof Authority)[] = ["repo", "side", "account", "route"];

/** Runs an owner's operation once for its key. The same key with other input is refused. */
function once(db: Db, authority: Authority, key: string, action: string, input: unknown, work: () => Grant): Grant {
  if (!key) throw new DelegationError("bad_input", "a key is required");
  const inputHash = digest([action, input]);
  return transaction(db, () => {
    const first = operationById(db, authority.repo, key);
    if (first) {
      if (first.inputHash !== inputHash) throw new DelegationError("key_reused", `the key ${key} was used for other input`);
      return first.result as Grant;
    }
    const result = work();
    insertOperation(db, {
      id: key, repo: result.repo, grantId: result.grantId, confirmationId: null, actor: "owner", model: null, action,
      target: result.grantId, revision: String(result.version), inputHash, outcome: "committed", result,
    });
    return result;
  });
}

export function issueGrant(db: Db, authority: Authority, key: string, input: GrantInput, now = new Date()): Grant {
  if (authority.route.startsWith("driver:")) throw new DelegationError("route", "the driver route has dedicated grant administration");
  return once(db, authority, key, "grant.issue", { authority, input }, () => {
    const { level, session, requestId, outcome, criteria, scope, actions, choices, limits } = input;
    for (const pattern of [...scope.paths, ...scope.leave]) assertPattern(pattern);
    assertLimits(limits);
    if (level === "outcome" && (!outcome || !criteria.length || new Set(criteria.map(({ id }) => id)).size < criteria.length)) {
      throw new DelegationError("bad_input", "an outcome grant needs an outcome and criteria with distinct ids");
    }
    if (level === "session" && !session) throw new DelegationError("bad_input", "a session bound needs a session");
    const at = now.toISOString();
    const grant: Grant = {
      grantId: randomUUID(),
      ...authority,
      level,
      // A project bound has none, which is how it is found.
      session: level === "project" ? null : (session ?? null),
      requestId: requestId ?? null,
      outcome: outcome ?? null,
      criteria,
      scope,
      actions,
      choices,
      limits,
      state: "active",
      version: 1,
      expiresAt: expiry(input.expiresAt, now),
      createdAt: at,
      updatedAt: at,
    };
    insertGrant(db, grant);
    return grant;
  });
}

/** The refusals that a resumed grant, and one with other limits, may no longer give. */
const RESUMED: DelegationCode[] = ["paused", "side", "account", "route"];
const ADJUSTED: DelegationCode[] = ["over_limit", "unpriced", "exhausted"];

/** An owner's change of a grant that is neither revoked nor expired. `bound` is what of its authority must still hold. */
function change(
  db: Db,
  authority: Authority,
  key: string,
  grantId: string,
  { action, input, bound, now, version }:
    { action: string; input: unknown; bound: (keyof Authority)[]; now: Date; version?: number },
  apply: (grant: Grant) => Partial<Grant>,
): Grant {
  // In its own transaction, which a refusal does not undo.
  transaction(db, () => {
    const grant = grantById(db, grantId);
    if (grant?.route.startsWith("driver:")) throw new DelegationError("route", "the driver route has dedicated grant administration");
    if (grant) seen(db, grant, now);
  });
  return once(db, authority, key, action, [grantId, input, version], () => {
    const grant = grantById(db, grantId);
    if (!grant) throw new DelegationError("unknown_grant", `no grant ${grantId}`);
    if (grant.route.startsWith("driver:")) throw new DelegationError("route", "the driver route has dedicated grant administration");
    assertAuthority(grant, authority, bound);
    if (version !== undefined && grant.version !== version) {
      throw new DelegationError("revision", `grant ${grantId} has changed since it was read: it is at version ${grant.version}`);
    }
    if (grant.state === "revoked" || grant.state === "expired") {
      throw new DelegationError(grant.state, `grant ${grantId} is ${grant.state}, which is final`);
    }
    const changed = { ...grant, ...apply(grant), version: grant.version + 1, updatedAt: now.toISOString() };
    updateGrant(db, changed);
    return changed;
  });
}

// Pause and revoke only take authority away, so they need no more than the repository.
export function pauseGrant(
  db: Db,
  authority: Authority,
  key: string,
  grantId: string,
  now = new Date(),
  version?: number,
): Grant {
  const what = { action: "grant.pause", input: null, bound: ["repo" as const], now, version };
  return change(db, authority, key, grantId, what, (grant) => {
    if (grant.state === "paused") throw new DelegationError("paused", `grant ${grantId} is already paused`);
    return { state: "paused" };
  });
}

export function resumeGrant(
  db: Db,
  authority: Authority,
  key: string,
  grantId: string,
  now = new Date(),
  version?: number,
): Grant {
  const what = { action: "grant.resume", input: null, bound: BOUND, now, version };
  return change(db, authority, key, grantId, what, (grant) => {
    if (grant.state !== "paused") throw new DelegationError("not_paused", `grant ${grantId} is not paused`);
    reviveIntents(db, grant, RESUMED);
    return { state: "active" };
  });
}

/** Only limits and expiry: anything else needs a new grant. */
export function adjustGrant(
  db: Db,
  authority: Authority,
  key: string,
  grantId: string,
  changes: { limits?: Limits; expiresAt?: string },
  now = new Date(),
  version?: number,
): Grant {
  const what = { action: "grant.adjust", input: changes, bound: BOUND, now, version };
  return change(db, authority, key, grantId, what, (grant) => {
    const { limits, expiresAt, ...other } = changes;
    if (Object.keys(other).length) {
      throw new DelegationError("bad_input", `${Object.keys(other).join(", ")} cannot change; issue a new grant`);
    }
    if (limits) assertLimits(limits);
    reviveIntents(db, grant, ADJUSTED);
    return { ...(limits && { limits }), ...(expiresAt !== undefined && { expiresAt: expiry(expiresAt, now) }) };
  });
}

export function revokeGrant(
  db: Db,
  authority: Authority,
  key: string,
  grantId: string,
  now = new Date(),
  version?: number,
): Grant {
  const what = { action: "grant.revoke", input: null, bound: ["repo" as const], now, version };
  return change(db, authority, key, grantId, what, () => ({ state: "revoked" }));
}

export const covers = (a: string, b: string) => a === b || (a.endsWith("/**") && b.startsWith(a.slice(0, -2)));

/** The patterns that match only what both lists match. */
const overlap = (a: string[], b: string[]) => [
  ...new Set(a.flatMap((x) => b.flatMap((y) => (covers(x, y) ? [y] : covers(y, x) ? [x] : [])))),
];

const lower = (a: number | null, b: number | null) => (a === null ? b : b === null ? a : Math.min(a, b));

function narrow(grant: Grant, bound: Grant): Grant {
  return {
    ...grant,
    scope: {
      paths: overlap(grant.scope.paths, bound.scope.paths),
      leave: [...new Set([...grant.scope.leave, ...bound.scope.leave])],
    },
    actions: grant.actions.filter((action) => bound.actions.includes(action)),
    choices: grant.choices.filter((choice) => bound.choices.includes(choice)),
    limits: {
      retries: Math.min(grant.limits.retries, bound.limits.retries),
      concurrent: Math.min(grant.limits.concurrent, bound.limits.concurrent),
      ceilingMicros: lower(grant.limits.ceilingMicros, bound.limits.ceilingMicros),
    },
    expiresAt: bound.expiresAt < grant.expiresAt ? bound.expiresAt : grant.expiresAt,
  };
}

/**
 * The outcome grant as its project and session bounds narrow it, or a `DelegationError`. A caller that runs it inside a
 * transaction must not let that error roll the transaction back, or an expiry that was seen is lost.
 */
export function liveGrant(
  db: Db,
  grantId: string,
  authority: Authority,
  { session, now = new Date() }: { session?: string; now?: Date } = {},
): Grant {
  const { grant, bounds } = transaction(db, () => {
    const found = grantById(db, grantId);
    return {
      grant: found && seen(db, found, now),
      bounds: found ? boundGrants(db, found.repo, session).map((bound) => seen(db, bound, now)) : [],
    };
  });
  if (!grant) throw new DelegationError("unknown_grant", `no grant ${grantId}`);
  if (grant.level !== "outcome") throw new DelegationError("not_outcome", `grant ${grantId} only bounds other grants`);
  assertAuthority(grant, authority, BOUND);
  for (const { grantId: id, state } of [grant, ...bounds]) {
    if (state !== "active") throw new DelegationError(state, `grant ${id} is ${state}`);
  }
  return bounds.reduce(narrow, grant);
}

/** Call inside the transaction of the retry, answer or correction that it counts. */
export function assertRetryLeft(db: Db, subjectId: string, { grantId, limits }: Grant): void {
  if (countRetries(db, subjectId, grantId) >= limits.retries) {
    throw new DelegationError("over_limit", `its ${limits.retries} retries are used up`);
  }
}

/** For after a refusal has rolled back, which takes the expiries that were seen with it. */
export function keepExpiry(db: Db, grantId: string, authority: Authority, at: { session?: string; now: Date }): void {
  try {
    liveGrant(db, grantId, authority, at);
  } catch (refused) {
    if (!(refused instanceof DelegationError)) throw refused;
  }
}

/** The authority to judge an owner's reply by, read before its transaction; nothing for work that is not delegated. */
export async function replyAuthority(db: Db, subjectId: string): Promise<Authority | undefined> {
  const work = workOf(db, subjectId);
  // Without a side no grant is live.
  return work && (await sidedConfig()) ? authorityOf(work.repo) : undefined;
}

/**
 * On an owner's reply: delegated work whose grant is no longer live goes on as the owner's own. Call inside the
 * transaction of the reply.
 */
export function releaseEnded(db: Db, subjectId: string, authority: Authority | undefined, now = new Date()): void {
  const work = workOf(db, subjectId);
  if (!work) return;
  if (authority) {
    try {
      liveGrant(db, work.grantId, authority, { now });
      return;
    } catch (error) {
      if (!(error instanceof DelegationError)) throw error;
    }
  }
  releaseWork(db, subjectId);
}

/** The owner's one-time yes to one exact action. */
export interface Confirmation extends Authority {
  confirmationId: string;
  action: string;
  target: string;
  /** null for a new submission, which has none. */
  revision: string | null;
  inputHash: string;
  expiresAt: string;
}

const CONFIRMATION_MS = 5 * 60_000;

/** Owner-only. */
export function confirmAction(
  db: Db,
  authority: Authority,
  { action, target, revision, input }: { action: string; target: string; revision: string | null; input: unknown },
  now = new Date(),
): Confirmation {
  const confirmation: Confirmation = {
    confirmationId: randomUUID(),
    ...authority,
    action,
    target,
    revision,
    inputHash: digest(input ?? null),
    expiresAt: new Date(now.getTime() + CONFIRMATION_MS).toISOString(),
  };
  insertConfirmation(db, confirmation);
  return confirmation;
}

export interface Operation {
  /** Chosen by the caller, which repeats it to repeat the operation. */
  id: string;
  /** Exactly one of the two is named. */
  grantId?: string;
  confirmationId?: string;
  actor: "assistant" | "supervision";
  model?: string;
  action: string;
  /** A request, a work order, or for a new submission an id that is neither yet. */
  target: string;
  revision: string | null;
  input: unknown;
  session?: string;
}

/** The actions that count against a grant's `concurrent`. */
const STARTS_WORK = ["submit", "hand_in"];

/** Throws unless the operation's grant or confirmation covers it now. Call inside the transaction of the effect. */
function authorize(db: Db, operation: Operation, authority: Authority, now: Date) {
  const { grantId, confirmationId, actor, action, target, revision, input, session } = operation;
  if (!operation.id || !["assistant", "supervision"].includes(actor) || !grantId === !confirmationId) {
    throw new DelegationError("bad_input", "an operation has an id, a delegated actor, and a grant or a confirmation");
  }
  let grant: Grant | undefined;
  if (grantId) {
    grant = liveGrant(db, grantId, authority, { session, now });
    if (!grant.actions.includes(action)) throw new DelegationError("action", `grant ${grantId} does not allow ${action}`);
  } else {
    const confirmed = confirmationById(db, confirmationId!);
    if (!confirmed) throw new DelegationError("unconfirmed", `no confirmation ${confirmationId}`);
    if (confirmed.used) throw new DelegationError("confirmation_used", `confirmation ${confirmationId} is used`);
    if (confirmed.expiresAt <= now.toISOString()) {
      throw new DelegationError("confirmation_expired", `confirmation ${confirmationId} has expired`);
    }
    const asked = { ...authority, action, target, revision, inputHash: digest(input ?? null) };
    if (Object.entries(asked).some(([field, value]) => confirmed[field as keyof typeof asked] !== value)) {
      throw new DelegationError("confirmation_mismatch", `confirmation ${confirmationId} is of something else`);
    }
    useConfirmation(db, confirmationId!, now);
  }

  const found = targetOf(db, target);
  if (found && canonical(found.repo) !== authority.repo) {
    throw new DelegationError("repo", `${target} is of another repository`);
  }
  if (grant?.requestId && found?.requestId !== grant.requestId) {
    throw new DelegationError("request", `grant ${grantId} is only for request ${grant.requestId}`);
  }
  // One that exists and has no revision, such as a running request, matches none.
  if (found ? found.revision === undefined || found.revision !== revision : revision !== null) {
    throw new DelegationError("revision", `${target} is not at that revision`);
  }
  // Only a submission makes work of the grant's own. It moves nothing else, also not what the owner took back.
  if (grant && action !== "submit" && workOf(db, target)?.grantId !== grant.grantId) {
    throw new DelegationError("request", `${target} is not work of grant ${grantId}`);
  }
  if (grant && STARTS_WORK.includes(action) && unfinishedWork(db, grant.grantId, target) >= grant.limits.concurrent) {
    throw new DelegationError("over_limit", `grant ${grantId} has its ${grant.limits.concurrent} pieces of work at once`);
  }
}

/**
 * Runs `effect` once for an operation that is allowed, in one transaction with the check and the audit row, so that a
 * revoke lands wholly before or after. A refusal leaves only an audit row, under another id.
 */
export function act<T>(
  db: Db,
  operation: Operation,
  authority: Authority,
  effect: () => T,
  now = new Date(),
): { result: T; repeated: boolean } {
  // Inside another transaction, a refusal would not roll back by itself.
  if (db.isTransaction) throw new Error("an operation needs its own transaction");
  const { id, grantId, confirmationId, actor, model, action, target, revision, input, session } = operation;
  const bound = {
    repo: authority.repo,
    grantId: grantId ?? null,
    confirmationId: confirmationId ?? null,
    actor,
    model: model ?? null,
    action,
    target,
    revision,
    inputHash: digest([session ?? null, input ?? null]),
  };
  try {
    return transaction(db, () => {
      const first = operationById(db, authority.repo, id);
      if (first) {
        const same = first.outcome === "committed" &&
          Object.entries(bound).every(([field, value]) => first[field as keyof StoredOperation] === value);
        if (!same) throw new DelegationError("replay", `operation ${id} was used for something else`);
        return { result: first.result as T, repeated: true };
      }
      authorize(db, operation, authority, now);
      const result = effect();
      insertOperation(db, { ...bound, id, outcome: "committed", result });
      return { result, repeated: false };
    });
  } catch (error) {
    if (!(error instanceof DelegationError)) throw error;
    transaction(db, () => {
      if (grantId) keepExpiry(db, grantId, authority, { session, now });
      if (error.code === "confirmation_expired") useConfirmation(db, confirmationId!, now);
      insertOperation(db, { ...bound, id: randomUUID(), outcome: "refused", result: { code: error.code } });
    });
    throw error;
  }
}
