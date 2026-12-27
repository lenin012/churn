# 0062: The owner's merge proves changed checks from the commit that lands

- Status: proposed
- Date: 2026-12-27
- Supersedes: nothing. It would extend, for the owner's merge into the default branch only, how [0028](0028-a-merge-lands-the-proved-commit.md) and [0048](0048-named-tests-at-the-station-full-checks-at-merge.md) select checks from the target's declarations alone.
- Related: [0061](0061-bootstrap-a-factory-from-a-static-starter.md) (proposed), whose first order replaces placeholder checks.

## Context

A merge takes its check declarations from the target's checkout. So a change to them lands on a proof of the old ones. A worker's bare `sf check` also runs the declared commands, not the new ones ([0033](0033-a-worker-runs-checks-and-a-pass-is-proof.md)), and a placeholder check passes whatever the repository holds. Nothing proves a new command before it lands.

## Decision

This is the plan. The merge does not do it yet.

**At the owner's merge into the default branch,** the merge compares the target's check declarations with those of the exact rebased candidate.

- Each new or changed declaration is run as the candidate declares it, on that exact commit.
- Each pass is recorded as a proof tied to that commit. A rebase gives a new commit, which is proved again.
- On any failure, nothing lands.

**A new or changed `runFiles` is exercised too.** The merge runs its command on one tracked file of the candidate that matches the candidate's glob and is eligible for selection. The choice is deterministic. With no such file, the merge is blocked.

Proposed details, consistent with the decisions above:

- A declaration is changed when any of its fields differs.
- A check that the candidate removes stays required for that landing, as the target declares it.
- The file for `runFiles` is the lexically first eligible one.

**The target keeps its authority** over protected paths, the merge policy, the account, and the review requirement. The rules of review ([0049](0049-a-review-approves-each-change.md), proposed) and of the foreman's merge ([0030](0030-merges-wait-in-line-and-a-failed-merge-is-an-event.md)) do not change.

**A slice's landing on its feature target stays without a check** ([0052](0052-slices-land-on-a-feature-branch.md), proposed), even if it changes declarations. They are proved at the owner's merge into the default branch ([0053](0053-a-tester-fixer-finishes-a-feature.md), proposed).

## Consequences

- A changed check has run on the commit that carries it before that commit is on the default branch.
- Cost: the owner's merge runs the candidate's commands, in the owner's environment. The owner should read the diff first.
- Cost: a pass shows that a command exits 0, not that it checks anything. A weakened command passes.
- Cost: one file shows that `runFiles` starts and passes on that file, not that it handles every file.
- A foreman's merge keeps the target's checks. The protection of `.factory/**` is what sends a change of checks to the owner; a factory that does not protect it gets no such proof from the foreman.
- An implementer's rules do not change ([0051](0051-an-implementer-runs-only-the-typecheck.md)).

## Alternatives considered

- **A separate diagnostic run before the merge.** It is not bound to the commit that lands, which a rebase can change.
- **Checks that a worker runs.** A worker runs the old declarations, and for some roles only a part of them.
- **Proof with the old checks only.** It is what happens now, and says nothing about the new commands.
- **Trust the whole candidate configuration.** The candidate could then change its own protected paths, policy, account, or review requirement as it lands.
