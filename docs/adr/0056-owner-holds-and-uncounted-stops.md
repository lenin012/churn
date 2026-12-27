# 0056: An owner's stop ends an attempt without spending a retry

- Status: proposed
- Date: 2026-12-26

## Context

The work order "Let the owner hold, release, cancel and re..." needs the owner to stop a running attempt. An attempt otherwise ends when its worker exits or a limit stops it ([0025](0025-no-daemon-tables-events-herdr-app.md)), and that spends one of the task's attempts and wakes the foreman. A stopped attempt's processes may also outlive the stop, so its worker slot and worktree cannot be given away at once. This ADR covers the stop only, not the commands that ask for it.

## Decision

**An attempt stopped by the owner has the result `stopped`**, and `stopped_by` keeps the cause, `hold` or `cancel`. The first cause stays. An attempt that reported and whose proofs still run can be stopped too.

**A stop has two phases.**

1. The stop is recorded, with no end time. The task stays running, so the attempt keeps its worker slot and its order's worktree, and no new attempt of the order is claimed.
2. Once nothing of the attempt runs, it is settled: it gets its end time and its task waits again.

**What runs is found by identity.** Terminals are found by the labels `sf.state` and `sf.attempt`, so a stop cannot reach another project's terminal. The attempt records its latest process group, of the agent or of a check, with the start time of the group's leader. A group is signalled only while that leader is the recorded one. A stop that cannot finish is tried again by the reconcile that already runs.

**A stopped attempt is history and nothing more.** It is kept, but it spends no attempt of its task, starts no foreman, does not fail the task, and records no approval, proof or pass.

This is a limited exception to [0025](0025-no-daemon-tables-events-herdr-app.md): the owner's stop also ends an attempt. Under [0043](0043-the-outbox-holds-outward-events.md), `attempt.ended` is written at settlement, with the state `stopped`. Under [0031](0031-a-work-order-waits-for-a-free-worker.md), the queue is woken after settlement, not when the stop is recorded.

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
