# 0112: Store default-branch landing metrics and allow an explicit owner restore of missing historical values

- Status: proposed
- Date: 2026-12-29
- Supersedes: nothing. It replaces parts of [0100](0100-record-factory-run-usage-and-landed-lines.md), "no backfill" for the changed lines of earlier landings, and of [0110](0110-restore-historical-landing-times.md), what `churn restore-landings` restores. The rest of both stays.
- Related: [0082](0082-installations-run-owner-selected-releases.md), [0089](0089-record-default-branch-merge-recovery.md)

## Context

A report shows how many lines a landing changed and whether its group went through at the first try. Git may no longer hold what is needed to count the first, and the second was derived from records at each report.

## Decision

**`default_landings` stores both metrics for the whole group** that the landing order lands: the changed lines and the first pass. They count only when the order is merged at the row's commit, and they authorize nothing.

**The diff from the pinned target to the proved head is authoritative for the changed lines.** It is what the fast-forward added. A range derived from commit trailers can be missing or different after a conflict is folded or history is rewritten.

**First pass is true, false or unknown.** A landing recovered after a killed merge ([0089](0089-record-default-branch-merge-recovery.md)) keeps its recorded values and measures nothing again.

**Only the owner's `churn restore-landings` fills missing values.**

- Each metric is filled on its own, in a separate table with its provenance.
- An observed value wins, and nothing is replaced.
- Restored rows can never finish a merge.

**Readers use the database only,** with no Git fallback.

## Consequences

A report no longer depends on the repository's history. The costs:

- Some values stay unknown.
- The schema version rises, so a rollback to the previous release needs its backup ([0082](0082-installations-run-owner-selected-releases.md)).
- A commit without a trailer inside an attempt's recorded range, which is not the commit that an attempt ended at, may be the attempt's own or the target's. It leaves the changed lines unknown.
- After a rebase at the merge only the trailers are left. There, a commit made by hand at the bottom of a branch cannot be told from the target, so its lines are missing from the restored count.

## Alternatives considered

- **Ask Git at report time.** The commits may be gone, and two reports of the same records could differ.
- **Backfill in the migration.** A migration would have to read Git, and no owner would have asked for the estimates.
- **Put restored values in `default_landings`.** Its rows can finish a killed merge, and an observed value could not be told from a restored one.
