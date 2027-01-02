# 0110: The owner may restore the time of earlier landings

- Status: proposed
- Date: 2026-12-29
- Supersedes: nothing. It replaces one part of [0100](0100-record-factory-run-usage-and-landed-lines.md): "no backfill", for the time of an earlier default-branch landing only, and only by this restore. The rest of 0100 stays.
- Related: [0043](0043-the-outbox-holds-outward-events.md), [0089](0089-record-default-branch-merge-recovery.md), [0104](0104-restore-historical-usage.md)
- Changed in part by [0112](0112-record-and-restore-landing-metrics.md) (proposed): the same restore also fills the missing changed lines and first pass.
- Changed in part by [0154](0154-show-a-read-only-project-recap.md) (proposed): the recap uses a restored time too.

## Context

A report dates a landing by the order's `order.merged` event ([0043](0043-the-outbox-holds-outward-events.md)). Orders that merged before the outbox have none. Their landing cannot be placed in a window, so the report leaves the landed count and what depends on it not recorded. Git may still hold the merged commit, with the time it was committed.

## Decision

**Only the owner's `churn restore-landings` restores,** for the project it is run in. A worker may not run it. No migration or report does.

**The time is the merged commit's committer time,** as UTC. It is neither the author time nor the order's last update.

**A time is restored only where all of these hold:**

- the order is the final landing of a group with no open or blocked order, is merged and is not a home patch;
- it has no `order.merged` event;
- its merged commit exists and is an ancestor of the project's default branch.

A landing that fails one stays unresolved, and does not stop the others. If the default branch is not known, nothing is written.

**The time has its own table, `restored_landings`,** with the order, the commit, the branch it was checked against, the committer time and when it was restored. It is apart from `default_landings`, whose rows can finish a killed merge ([0089](0089-record-default-branch-merge-recovery.md)). A time already restored is never changed.

**An observed time always wins,** and no outbox event is written.

**Only the report uses a restored time,** and it discloses how many landings it dates by one. Timing and the dashboard do not.

[0104](0104-restore-historical-usage.md) is unchanged.

## Consequences

Earlier landings can be placed in a window, and the database says which times were not observed. The costs:

- The committer time is an estimate. It comes before the real landing by the length of its checks, so lead times are slightly short.
- Some landings stay unresolved.
- The schema version rises, so a rollback to the previous release needs its backup ([0082](0082-installations-run-owner-selected-releases.md)).

## Alternatives considered

- **Ask Git in the report.** The commits may be gone, and two reports of the same records could differ.
- **Invent `order.merged` events.** Readers of the outbox would take an estimate for something that was observed.
- **Use `updated_at`.** Later changes to an order move it.
- **Use the author time.** It is when the change was first written, which may be long before it was committed for landing.
