# 0064: An attempt's usage is recorded for timing

- Status: proposed
- Date: 2026-12-27
- Supersedes: nothing. It changes no decision of [0012](0012-journal-and-transcripts.md), [0060](0060-allowance-ended-attempts-are-not-charged.md) or [0063](0063-one-plan-and-warm-implementers-for-a-feature.md).

## Context

Minutes and runs cannot show whether resumed steps save fresh input, or how often permission rules refuse calls.

## Decision

**Six nullable columns on `attempts`:** `resumed`, `input_tokens`, `cache_read_tokens`, `cache_creation_tokens`, `output_tokens` and `refused_calls`. `resumed` is 1 or 0. NULL means unknown: no launch mode, no reading of the transcript, or, for the four token counts, no usage in what was read.

**The launch mode comes from the launch record.**

**The counts come from the reading that settlement already takes,** of what was written after the launch offset, and are written in the transaction that settles the attempt.

**The migration is in place, with no backfill.** No refused tool, argument or command goes into SQLite.

**`sf timing` reports usage from the database only.**

## Consequences

- Old attempts, and those the owner stopped before a reading, stay unavailable.
- A lost attempt's agent may write more after the reading.
- Subagents' tokens and refusals are not counted.
- The transcript format is undocumented, so a change to it gives missing data.

## Alternatives considered

- **Read transcripts at report time.** Claude Code removes them.
- **Backfill earlier attempts.** Many of their transcripts may be gone, so the past would stay partial, and a migration would have to read files outside the database.
- **Store the refused commands.** The report needs only their number, and a command can hold private text.
