// Whether a draft fits an outcome grant, and the hand-in of one that does (ADR 0078).
import { basename, normalize } from "node:path";
import type { StatePaths } from "@churn/journal";
import type { Authority } from "./admission.ts";
import { handInDraft, type HandedIn } from "./curate.ts";
import {
  type Db, linkWork, orderFiles, type RequestRow, requestById, requestEntries, takenDefaults, unfinishedWork, workOf,
} from "./db.ts";
import type { By } from "./delegated-intake.ts";
import { act, covers, type Criterion, DelegationError, type Grant, liveGrant, type Scope } from "./delegation.ts";
import type { wakeDetached } from "./detach.ts";
import type { FeatureDraft, OrderDraft } from "./draft.ts";
import { glob } from "./reader.ts";

/** An exact pattern or `dir/**` matches it, and no `leave` pattern does. */
export function inScope(path: string, { paths, leave }: Scope): boolean {
  const name = normalize(path);
  if (name.startsWith("/") || name === ".." || name.startsWith("../") || /[*?]/.test(name)) return false;
  return paths.some((pattern) => covers(pattern, name)) && !leave.some((pattern) => covers(pattern, name));
}

/** A first look only: the landing check, with git's own matcher, decides. */
function isProtected(path: string, patterns: string[]): boolean {
  const name = normalize(path);
  return patterns.some((pattern) => {
    const match = glob(pattern, "/repo");
    return match.test(`/repo/${name}`) || (!pattern.includes("/") && match.test(`/repo/${basename(name)}`));
  });
}

const pathProblem = (path: string, scope: Scope, protectedPaths: string[]) =>
  isProtected(path, protectedPaths)
    ? `${path} is a protected path`
    : inScope(path, scope) ? undefined : `${path} is outside the grant's paths`;

/**
 * Why the foreman may not land a delegated order: its grant is not live, or the real change leaves the scope of the
 * hand-in or of the grant as it is now. Nothing for an order that is not delegated. Without `changed`, only the grant is
 * checked. `changed` holds both sides of a rename and every deletion.
 */
export function landingRefusal(
  db: Db,
  orderId: string,
  authority: () => Authority,
  changed?: string[],
): string | undefined {
  const work = workOf(db, orderId);
  if (!work) return;
  let grant: Grant;
  try {
    grant = liveGrant(db, work.grantId, authority());
  } catch (error) {
    return (error as Error).message;
  }
  if (!changed) return;
  if (!changed.length) return "the change lists no path to compare with the grant";
  const outside = changed.filter((path) => !inScope(path, work.scope) || !inScope(path, grant.scope));
  if (outside.length) return `changes ${outside.join(", ")} outside the grant's paths`;
}

/** The newest entry, when it is a draft. */
export const currentDraft = (entries: RequestRow["entries"]) => {
  const newest = entries.at(-1);
  return newest?.kind === "order" || newest?.kind === "feature" ? newest : undefined;
};

export type Verdict =
  | { verdict: "fits" }
  | { verdict: "correct"; sentences: string[] }
  | { verdict: "owner"; reasons: string[] };

const collapse = (text: string) => text.replace(/\s+/g, " ").trim();

/** What a draft claims to reach, how it proves each part, and what it touches. */
export function claims(draft: RequestRow["entries"][number]) {
  if (draft.kind === "order") {
    const { kind, outcome, acceptance, scope, decisions, assumptions } = draft.order as OrderDraft;
    const results = outcome.map(({ id, text }) => ({
      name: `Outcome ${id}`, text, proofs: acceptance.filter((proof) => proof.outcome === id),
    }));
    return { kinds: [kind], results, files: [...scope.change, ...scope.add], decisions, assumptions };
  }
  const { slices, decisions, assumptions } = draft.feature as FeatureDraft;
  const results = slices.map(({ id, outcome, proof }) => ({ name: `Slice ${id}`, text: outcome, proofs: [proof] }));
  const files = slices.flatMap(({ touches, adds }) => [...touches, ...adds]);
  return { kinds: slices.map(({ kind }) => kind), results, files, decisions, assumptions };
}

/** A command is named when the criterion quotes it between backticks. */
const unnamed = (criterion: Criterion, where: string) => !collapse(criterion.text).includes(`\`${collapse(where)}\``);

