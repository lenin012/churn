# 0143: Record successful task replacement replays

- Status: proposed
- Date: 2027-01-01

## Context

A foreman can repeat an `add_task` request after its replacement succeeded. Retired tasks no longer satisfy the retirement guards, so the original result cannot be recovered from them.

## Decision

Record each successful replacement by order, exact qualifying event and canonical JSON array of distinct target task numbers sorted numerically. The unique key identifies the result task. An exact replay returns that task and its actual role without another addition or retirement. The record, new task and retirements share one transaction. Existing retirement and cancellation guards apply to new additions. Historical replacements are not backfilled.

For a standalone order, a qualifying reply that is not a send-back may replace failed tester-fixers after the newest merge failed a check, when every unsettled tester-fixer is named. The other review and landing guards remain in force.

## Consequences

A repeated request recovers its original result even after the order changes. The database keeps one additional row per successful replacement.

## Alternatives considered

- Parse retirement reasons: their prose does not identify the authorizing event or exact target set.
