# 0040: A dead merge is started again

- Status: accepted
- Date: 2026-12-26
- Supersedes: nothing. It ends these consequences, whose ADRs' decisions stand:
  - Of [0030](0030-merges-wait-in-line-and-a-failed-merge-is-an-event.md): "A merge that dies while it waits, such as at a reboot, is not started again. The owner gives the command."
  - Of [0034](0034-the-roster-shows-a-foremans-merge.md) (already superseded by 0039): "A merge that died is still not started again." and the one that begins "A killed merge leaves its row behind."
  - Of [0039](0039-the-roster-shows-every-merge.md): "A merge that died is still not started again." and the one that begins "If the system reuses a killed merge's pid".

## Context

A merge process that died, such as at a reboot, left its order standing until the owner noticed and gave the command again. ADR 0039 records who asked for each merge, which a restart needs.

## Decision

**Reconcile starts a dead merge again, as whoever asked for it.** `sf reconcile`, `sf roster`, `sf start` and every wake reconcile. A foreman's merge that is restarted still never lands a change to a protected path.

A merge that died waiting is restarted any number of times. One that died after its turn came is restarted once. Any death after that blocks the order with a reason, and a new command starts the count afresh.

A merged order is never blocked. A death during its clean-up gets one restart; after that `sf merge` finishes it.

A merge is live only if its pid has the start time stored with it. The table `merges` gains `started` and `restarted`.

## Consequences

An interrupted merge finishes without the owner. The costs:

- Nothing is noticed until something runs reconcile, because there is no daemon (ADR 0025).
- The restarted merge joins the back of the line and keeps `askedAt`.
- A kill in the middle of a rebase can leave the worktree in a state that makes the restarted merge block the order.
- A check that was running when its merge was killed may run on beside the restarted merge's check.
- A row written by the earlier code has no start time and is judged by its pid alone.

## Alternatives considered

- **A lock held by the merge process.** A merge that was just started does not hold it yet.
- **Restart without a limit.** A check that kills the machine would do so each time.
- **Leave it to the owner.** The order stands until the owner notices.
