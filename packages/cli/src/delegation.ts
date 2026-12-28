// Outcome grants and the project and session bounds that narrow them (ADR 0078).
import { randomUUID } from "node:crypto";
import { type Authority, digest } from "./admission.ts";
import {
  boundGrants, type Db, grantById, insertGrant, insertOwnerOperation, operationByKey, transaction, updateGrant,
} from "./db.ts";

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
  | "not_paused" | "bad_path" | "bad_input" | "key_reused";

export class DelegationError extends Error {
  readonly code: DelegationCode;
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
function expiry(value: string, now: Date): string {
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

function assertAuthority(grant: Grant, authority: Authority, fields: (keyof Authority)[]) {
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
    const first = operationByKey(db, authority.repo, key);
    if (first) {
      if (first.inputHash !== inputHash) throw new DelegationError("key_reused", `the key ${key} was used for other input`);
      return first.result as Grant;
    }
    const result = work();
    insertOwnerOperation(db, { key, action, inputHash, result });
    return result;
  });
}

export function issueGrant(db: Db, authority: Authority, key: string, input: GrantInput, now = new Date()): Grant {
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

/** An owner's change of a grant that is neither revoked nor expired. `bound` is what of its authority must still hold. */
function change(
  db: Db,
  authority: Authority,
  key: string,
  grantId: string,
  { action, input, bound, now }: { action: string; input: unknown; bound: (keyof Authority)[]; now: Date },
  apply: (grant: Grant) => Partial<Grant>,
): Grant {
  // In its own transaction, which a refusal does not undo.
  transaction(db, () => {
    const grant = grantById(db, grantId);
    if (grant) seen(db, grant, now);
  });
  return once(db, authority, key, action, [grantId, input], () => {
    const grant = grantById(db, grantId);
    if (!grant) throw new DelegationError("unknown_grant", `no grant ${grantId}`);
    assertAuthority(grant, authority, bound);
    if (grant.state === "revoked" || grant.state === "expired") {
      throw new DelegationError(grant.state, `grant ${grantId} is ${grant.state}, which is final`);
    }
    const changed = { ...grant, ...apply(grant), version: grant.version + 1, updatedAt: now.toISOString() };
    updateGrant(db, changed);
    return changed;
  });
}

// Pause and revoke only take authority away, so they need no more than the repository.
export function pauseGrant(db: Db, authority: Authority, key: string, grantId: string, now = new Date()): Grant {
  const what = { action: "grant.pause", input: null, bound: ["repo" as const], now };
  return change(db, authority, key, grantId, what, (grant) => {
    if (grant.state === "paused") throw new DelegationError("paused", `grant ${grantId} is already paused`);
    return { state: "paused" };
  });
}

export function resumeGrant(db: Db, authority: Authority, key: string, grantId: string, now = new Date()): Grant {
  return change(db, authority, key, grantId, { action: "grant.resume", input: null, bound: BOUND, now }, (grant) => {
    if (grant.state !== "paused") throw new DelegationError("not_paused", `grant ${grantId} is not paused`);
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
): Grant {
  return change(db, authority, key, grantId, { action: "grant.adjust", input: changes, bound: BOUND, now }, () => {
    const { limits, expiresAt, ...other } = changes;
    if (Object.keys(other).length) {
      throw new DelegationError("bad_input", `${Object.keys(other).join(", ")} cannot change; issue a new grant`);
    }
    if (limits) assertLimits(limits);
    return { ...(limits && { limits }), ...(expiresAt !== undefined && { expiresAt: expiry(expiresAt, now) }) };
  });
}

export function revokeGrant(db: Db, authority: Authority, key: string, grantId: string, now = new Date()): Grant {
  const what = { action: "grant.revoke", input: null, bound: ["repo" as const], now };
  return change(db, authority, key, grantId, what, () => ({ state: "revoked" }));
}

const covers = (a: string, b: string) => a === b || (a.endsWith("/**") && b.startsWith(a.slice(0, -2)));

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
