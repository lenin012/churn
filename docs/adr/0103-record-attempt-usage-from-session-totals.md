# 0103: An attempt's usage comes from the session's totals, split by model

- Status: proposed
- Date: 2026-12-29
- Supersedes: nothing. It changes parts of [0064](0064-record-attempt-usage-for-timing.md), [0100](0100-record-factory-run-usage-and-landed-lines.md) and [0101](0101-report-local-list-price-equivalents.md).

## Context

An attempt's tokens are those of the messages of its main conversation ([0064](0064-record-attempt-usage-for-timing.md)). Claude Code also makes requests that no such message records, for helper models and subagents, so the counts and their list price are too low. The session file holds running totals by model in `cost-state` records.

## Decision

**Source.** At settlement, an attempt's tokens are what the session's totals gained over the launch. When the totals are missing, out of date, malformed, reset or below the transcript's counts, the tokens are the transcript's, marked as a lower bound. NULL means unknown, as for every older attempt.

**Storage.** `attempts` gains `tokens_lower_bound` and `model_parts`, both nullable, with no backfill. The parts are JSON holding only model IDs and counts. They are written in the transaction that settles the attempt.

**Pricing.** Each part has its own exact rate from the local card. One unpriced part leaves the attempt unpriced.

**Changes to earlier decisions.**

- [0064](0064-record-attempt-usage-for-timing.md): counts no longer come only from the transcript, and subagents are counted.
- [0100](0100-record-factory-run-usage-and-landed-lines.md): a run that used several models has parts, while `model` stays that of the main conversation. Its objection to one row for each model, a child table, does not apply to a JSON column.
- [0101](0101-report-local-list-price-equivalents.md): a run may be priced by parts.

**Kept:** the settlement transaction, the privacy rule, exact model rates and offline reports.

## Consequences

Recorded usage counts what a launch spent, and says when it may not. The costs:

- `cost-state` is undocumented. A change of it turns attempts into lower bounds.
- A helper model that the card lacks leaves the whole attempt unpriced.
- The schema version rises, so a rollback to the previous release needs its backup ([0082](0082-installations-run-owner-selected-releases.md)).

## Alternatives considered

- **Add up subagent transcripts.** Requests that no transcript records would still be missed.
- **A table with one row for each model of an attempt.** Only reports read the parts, and always with their attempt.
