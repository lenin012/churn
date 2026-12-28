// The spending ledger of delegated launches, in millionths of a dollar (ADR 0080).
import type { TokenCounts } from "@churn/contracts";
import type { Authority } from "./admission.ts";
import {
  boundGrants, type Db, grantById, insertReservation, type OwnerStep, reservationById, reservedBy, settleReservation,
  transaction, workOf,
} from "./db.ts";
import { DelegationError, keepExpiry, liveGrant } from "./delegation.ts";

export interface Launch {
  /** Chosen by the caller, one for each paid launch. */
  launchId: string;
  /** The request or work order that the launch is for. */
  subjectId: string;
  kind: "curator" | "lead" | "foreman" | "worker";
  session?: string;
}

/** What a launch can cost at most, and what it did cost. */
export interface LaunchBound {
  worst: number;
  cost(usage: TokenCounts): number;
}

/**
 * Nothing, for every route: Churn holds no price for any model or route, and passes no harness a limit on money, so the
 * cost of no launch can be bounded before it starts.
 */
export const boundOf: (launch: Launch) => LaunchBound | undefined = () => undefined;

export interface Reservation {
  launchId: string;
  repo: string;
  grantId: string;
  subjectId: string;
  kind: Launch["kind"];
  worst: number;
  /** null while held. */
  spent: number | null;
  state: "held" | "settled";
}

/** A refusal for money, with what the owner can do about it. */
export class SpendError extends DelegationError {
  readonly step: OwnerStep = {
    action: { kind: "reply" },
    next: "Raise or remove the spending ceiling under `/churn`, `Autopilot`, or revoke the grant and then reply",
  };
}

interface Options {
  bound: LaunchBound | undefined;
  now?: Date;
}

const amount = (value: number) => Number.isSafeInteger(value) && value >= 0;

/**
 * The reservation of a launch: nothing when none is needed, and `repeated` for one that is held already, which
 * authorizes no second launch. Throws when the launch is refused. Writes no reservation.
 */
function judge(db: Db, launch: Launch, authority: Authority, { bound, now = new Date() }: Options) {
  const { launchId, subjectId, kind, session } = launch;
  const work = workOf(db, subjectId);
  if (!work) return;
  const { grantId, limits } = liveGrant(db, work.grantId, authority, { session, now });
  const reservation: Reservation = {
    launchId, repo: authority.repo, grantId, subjectId, kind, worst: bound?.worst ?? 0, spent: null, state: "held",
  };
  const first = reservationById(db, launchId);
  if (first) {
    const same = (["repo", "grantId", "subjectId", "kind"] as const).every((field) => first[field] === reservation[field]);
    if (!same || first.worst !== bound?.worst) {
      throw new DelegationError("replay", `launch ${launchId} was reserved for something else`);
    }
    if (first.state === "settled") throw new DelegationError("replay", `launch ${launchId} is settled`);
    return { reservation: first, repeated: true };
  }
  if (limits.ceilingMicros === null) return;
  if (!bound || !amount(bound.worst)) {
    throw new SpendError("unpriced", `grant ${grantId} has a spending ceiling, and this launch has no price`);
  }
  const { spent, held } = reservedBy(db, grantId);
  if (spent + held + bound.worst > limits.ceilingMicros) {
    throw new SpendError("exhausted", `grant ${grantId} has too little left under its spending ceiling for this launch`);
  }
  return { reservation, repeated: false };
}

/** Stores again an expiry that the rollback of a refusal took with it. */
function refused(db: Db, launch: Launch, authority: Authority, now: Date, error: unknown): DelegationError {
  if (!(error instanceof DelegationError)) throw error;
  const work = workOf(db, launch.subjectId);
  if (work) keepExpiry(db, work.grantId, authority, { session: launch.session, now });
  return error;
}

function ownTransaction(db: Db) {
  // Inside another transaction, a refusal would not roll back by itself.
  if (db.isTransaction) throw new Error("a reservation needs its own transaction");
}

/** Call before each paid launch. Nothing is to be launched for one that is `repeated`. */
export function beginLaunch(
  db: Db,
  launch: Launch,
  authority: Authority,
  { bound, now = new Date() }: Options,
): { reservation: Reservation; repeated: boolean } | undefined {
  ownTransaction(db);
  try {
    return transaction(db, () => {
      const judged = judge(db, launch, authority, { bound, now });
      if (judged && !judged.repeated) insertReservation(db, judged.reservation);
      return judged;
    });
  } catch (error) {
    throw refused(db, launch, authority, now, error);
  }
}

/** Why `beginLaunch` would refuse, or nothing. It reserves nothing; an expiry that it sees is still stored. */
export function launchRefusal(
  db: Db,
  launch: Launch,
  authority: Authority,
  { bound, now = new Date() }: Options,
): DelegationError | undefined {
  ownTransaction(db);
  try {
    transaction(db, () => judge(db, launch, authority, { bound, now }));
  } catch (error) {
    return refused(db, launch, authority, now, error);
  }
}

/** Unknown usage leaves the whole reservation held. */
export function settleLaunch(
  db: Db,
  launchId: string,
  usage: TokenCounts | undefined,
  { bound }: Pick<Options, "bound">,
): void {
  if (!usage || !bound) return;
  const cost = bound.cost(usage);
  if (amount(cost)) settleReservation(db, launchId, cost);
}

/** A grant's money under its own ceiling and its project's. `available` is null without a ceiling. */
export function spendOf(db: Db, grantId: string) {
  return transaction(db, () => {
    const grant = grantById(db, grantId);
    if (!grant) throw new DelegationError("unknown_grant", `no grant ${grantId}`);
    const ceilings = [grant, ...boundGrants(db, grant.repo, undefined)]
      .flatMap(({ limits }) => limits.ceilingMicros ?? []);
    const ceiling = ceilings.length ? Math.min(...ceilings) : null;
    const { spent, held } = reservedBy(db, grantId);
    return { ceiling, spent, held, available: ceiling === null ? null : Math.max(0, ceiling - spent - held) };
  });
}
