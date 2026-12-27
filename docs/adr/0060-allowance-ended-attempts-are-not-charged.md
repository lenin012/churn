# 0060: An attempt that the allowance ended is not charged

- Status: proposed
- Date: 2026-12-26

## Context

A worker that reaches the subscription's limit ends as `no_report`, `over_minutes` or `lost`. That spends one of the task's attempts and wakes the foreman, which can start another into the same window ([usage allowance spike](../../spikes/usage-allowance/REPORT.md), "At a limit mid-run"). The owner decided that an attempt ended by the allowance is not charged ([roadmap](../roadmap/roadmap.json), `usage-allowance`).

## Decision

**The allowance ended a Claude attempt only if all of this holds:**

- the attempt did not report;
- the last model record of its transcript is a final, structured API error whose quota object has `status: "rejected"`, a `resetsAt` and a window below;
- no model output follows it.

| Window in the transcript | Stored `window` |
|---|---|
| `five_hour` | `session` |
| `seven_day` | `weekly_all` |

A model-specific or unknown window, or any other missing evidence, is charged as today. Status 429, `rate_limit` or the message's text is not enough.

**A confirmed ending is stored beside the result.** `attempts.allowance` and the `allowance` field of `attempt-result.json` hold the normalized `{window, resetsAt}`, with `resetsAt` as an ISO 8601 time. `result` keeps its value: `no_report`, `over_minutes` or `lost`. The counts of used attempts skip an attempt with `allowance`.

**It holds new starts.** The hold of [0059](0059-admit-workers-by-subscription-allowance.md) is recorded for the rejection's window before the attempt is settled, so a cached reading cannot restart the task. It stays until a fresh reading, taken after the reset, is below `holdPercent`. Time alone does not end it.

**It starts no foreman.** The transaction that settles the attempt inserts its end event already settled.

- A retry that the foreman's order is eligible for is queued under that event, and starts as any queued start of [0059](0059-admit-workers-by-subscription-allowance.md) does.
- A direct attempt is recorded only.

**The third one blocks.** The third confirmed ending of one task since the owner's last input is still not charged, but queues no retry: it blocks the order, and the block names what the owner can do about it. This guards against a wrong classification.

**A dead wrapper reaches the same outcome.** Reconcile first stops the orphaned attempt's agent process group, found by identity as in [0056](0056-owner-holds-and-uncounted-stops.md), and only then reads the transcript and settles the attempt.

**The work stays.** Unfinished changes remain uncommitted in the worktree: nothing is stashed, reset or committed. The next worker's brief says that they are the unfinished work of the attempt that the allowance ended. The wrapper ends a waiting Claude session as it does today.

**An owner's stop comes first.** An attempt the owner stopped stays `stopped`, keeps its cause and resumes only as [0056](0056-owner-holds-and-uncounted-stops.md) says, even if its transcript shows a rejection. An owner's hold on the order also holds its queued retry.

This changes, for a confirmed ending only:

- [0026](0026-the-foreman-is-pi-run-per-event.md) and [0027](0027-intake-wakes-and-the-foremans-three-tools.md): the end of the attempt runs no foreman and is not charged.
- [0031](0031-a-work-order-waits-for-a-free-worker.md): a start is queued without the foreman asking, and can wait while no attempt runs.

[0012](0012-journal-and-transcripts.md) keeps pointers to transcripts. The transcript now also decides the charge.

## Consequences

- A limit reached in the middle of work costs the order no attempt and no foreman run.
- A limit on one model's window is still charged.
- A task whose limit is really reached three times blocks, and waits for the owner.
- The transcript's format is undocumented. If it changes, the attempt is charged as today.
- The evidence is `five_hour` records from outside the factory. None was compared with a real throttle, so a throttle could be taken for exhaustion.
- The next attempt starts in a worktree with unfinished changes.

## Alternatives considered

- **Charge it as today.** It needs no transcript reading. It lost because the task did not fail, and three such endings use up its attempts.
- **Take any 429 or `rate_limit` error.** It catches more records. It lost because it does not separate exhaustion from a throttle.
- **Trust the reset time.** It needs no second reading. It lost because a passed reset is not proof of headroom.
- **Commit or stash the unfinished changes.** The next attempt would start clean. It lost because a worker does not commit, and a stash is shared by all worktrees.
