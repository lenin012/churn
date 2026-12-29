# 0050: Each project has one test line

- Status: proposed
- Date: 2026-12-26
- Supersedes: nothing. It ends these consequences, whose ADRs' decisions stand:
  - Of [0030](0030-merges-wait-in-line-and-a-failed-merge-is-an-event.md): "The lock is not first come, first served."
  - Of [0040](0040-a-dead-merge-is-started-again.md): "A check that was running when its merge was killed may run on beside the restarted merge's check." It stays true only for a process that left the check's group.
- Affected by [0053](0053-a-tester-fixer-finishes-a-feature.md) (proposed).
- Changed in part by [0099](0099-bounded-merge-priority-in-the-test-line.md) (proposed), for projects with layered checks: the order between merges and diagnostics. The order within each class, the repository lock and the dead-runner rule stay.

## Context

The full suite runs at merge (ADR 0048), and runs that overlap compete for one machine. The repository lock of ADR 0030 lets one merge run at a time, but not in the order they asked, and it is freed when a merge dies although that merge's check may run on (ADR 0040). The owner decided on 26 Dec that each project has its own test line (`docs/roadmap/roadmap.json`, `feature-line`).

## Decision

The runtime enforces the line for final landings. Tester-fixer runs do not join it yet.

**Final landings take turns, first in, first out.** A final landing is the owner's or the foreman's merge into the merge target. A queue in the project's own database (ADR 0035) gives the turns, and the merge that has the turn also takes the repository lock of ADR 0030. Separate projects never wait on each other.

**Tester-fixer runs will share the line.** A worker's `sf check`, the spiker's runs, and a landing only on a branch stay out of it.

**A dead runner keeps its turn until its check's process group has stopped.** The line records the start time of the group's leader. It signals the group only if the leader with that id has the recorded start time. A live leader with another start time proves that the group has ended, because the system does not reuse the id of a group that exists: the line signals nothing and frees the turn. With no leader to compare, it signals nothing and waits while the group may still exist.

**A restarted merge joins the back of the line** (ADR 0040).

**The roster shows the place in line.** Each work order in `sf roster --json` has `linePlace`: 1 for the order that has the turn, the next numbers for those that wait, and null for an order that is not in line.

**The line replaces no guard of a landing.** The ref update keeps its own protection, which refuses a target that moved. In its turn a merge still rebases, runs the install, the typecheck and the full suite, fast-forwards the target to exactly the proved commit, and retries when the target moved (ADRs 0028 and 0048).

## Consequences

- Merges land in the order they asked, and a killed merge's check no longer runs beside the next one.
- Cost: a check's group that outlives its runner and may not be signalled stops the project's line until it ends.
- Cost: a process that leaves its group, such as by starting its own session, is not seen. It can run on beside the next turn.
- Cost: a restarted merge loses its place.
- Cost: two projects may run their suites at once on one machine.

## Alternatives considered

- **The repository lock alone.** It gives no order and no place to show.
- **One line for the machine.** It would stop suites of different projects from overlapping, but projects share nothing in state (ADR 0035).
- **Free the turn when the runner dies.** Its check would overlap the next one.
- **Signal the recorded group by its id alone.** The system reuses ids, so the signal could hit an unrelated process.
