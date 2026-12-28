# 0093: The owner cancels a whole feature after confirming it

- Status: proposed
- Date: 2026-12-28
- Supersedes: [0057](0057-cancellation-releases-lead-waits.md)
- Affects: [0032](0032-the-curator-turns-a-request-into-work-orders.md) and [0037](0037-a-lead-orders-the-queue.md), for an order that waits for a cancelled one.
- Related: [0052](0052-slices-land-on-a-feature-branch.md) and [0053](0053-a-tester-fixer-finishes-a-feature.md) for slices and landing orders, [0054](0054-the-roster-groups-a-features-orders.md) for the roster, [0056](0056-owner-holds-and-uncounted-stops.md) for holds and stops, [0063](0063-one-plan-and-warm-implementers-for-a-feature.md) for one-order features.

## Context

The owner can give up a standalone order ([0057](0057-cancellation-releases-lead-waits.md)), but not a feature, in whole or in part. A feature is several orders that only make sense together, and naming one of them must not end the others by surprise.

Other orders may wait for a cancelled one, which will never merge. The lead's waits ([0037](0037-a-lead-orders-the-queue.md)) only avoid rework between orders that may touch the same code. A required wait ([0032](0032-the-curator-turns-a-request-into-work-orders.md)) and the `until` of the owner's hold ([0056](0056-owner-holds-and-uncounted-stops.md)) say that the waiter must not go on without that order's change.

## Decision

**Only the owner cancels, with `churn cancel <order id> [--yes]`.** It takes an order that is not merged or cancelled. A refusal changes nothing.

**A standalone order is cancelled at once.** `--yes` has no effect on it.

**A feature is cancelled as a whole, after the owner confirms it.** This is a one-order feature, or every unfinished slice and the landing order of a sliced one, through any of them. Without `--yes`, the command lists them and changes nothing. With `--yes`, the set is read and cancelled in one transaction. Cancelling part of a feature is not possible.

**A merge or a landed slice limits it.** A merge that has not ended on any member, also a dead one, refuses the cancel. A merged slice is refused as the named order, with the order to name instead. Merged slices stay as they are.

**Cancellation is terminal.** A cancelled order is not reopened, blocked, held, or given a task, an attempt or an input. Its running attempts are stopped with the cause `cancel`, which spends no attempt ([0056](0056-owner-holds-and-uncounted-stops.md)). Its queued start, its hold and its own waits are removed. Its branch and worktree are kept.

**The waits for a cancelled order end by their kind.**

- The lead's waits for it are dropped.
- Required waits for it stay. `churn release` does not lift them: the work needs a replacement or replanning.
- A hold until it stays. `churn release <waiter>` removes it.

The command prints the orders it woke and, for each order that still waits, every cause. For a feature it also prints the cancelled orders.

**The lead is not asked again.** Cancellation starts no run of the lead and adds no outbox event of its own ([0043](0043-the-outbox-holds-outward-events.md)); a stopped attempt still gets `attempt.ended`. An open waiter with nothing left to wait for gets an automatic wake. The wake gives an unsettled input to the foreman, as any wake does, and starts a queued start.

**A lost wake is recovered.** The transaction that drops a lead's wait also marks the waiter (`orders.lead_wait_cancelled`). Dispatch and reconcile treat a marked order as one that waited for a merge, so they find its queued start or unsettled event.

**The roster shows each feature's `state`**, which is that of its landing order.

## Consequences

- The owner can give up an order or a feature without holding back the orders that the lead only sequenced after it.
- A required waiter stays until the owner replaces or replans it.
- If the wake of a waiter is lost, the next `churn reconcile` finds it. While workers are busy, its queued start waits for the end of an attempt, as any queued start does.
- Branches and worktrees of cancelled orders accumulate until the owner removes them.
- What a merged slice put on its feature branch stays there.

## Alternatives considered

- **Cancel a feature without confirmation.** One command less. It lost because one order's id would end others that the owner did not name.
- **Cancel one slice.** It lost because the feature's landing order could then never verify the whole feature.
- **Drop all waits.** No waiter is stranded. It lost because a waiter would start without the change it requires or the owner held it for.
- **Keep all waits.** It needs no distinction. It lost because the lead's waits would hold orders for a merge that cannot come.
- **Cancel the waiters too.** Nothing is left waiting. It lost because it discards work that the owner did not give up and that may only need replanning.
