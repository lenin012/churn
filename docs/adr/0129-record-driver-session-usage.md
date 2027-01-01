# 0129: Record Claude Code driver sessions and report their usage

- Status: proposed
- Date: 2027-01-01
- Supersedes: nothing. It supplements [0072](0072-start-a-claude-code-driver-session.md) and [0100](0100-record-factory-run-usage-and-landed-lines.md).

## Context

The owner's Claude Code driver consumes tokens outside factory runs. Its transcript can contain activity across several report windows, and its usage is separate from the cost of landings.

## Decision

**The SessionStart hook records each driver session in project state**, keyed by canonical repository and session ID, with the first observed start time and the transcript path. A resume keeps that time and may refresh the locator. The time is the hook's first observation, not necessarily the original session start. A missing transcript is still recorded. Invalid input records nothing; a recording failure does not prevent the floor from being shown. The floor command remains read-only.

**Driver usage is reported separately from factory usage and landing costs.** The report reads locally available transcripts and assigns usage to the requested window by response timestamp. It uses local list prices and identifies missing transcripts and unpriced usage; it does not include driver usage in cost per landing or previous-window factory comparisons.

## Consequences

Driver sessions are visible only from the first observed hook onward, and reporting depends on transcripts remaining locally readable. A session can contribute to more than one window. Prices are estimates and gaps remain visible. The migration increases the database schema version; it does not backfill earlier sessions or change Pi run records.
