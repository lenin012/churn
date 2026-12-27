# 0056: An owner's stop ends an attempt without spending a retry

- Status: proposed
- Date: 2026-12-26

## Context

The work order "Let the owner hold, release, cancel and re..." needs the owner to stop a running attempt. An attempt otherwise ends when its worker exits or a limit stops it ([0025](0025-no-daemon-tables-events-herdr-app.md)), and that spends one of the task's attempts and wakes the foreman. A stopped attempt's processes may also outlive the stop, so its worker slot and worktree cannot be given away at once. The owner also needs a hold that keeps an order from going on until they lift it or another order merges. This ADR covers the stop and the hold, not cancelling an order.

## Decision

**An attempt stopped by the owner has the result `stopped`**, and `stopped_by` keeps the cause, `hold` or `cancel`. The first cause stays. An attempt that reported and whose proofs still run can be stopped too.

**A stop has two phases.**

1. The stop is recorded, with no end time. The task stays running, so the attempt keeps its worker slot and its order's worktree, and no new attempt of the order is claimed.
2. Once nothing of the attempt runs, it is settled: it gets its end time and its task waits again.

**What runs is found by identity.** Terminals are found by the labels `sf.state` and `sf.attempt`, so a stop cannot reach another project's terminal. The attempt records its latest process group, of the agent or of a check, with the start time of the group's leader. A group is signalled only while that leader is the recorded one. A stop that cannot finish is tried again by the reconcile that already runs.

**A stopped attempt is history and nothing more.** It is kept, but it spends no attempt of its task, starts no foreman, does not fail the task, and records no approval, proof or pass.

This is a limited exception to [0025](0025-no-daemon-tables-events-herdr-app.md): the owner's stop also ends an attempt. Under [0043](0043-the-outbox-holds-outward-events.md), `attempt.ended` is written at settlement, with the state `stopped`. Under [0031](0031-a-work-order-waits-for-a-free-worker.md), the queue is woken after settlement, not when the stop is recorded.

**The owner holds an order with `sf hold <order id> [--until <order id>]`.** The hold is a row of the `holds` table, with its owner, its time and its `until`, apart from the lead's and the required waits of the order. A new hold replaces the old one. It stops the order's attempts as above.

- Merged and cancelled orders are refused, and so is an order with a merge that has not ended, also a dead one. A refusal changes nothing.
- `until` must be another order of the same project. A missing or cancelled one is refused, and so is one that makes a cycle of waits. One that has already merged makes no hold and stops nothing. A target that is cancelled later leaves the hold in place until the owner releases it.

**A held order does not go on.** No attempt of it is claimed: a manual start is refused and the foreman's is queued. No wake, queue or lead run selects it, its events stay unsettled, and it is not blocked for being idle. A merge is refused for the hold only when nothing else refuses it, and a foreman's merge decision is then deferred, not lost. The lead sees `until` as a wait, and neither the lead nor the foreman can clear the hold.

**A hold ends by release or by expiry.** `sf release <order id>` ends it and also overrules the lead ([0037](0037-a-lead-orders-the-queue.md)). Expiry is the merge of `until`, and it clears only the hold. Neither answers a block or removes a required wait.

**Stopped work resumes once.** `holds.resume` keeps, for each task that was stopped, its number, note and event; an attempt without a stored event gets a settled one. The task is queued at the release or expiry, not at the hold, and only once the order is open, its stop is settled and no task of it runs or is queued. A task that is claimed or queued some other way leaves the list. A blocked order keeps the list until a later release or task end finds it open.

**A release also restarts an order worked by hand.** Its stopped task starts again by itself, although the plan told the owner that it would not. An automatic wake, after a release, an expiry, the queue or a lead run, only starts the queued task of such an order; `SF_AUTO_WAKE` marks these wakes. The owner's `sf wake` handles its events as [0027](0027-intake-wakes-and-the-foremans-three-tools.md) says.

**The roster shows the hold and the stop.** `sf roster --json` gives each order `hold: { by, at, until }`, with `until: null` for a manual hold, or `hold: null`. A hold does not change the order's `state`. While an order is held, `ownerAction` is `{ "kind": "release" }` ([0055](0055-blocked-orders-name-the-owner-action.md)); the stored block is unchanged, so its own step returns when the hold ends. Each attempt has `stoppedBy`, the cause of its stop or null.

## Consequences

- The owner can stop work without losing a retry, and a worker slot is not reused while the old processes run.
- An `sf` from before the migration refuses the database.
- A group whose leader is gone but that still has processes is not signalled. It holds the slot until someone ends it.
- A process that leaves its group is not tracked, and neither is a `git commit` of the wrapper that is interrupted with it.
- An attempt already running at the migration has no recorded group, so a stop can end only what its terminal holds.
- After a crash, a pending stop waits for the next reconcile.

## Alternatives considered

- **Settle at once and clean up later.** It needs one phase. It lost because a new attempt could share the worktree with processes that still write to it.
- **End it as `lost`.** It needs no new result and no table rebuild. It lost because it spends a retry and wakes the foreman for something the owner did.
