# 0099: With layered checks, merges get bounded priority in the test line

- Status: proposed
- Date: 2026-12-28
- Changes in part [0050](0050-each-project-has-one-test-line.md), for projects with layered checks.

## Context

With layered checks an ordinary merge leaves out the `full` checks ([0084](0084-layered-checks.md)), so its gate is short. The test line is also taken by diagnostic runs, such as a tester-fixer's ([0053](0053-a-tester-fixer-finishes-a-feature.md)) or an integration worker's ([0085](0085-periodic-full-checks-and-integration-repairs.md)), which can be long. In first-in order a short merge gate waits behind several of them.

## Decision

A ticket of the line is a merge or a diagnostic. **Priority exists only with layered checks.** Without them the line is mixed first in, first out. Each class always keeps its ask order.

**At most two priority merges are granted the turn ahead of the oldest live waiting diagnostic.** The bound counts actual new grants, not elapsed time. A turn that was already granted, a poll and a reservation do not count. The next diagnostic starts its own count.

**The holder is never displaced,** neither between its checks nor while the group of a dead runner's check ends.

**A merge's class is fixed when it is asked,** and a restart of a dead merge asks again. If the factory does not load at a restart, the class is the one without priority. A merge without priority goes before a diagnostic only if it joined first.

**The stored shape** is three columns of `test_line`: `merge` (NULL for a diagnostic, `fifo` or `priority`), `granted`, and `merges_ahead`, the count kept on each diagnostic. A recorded group also marks a holder. The migration marks the merges already in line `fifo`.

**`linePlace` is a read-only projection** of the grant order of the current tickets. It predicts no arrivals and leaves out a dead ticket of which nothing runs.

Unchanged: who joins the line (slices and periodic full runs stay out), the gate's checks, gate timing and the reports. Waiting is not merge-gate time.

## Consequences

- A short merge gate no longer waits behind every diagnostic that asked first.
- A diagnostic can wait for two merges that asked after it.
- A merge can still wait behind a diagnostic that joined after it, once two priority merges have gone ahead.
- After a change of the switch, tickets already in line keep their old class.
- The schema version rises, so a rollback to an earlier release needs `--restore-backup` ([0082](0082-installations-run-owner-selected-releases.md)).
- A runner of the earlier code that is still in line during an upgrade does not record `granted`. Its turn shows only once it records a group, so until then `linePlace` can be wrong. The repository lock still keeps turns from overlapping.

## Alternatives considered

- Absolute merge priority: a steady stream of merges would starve diagnostics.
- A bound on elapsed time: it depends on how long checks take, and a long holder would use it up without any merge going ahead.
- Stopping a running diagnostic for a merge: its work would be lost and run again.
- Reading the switch at each grant: the waiting runners and the roster do not load the definition, and tickets would change order while in line.
