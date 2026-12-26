# 0052: A feature's slices land on a feature branch

- Status: proposed
- Date: 2026-12-26
- Supersedes: nothing. For the slices of an enrolled feature only, it replaces parts of five ADRs; the rest of each stays, and so does all of each for other work orders:
  - Of [0023](0023-an-approval-covers-one-change.md): only the default branch is a merge target.
  - Of [0028](0028-a-merge-lands-the-proved-commit.md): a merge lands only a commit that its checks passed on.
  - Of [0030](0030-merges-wait-in-line-and-a-failed-merge-is-an-event.md): one merge at a time for each repository.
  - Of [0032](0032-the-curator-turns-a-request-into-work-orders.md): the merge that a waiting order waits for is one into the default branch.
  - Of [0048](0048-named-tests-at-the-station-full-checks-at-merge.md): every declared check must have a proof that a merge made.
- Affected by [0053](0053-a-tester-fixer-finishes-a-feature.md) (proposed).

## Context

Each slice of a feature is a work order that lands on the default branch, so that branch holds a feature in part, and each slice pays the full gate. The owner's request: land reviewed slices on a branch of their feature, and leave live enrollment off until a feature can be completed.

## Decision

**A slice's target is its feature's target,** a branch `sf-feature/<title>-<request>`. Only a factory with a review stage may enroll a feature or land a slice.

**The target's base** is the default branch's commit when the first slice starts. It is recorded once, and the branch is made there. A target that lacks its base is refused, and so is one that is missing after a slice landed: it is not made again.

**A slice starts, is reviewed, rebases and fast-forwards against that target.** A conflict is the conflict commit of ADR 0030 on that target, and the resolution needs a review.

**A slice's merge runs no check and joins no test line.** It needs a current approval: the newest review approved the change as it is against the target.

**Landings on one target are serial.** Landings on different targets, and merges into the default branch, do not wait for them.

**A foreman's merge still refuses a protected path.** Only the owner's merge lands it.

**The commit is recorded before the target moves,** so a merge that is run again after a kill knows that it landed.

**A landed slice is `merged`,** which releases the orders that wait for it. The default branch is not touched.

**Live enrollment stays off.** No command enrolls a feature until completion works.

## Consequences

- The default branch gets none of a feature until it is complete, and independent slices do not wait for checks or for each other's review.
- Cost: an unproved commit lands on the target. Broken tests surface at feature completion.
- Open: an order outside the feature that waits for a slice may be released before the default branch has that slice.
- Cost: a slice's landing writes no memory page.
- Open: `sf check test` still picks files against the default branch.
- Until completion exists, nothing carries a target to the default branch.

## Alternatives considered

- **Keep landing each slice on the default branch.** It is what this replaces.
- **Run the full gate at each slice.** The feature is proved again before it reaches the default branch, and each slice would wait in the test line.
- **Take the repository's lock for a slice.** A slice would wait behind another order's checks, though it runs none.
- **Make a missing target again from the base.** It would silently drop the slices that had landed on it.
