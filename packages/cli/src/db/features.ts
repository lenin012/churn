// Which work orders belong to a feature, and the ADR numbers that they were given.
import type { AdrNumbering } from "@churn/contracts";
import type { FeatureDraft } from "../draft.ts";
import { type Db, transaction } from "./connection.ts";
import type { Order } from "./orders.ts";

/** A work order to make from a draft. `after` holds the ids, within the draft, of those it waits for. */
export interface DraftOrder {
  id: string;
  title: string;
  slug: string;
  goal: string;
  after: string[];
  kind: string;
  need: string;
  files: string[];
  /** A description of each ADR that the order is to write. */
  adrs?: string[];
}

/** An ADR number that Hand in gave a work order, and where the project wanted its file then. */
export type ReservedAdr = { number: number; decision: string } & AdrNumbering;

export function adrNumbersOf(db: Db, orderId: string): ReservedAdr[] {
  return db
    .prepare(
      `SELECT number, decision, directory, filename_pattern AS filenamePattern FROM adr_numbers
       WHERE order_id = ? ORDER BY number`,
    )
    .all(orderId)
    .map((row) => ({ ...row }) as unknown as ReservedAdr);
}

/** What the completion of a feature needs from its draft. */
export type FeatureBrief = Pick<FeatureDraft, "need" | "decisions" | "assumptions"> & {
  slices: Pick<FeatureDraft["slices"][number], "id" | "title" | "change" | "outcome" | "proof" | "after">[];
  /** The owner's decisions, as the slices' goals give them. */
  settled: string[];
};

/** A feature to make from a draft, whose work orders are its slices. */
export interface DraftFeature {
  title: string;
  target: string;
  brief: FeatureBrief;
  /** The work order that lands the feature, and the role, brief and checks of its first task. */
  landing: { title: string; slug: string; goal: string; brief: string; role: string; checks: string[]; files: string[] };
}

/** The feature that the order lands, if any. */
export function landingOf(db: Db, orderId: string) {
  return transaction(db, () => {
    const row = db
      .prepare("SELECT request_id, title, target, base_commit, brief FROM features WHERE landing_order_id = ?")
      .get(orderId);
    return row && {
      featureId: row.request_id as string,
      title: row.title as string,
      target: row.target as string,
      base: row.base_commit as string | null,
      brief: JSON.parse(row.brief as string) as FeatureBrief,
      slices: db
        .prepare(
          `SELECT order_id, slice_id, state, landing_commit FROM feature_slices JOIN orders USING (order_id)
           WHERE feature_id = ? ORDER BY feature_slices.rowid`,
        )
        .all(row.request_id!)
        .map((slice) => ({
          orderId: slice.order_id as string,
          sliceId: slice.slice_id as string,
          state: slice.state as Order["state"],
          landingCommit: slice.landing_commit as string | null,
        })),
    };
  });
}

/** Whether the order lands a feature. Its slices were reviewed, so it needs no review of its own. */
export function isLanding(db: Db, orderId: string): boolean {
  return Boolean(db.prepare("SELECT 1 FROM features WHERE landing_order_id = ?").get(orderId));
}

/** The feature that the order is a slice of, if any. */
export function featureOf(db: Db, orderId: string) {
  const row = db
    .prepare(
      `SELECT feature_id, target, base_commit, landing_commit,
         EXISTS (SELECT 1 FROM feature_slices other JOIN orders USING (order_id)
           WHERE other.feature_id = feature_slices.feature_id AND orders.state = 'merged') AS merged
       FROM feature_slices JOIN features ON features.request_id = feature_id WHERE order_id = ?`,
    )
    .get(orderId);
  return row && {
    featureId: row.feature_id as string,
    target: row.target as string,
    base: row.base_commit as string | null,
    landingCommit: row.landing_commit as string | null,
    merged: Boolean(row.merged),
  };
}

/** Sets the base commit of a feature that has none, and returns the one it then has. */
export function setFeatureBase(db: Db, featureId: string, commit: string): string {
  return transaction(db, () => {
    db.prepare("UPDATE features SET base_commit = ? WHERE request_id = ? AND base_commit IS NULL").run(commit, featureId);
    const row = db.prepare("SELECT base_commit FROM features WHERE request_id = ?").get(featureId);
    if (!row) throw new Error(`no feature ${featureId}`);
    return row.base_commit as string;
  });
}

export function setLanding(db: Db, orderId: string, commit: string) {
  const { changes } = db.prepare("UPDATE feature_slices SET landing_commit = ? WHERE order_id = ?").run(commit, orderId);
  if (!changes) throw new Error(`work order ${orderId} is not a slice of a feature`);
}

export function setOneOrderFeature(db: Db, orderId: string, requestId: string, roles: { reviewer: string; verifier: string }) {
  db.prepare("INSERT INTO one_order_features (order_id, request_id, reviewer, verifier) VALUES (?, ?, ?, ?)").run(
    orderId, requestId, roles.reviewer, roles.verifier);
}

/** The feature that the order is the whole of, if it is one. */
export function oneOrderFeature(db: Db, orderId: string): { reviewer: string; verifier: string } | undefined {
  const row = db.prepare("SELECT reviewer, verifier FROM one_order_features WHERE order_id = ?").get(orderId);
  return row && { reviewer: row.reviewer as string, verifier: row.verifier as string };
}
