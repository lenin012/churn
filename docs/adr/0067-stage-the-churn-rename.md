# 0067: The rename to Churn lands in stages, and the reader comes first

- Status: proposed
- Date: 2026-12-27
- Supersedes: nothing
- Related: [0004](0004-open-factory-spec.md), [0030](0030-merges-wait-in-line-and-a-failed-merge-is-an-event.md), [0032](0032-the-curator-turns-a-request-into-work-orders.md), [0046](0046-external-requests-wait-for-hand-in.md), [0048](0048-named-tests-at-the-station-full-checks-at-merge.md), [0051](0051-an-implementer-runs-only-the-typecheck.md), [0062](0062-prove-check-changes-from-the-landing-commit.md)

## Context

The project is to be renamed to Churn, including the `x-sf` extension ([0004](0004-open-factory-spec.md)). The installed code loads the candidate's definition at the merge, so a candidate that uses a new spelling cannot land until the installed code reads it. The installed shim names `packages/sf/src/main.ts`.

The curator ordinarily puts a feature's slices in one order ([0032](0032-the-curator-turns-a-request-into-work-orders.md), as [0063](0063-one-plan-and-warm-implementers-for-a-feature.md) proposes). The reader must land before the rename, so they need separate hand-ins.

## Decision

The rename lands in three stages.

1. **The reader, this landing.** `x-churn` is read at the same sites as `x-sf`, under the same rules. On each object, a present `x-churn` wins, with no merging and no fallback. It is normalized to the internal `x-sf`, so definition hashes are preserved. A factory's ID follows the same rule. What is written and installed stays unchanged: `.factory/`, the CLI, paths, the database, shims, permissions and branding.
2. **The rename.** After stage 1 lands, the owner explicitly hands in the rename ([0046](0046-external-requests-wait-for-hand-in.md)). The owner's merge protects paths ([0030](0030-merges-wait-in-line-and-a-failed-merge-is-an-event.md)) and proves changed checks on the landed commit ([0062](0062-prove-check-changes-from-the-landing-commit.md)). Workers keep their check duties ([0048](0048-named-tests-at-the-station-full-checks-at-merge.md), [0051](0051-an-implementer-runs-only-the-typecheck.md)).
   - Churn becomes canonical, with temporary reads of the legacy names.
   - `packages/sf`, including `main.ts`, must stay in place until cleanup, because the installed shim points there.
   - The rename's ADR will record the final list of legacy reads, and the conditions for the switch, the rollback and their removal.
   - The rename must prove, in an isolated legacy installation, that the old shim keeps working and that migration works.
3. **Cleanup, later.** Once those conditions hold, the legacy reads are removed and `packages/sf` may move.

Neither a `sf migrate-to-churn` command nor the retirement of the shim is delivered here.

## Consequences

- A definition can be converted one object at a time.
- An `x-sf` block beside `x-churn` is ignored without a warning.
- Diagnostics from later rules can still name `/x-sf` for a block written as `x-churn`.
- There are two spellings until cleanup.
- Rollback: while no definition uses `x-churn`, a plain revert of this landing is enough. Otherwise those definitions are reverted first.

## Alternatives considered

- **One landing:** the installed reader would refuse the renamed definition at its own merge.
- **Merging the two blocks:** stale settings in `x-sf` would stay in force.
- **Falling back to `x-sf` on an invalid `x-churn`:** it hides errors.
- **Renaming the internal key now:** it touches every consumer with no benefit.
