# 0091: A reply to an order that waits for the owner's merge sends it back

- Status: proposed
- Date: 2026-12-28
- Supersedes: [0055](0055-blocked-orders-name-the-owner-action.md). It changes [0063](0063-one-plan-and-warm-implementers-for-a-feature.md) and [0086](0086-follow-up-reviews-check-findings-and-fixes.md) only as said below.
- Related: [0027](0027-intake-wakes-and-the-foremans-three-tools.md), [0028](0028-a-merge-lands-the-proved-commit.md), [0044](0044-a-key-makes-a-command-run-once.md), [0049](0049-a-review-approves-each-change.md), [0078](0078-delegated-factory-authority.md), [0083](0083-owner-gates-for-reviewed-changes.md)

## Context

[ADR 0055](0055-blocked-orders-name-the-owner-action.md) refused a reply to an order that waits for the owner's merge, so that no reply could pass for an approval. The owner then could not ask for a change after reading the diff: they merged it, or left it blocked (owner's request, 2026-12-28).

## Decision

**Kept from ADR 0055.** A block stores the owner's step in `orders.owner_action`, as `{ "action": ..., "next": "..." }`, with the action `{ "kind": "merge", "protectedPaths": [...] }` or `{ "kind": "reply" | "release" | "fix" }`. An ordinary block is `reply` and a failed merge is `fix`. The stored reason stays the diagnostic, and no consumer parses it. The step lives as long as the block. A blocked row of the earlier code has no step: the two whole owner-only reasons that the factory wrote are `merge`, and any other is `reply`.

**A reply at any owner-merge stop is a revision,** by one rule, whatever stopped the merge. It is owner input, so the count of rejections starts again (ADR 0049). It approves and lands nothing. Its event keeps the number of the order's newest task.

**No merge passes until the revision is done,** the owner's included. It needs a task, newer than the revision, that passed and is not a review; in a one-order feature, the tester-fixer's. An order that has had a review, and is neither a one-order feature nor a landing order, also needs a completed review after that task.

**It is refused while the owner's own merge has not ended,** a killed one included, because a reconcile starts that again. Blank words are refused too. Nothing is recorded in either case.

**`next` names the commit and both commands:** the read-only `git diff`, `churn merge <id>`, and `churn say <id> --text-file <file>` to send it back.

**Exceptions.** To ADR 0086: while a revision is open, a review after an approval gets the previous report and the fix diff. Every review after a revision gets the owner's directions, also once the revision is done. To ADR 0063: a revision of a one-order feature adds one more tester-fixer task and no second review. That task's brief says that the owner's directions win over the earlier review.

**Unchanged:** who may land a change, the owner gate (ADR 0083), and grants, which still cannot reopen a merge stop (ADR 0078).

## Consequences

- The owner can send a change back from the stop where they read it.
- A reply is never approval. Approving words sent with `churn say` are taken as a direction to revise.
- Cost: the owner cannot withdraw a revision and merge the old diff.
- Cost: each revision costs worker runs, and for an ordinary reviewed order another review.

## Alternatives considered

- **Take a reply as approval.** Only the owner's merge lands a protected path.
- **A separate command to send back.** `churn say` already carries the owner's words to an order.
- **Let the merge ignore an unfinished revision.** An earlier approval would then land the change that was sent back.
