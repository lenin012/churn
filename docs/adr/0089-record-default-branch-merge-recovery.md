# 0089: A merge records its default-branch landing, so that a killed one is finished

- Status: proposed
- Date: 2026-12-28
- Supersedes: nothing

## Context

A merge that dies after its fast-forward leaves the default branch moved and its order unmerged. [ADR 0040](0040-a-dead-merge-is-started-again.md) starts it again, but the restart took the guarded path: the reviewed change now looks empty, so the order was blocked for a new review, or a one-order feature was recorded at a later tip. An empty diff and ancestry alone cannot tell a landing from a branch that someone else put there.

## Decision

Just before a nonempty fast-forward of the default branch, after the approvals ([0049](0049-a-review-approves-each-change.md), [0083](0083-owner-gates-for-reviewed-changes.md)), the protected paths and the checks, the merge records in `default_landings`: the order, its newest attempt, the target, the proved commit ([0028](0028-a-merge-lands-the-proved-commit.md)) and the home commit. The record is kept when the fast-forward reports a failure, because `wt` can fail after the target has moved. The conditions below ignore it while the target lacks the commit.

A later merge of an unmerged order finishes that landing only if all of these hold:

- the order is not cancelled;
- the recorded attempt is still the order's newest;
- the order's branch is still at the recorded commit;
- the recorded target still exists and holds that commit, however far it has advanced.

It then records the order as merged at that commit and home commit and cleans up, without a rebase, a check or a question to the owner. This comes before the current policy is read. It finalizes a landing and never authorizes one: in every other case the merge takes the guarded path.

This covers every order that lands on the default branch: standalone orders, one-order features ([0063](0063-one-plan-and-warm-implementers-for-a-feature.md)), landing orders and owner-gated orders. Slices keep their own record ([0052](0052-slices-land-on-a-feature-branch.md)), and the count of landings for full runs ([0085](0085-periodic-full-checks-and-integration-repairs.md)) is unchanged. ADR 0040's one restart, and who may approve or merge, are unchanged.

## Consequences

- The schema version rises, so a rollback to the previous release needs its backup ([0082](0082-installations-run-owner-selected-releases.md)).
- A merge killed under earlier code has no record and is not recovered.
- If the killed merge's `wt step push` moves the target only after the restart has looked, the guarded path runs.
- A merge killed, or failed, before the move leaves its record. If the recorded branch commit later reaches the target by another hand while the other conditions still hold, it is taken as this landing. That commit had passed every guard.
- With layered checks, a landing whose fast-forward reported a failure after the target moved is finished but, as before, not counted towards the next full run.

## Alternatives considered

- An empty diff, or ancestry alone: would merge orders that never passed their guards.
- Columns on `merges`: a second death removes the row. Columns on `orders`: they change the record of every order for a state that only a merge has.
- `full_check_landings`: it exists only with layered checks.