/** How the draft of a request compares with the grant. `orders` is how many work orders it makes. */
export function compareDraft(
  grant: Pick<Grant, "criteria" | "scope" | "choices" | "limits">,
  draft: RequestRow["entries"][number] | undefined,
  protectedPaths: string[],
  orders = 1,
): Verdict {
  const unreadable: Verdict = { verdict: "owner", reasons: ["The draft cannot be read."] };
  if (!draft) return unreadable;
  try {
    const { kinds, results, files, decisions, assumptions } = claims(draft);
    const reasons: string[] = [];
    if (draft.kind === "order" && (draft.order as OrderDraft).lane_definition) {
      reasons.push("It changes a lane definition, which only the owner hands in.");
    }
    const criteria = new Map(grant.criteria.map((criterion) => [collapse(criterion.text), criterion]));
    const covered = new Set<string>();
    let strays = false;
    for (const { name, text, proofs } of results) {
      const criterion = criteria.get(collapse(text));
      if (!criterion) {
        strays = true;
        continue;
      }
      covered.add(collapse(text));
      if (!proofs.length) reasons.push(`${name} has no proof.`);
      for (const { check, where } of proofs) {
        if (check !== criterion.check) {
          reasons.push(`${name} is proved by ${check}, not by ${criterion.check}.`);
        } else if (check === "command" && unnamed(criterion, where)) {
          reasons.push(`${name} runs a command that its criterion does not name.`);
        }
        if (check === "test") files.push(where);
      }
    }
    for (const path of new Set(files)) {
      const problem = pathProblem(path, grant.scope, protectedPaths);
      if (problem) reasons.push(`${problem}.`);
    }
    if (decisions.needs_adr !== null) reasons.push("It needs a decision that no ADR covers.");
    for (const { kind } of assumptions) {
      if (kind === "placement" || kind === "internal") continue;
      if (kind === "public_name" && grant.choices.includes(kind)) continue;
      reasons.push(`It assumes a ${kind} decision, which is the owner's.`);
    }
    if (kinds.includes("spike")) reasons.push("A spike's result is for the owner.");
    if (orders > grant.limits.concurrent) {
      reasons.push(`It makes ${orders} work orders, and the grant has room for ${grant.limits.concurrent}.`);
    }
    if (reasons.length) return { verdict: "owner", reasons };

    // Only the owner's words go into a correction, never the curator's.
    const sentences = [...criteria]
      .filter(([text]) => !covered.has(text))
      .map(([text]) => `Add an outcome that is this approved criterion, word for word: ${text}`);
    if (strays) sentences.push("Remove every outcome that is not one of the approved criteria, word for word.");
    return sentences.length ? { verdict: "correct", sentences } : { verdict: "fits" };
  } catch {
    return unreadable;
  }
}

interface HandIn {
  db: Db;
  paths: StatePaths;
  authority: Authority;
  /** Tests replace the wake of an order, which follows the commit. */
  wake?: typeof wakeDetached;
}

export const laneIsTheOwners =
  "This factory declares lanes, and a grant chooses none. The owner hands in the draft in its lane.";

const refuse = (verdict: Verdict) => {
  if (verdict.verdict === "fits") return;
  const why = verdict.verdict === "owner" ? verdict.reasons : verdict.sentences;
  throw new DelegationError("ineligible", why.join(" "));
};

/** What no grant hands in, whatever the draft says. `laneRefusal` is why the grant may not settle its lane. */
export function assertGrantHandIn(db: Db, requestId: string, laneRefusal?: string): void {
  // ADR 0046 still holds for the owner's own request.
  if (requestById(db, requestId).origin !== "external") {
    throw new DelegationError("ineligible", "a grant hands in external requests only");
  }
  if (laneRefusal) throw new DelegationError("ineligible", laneRefusal);
  if (takenDefaults(db, requestId).length) {
    throw new DelegationError("ineligible",
      "The draft rests on a default that the owner has not seen. The owner hands it in.");
  }
}

/**
 * Hands in the draft at `revision`: under a grant only one that fits it, and its orders are linked to the grant; with a
 * confirmation the one that the owner saw. Nothing is woken before that has committed, and a repeat wakes nothing.
 */
export async function handInDelegated(
  { db, paths, authority, wake }: HandIn,
  by: By,
  { requestId, revision }: { requestId: string; revision: string },
): Promise<HandedIn & { repeated: boolean }> {
  const { grantId, session } = by;
  const operation = { ...by, action: "hand_in", target: requestId, revision, input: null };
  let repeated = false;
  let result!: HandedIn;
  await handInDraft(paths, db, requestId, {
    wake,
    // Without a grant, `act` has verified the owner's confirmation of this revision.
    by: grantId ? "grant_hand_in" : "owner_hand_in",
    commit: (hand, { protectedPaths, lanes }) => {
      ({ result, repeated } = act(db, operation, authority, () => {
        if (!grantId) return hand();
        const grant = liveGrant(db, grantId, authority, { session });
        assertGrantHandIn(db, requestId, lanes ? laneIsTheOwners : undefined);
        const draft = currentDraft(requestEntries(db, requestId));
        const room = grant.limits.concurrent - unfinishedWork(db, grantId, requestId);
        const bound = { ...grant, limits: { ...grant.limits, concurrent: room } };
        refuse(compareDraft(bound, draft, protectedPaths, 0));

        const made = hand();
        refuse(compareDraft(bound, draft, protectedPaths, made.orders.length));
        for (const { order } of made.orders) {
          for (const path of orderFiles(db, order)) {
            const problem = pathProblem(path, grant.scope, protectedPaths);
            if (problem) throw new DelegationError("ineligible", problem);
          }
          linkWork(db, { subjectId: order, repo: authority.repo, kind: "order", grantId, scope: grant.scope });
        }
        return made;
      }));
      return result;
    },
  });
  return { ...result, repeated };
}
