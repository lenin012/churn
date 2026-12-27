# 0060: An attempt that the allowance ended is not charged

- Status: proposed
- Date: 2026-12-26

## Context

A worker that reaches the subscription's limit ends as `no_report`, `over_minutes` or `lost`. That spends one of the task's attempts and wakes the foreman, which can start another into the same window ([usage allowance spike](../../spikes/usage-allowance/REPORT.md), "At a limit mid-run"). The owner decided that an attempt ended by the allowance is not charged ([roadmap](../roadmap/roadmap.json), `usage-allowance`).

## Decision

**The allowance ended an attempt only if all of this holds:**

- the attempt did not report;
- the last model record of its transcript is an API error whose quota object has `status: "rejected"` and a `resetsAt`;
- no model output follows it.

Status 429, `rate_limit` or the message's text is not enough. Anything else is charged as today.

**A confirmed ending** spends no attempt, starts no foreman, and queues the task again. If the wrapper dies, reconcile reaches the same outcome.

**It holds new starts.** The hold of [0059](0059-admit-workers-by-subscription-allowance.md) stays until a fresh reading, taken after the reset, is below `holdPercent`. Time alone does not end it.

**The work stays.** Unfinished changes remain uncommitted in the worktree: nothing is stashed, reset or committed. The wrapper ends a waiting Claude session as it does today.

**An owner's stop comes first.** An attempt the owner stopped stays `stopped`, keeps its cause and resumes only as [0056](0056-owner-holds-and-uncounted-stops.md) says, even if its transcript shows a rejection.

This changes, for a confirmed ending only:

- [0026](0026-the-foreman-is-pi-run-per-event.md) and [0027](0027-intake-wakes-and-the-foremans-three-tools.md): the end of the attempt runs no foreman and is not charged.
- [0031](0031-a-work-order-waits-for-a-free-worker.md): a start is queued without the foreman asking, and can wait while no attempt runs.

[0012](0012-journal-and-transcripts.md) keeps pointers to transcripts. The transcript now also decides the charge.

## Consequences

- A limit reached in the middle of work costs the order no attempt and no foreman run.
- The transcript's format is undocumented. If it changes, the attempt is charged as today.
- The evidence is `five_hour` records from outside the factory. None was compared with a real throttle, so a throttle could be taken for exhaustion.
- The next attempt starts in a worktree with unfinished changes.
- Open risk: nothing bounds how often one task can end this way. The spike proposes blocking after three such endings; that is not decided.

## Alternatives considered

- **Charge it as today.** It needs no transcript reading. It lost because the task did not fail, and three such endings use up its attempts.
- **Take any 429 or `rate_limit` error.** It catches more records. It lost because it does not separate exhaustion from a throttle.
- **Trust the reset time.** It needs no second reading. It lost because a passed reset is not proof of headroom.
- **Commit or stash the unfinished changes.** The next attempt would start clean. It lost because a worker does not commit, and a stash is shared by all worktrees.
