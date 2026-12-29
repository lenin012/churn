# 0100: Churn records what a factory run used and how many lines an order landed

- Status: proposed
- Date: 2026-12-28
- Supersedes: nothing. It extends [0064](0064-record-attempt-usage-for-timing.md).
- Related: [0082](0082-installations-run-owner-selected-releases.md), [0089](0089-record-default-branch-merge-recovery.md)
- Changed in part by [0104](0104-restore-historical-usage.md) (proposed): the owner may restore the model, the calls and the cache lifetimes of earlier attempts.
- Changed in part by [0110](0110-restore-historical-landing-times.md) (proposed): the owner may restore the time of earlier default-branch landings.
- Changed in part by [0112](0112-record-and-restore-landing-metrics.md) (proposed): a landing also stores first pass, and the owner may restore the missing metrics of earlier landings.

## Context

The owner asked for the factory's token use and its list price. Attempts record tokens ([0064](0064-record-attempt-usage-for-timing.md)), but not the model, the number of model calls or the cache lifetime, and curator and foreman runs record nothing. A cost per changed line also needs the size of what landed, which Git may no longer hold at report time.

## Decision

**`attempts` gains four nullable columns:** the model, the number of model calls, and the cache creation for 5 minutes and for 1 hour.

**`pi_runs` holds one row for each curator or foreman run that ended,** linked to its request or its order, with the same model, call and token values.

**A run that used more than one model has a NULL model.** NULL means unknown, and a recorded 0 is data.

**`default_landings` gains a nullable `changed_lines`:** the added plus deleted lines of the landing. It counts only when the row's commit is the order's merged commit. A failure to count stores NULL and never stops a landing.

**0064's settlement transaction and privacy rule stay.** An attempt's usage is written in the transaction that settles it, and no refusal text is stored. Landing authority stays as in [0089](0089-record-default-branch-merge-recovery.md): the count authorizes nothing.

**The migrations are in place, with no backfill.**

## Consequences

Reports can price recorded usage by model and set it against the lines that landed, from the database alone. The costs:

- Subagents and lead runs are not counted.
- A curator or foreman run whose own Churn process is killed leaves no row.
- The count of a killed pi run is a lower bound.
- Attempts, runs and landings from before the change stay unknown.
- The schema version rises, so a rollback to the previous release needs its backup ([0082](0082-installations-run-owner-selected-releases.md)).

## Alternatives considered

- **Read transcripts and session files at report time.** They can be removed, and a report would depend on files outside the database.
- **Backfill.** The past would stay partial ([0064](0064-record-attempt-usage-for-timing.md)), and a migration would have to read files and Git.
- **One row for each model of a run.** A run that uses two models is rare, and each table would need a child table.
- **Count lines from Git in the report.** The commits may be gone.
