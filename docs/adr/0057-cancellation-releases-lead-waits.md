# 0057: Cancelling a standalone order releases the lead's waits and keeps the others

- Status: proposed
- Date: 2026-12-26
- Affects: [0032](0032-the-curator-turns-a-request-into-work-orders.md) and [0037](0037-a-lead-orders-the-queue.md), for an order that waits for a cancelled one.
- Related: [0043](0043-the-outbox-holds-outward-events.md) for the outbox, [0056](0056-owner-holds-and-uncounted-stops.md) for holds and stops.

## Context

The work order "Let the owner hold, release, cancel and re..." needs the owner to give up an order. Other orders may wait for it, and it will never merge. The lead's waits ([0037](0037-a-lead-orders-the-queue.md)) only avoid rework between orders that may touch the same code. A required wait ([0032](0032-the-curator-turns-a-request-into-work-orders.md)) and the `until` of the owner's hold ([0056](0056-owner-holds-and-uncounted-stops.md)) say that the waiter must not go on without that order's change.

## Decision

**Only the owner cancels, with `sf cancel <order id>`.** It takes a standalone order that is not merged or cancelled and has no merge that has not ended, also a dead one. A slice of a feature (`feature_slices`) and a feature's landing order (`features.landing_order_id`) are refused. A refusal changes nothing.

**Cancellation is terminal.** A cancelled order is not reopened, blocked, held, or given a task, an attempt or an input. Its running attempts are stopped with the cause `cancel`, which spends no attempt ([0056](0056-owner-holds-and-uncounted-stops.md)). Its queued start, its hold and its own waits are removed. Its branch and worktree are kept.

**The waits for a cancelled order end by their kind.**

- The lead's waits for it are dropped.
- Required waits for it stay. `sf release` does not lift them: the work needs a replacement or replanning.
- A hold until it stays. `sf release <waiter>` removes it.

The command prints the orders it woke and, for each order that still waits, every cause.

**Nothing is decided again.** The foreman is not asked about a waiter, and cancellation adds no outbox event of its own ([0043](0043-the-outbox-holds-outward-events.md)); a stopped attempt still gets `attempt.ended`. An open waiter with nothing left to wait for gets an automatic wake, which only starts the queued start of an order worked by hand. Recovery is that of normal dispatch and reconcile.

## Consequences

- The owner can give up an order without holding back the orders that the lead only sequenced after it.
- A required waiter stays until the owner replaces or replans it.
- If the wake of a waiter is lost, an unhandled input is found by the next `sf reconcile`. A queued start with nothing else to wake it waits until an attempt ends, or for `sf wake`.
- Branches and worktrees of cancelled orders accumulate until the owner removes them.
- A feature cannot be cancelled, in whole or in part.

## Alternatives considered

- **Drop all waits.** No waiter is stranded. It lost because a waiter would start without the change it requires or the owner held it for.
- **Keep all waits.** It needs no distinction. It lost because the lead's waits would hold orders for a merge that cannot come.
- **Cancel the waiters too.** Nothing is left waiting. It lost because it discards work that the owner did not give up and that may only need replanning.
