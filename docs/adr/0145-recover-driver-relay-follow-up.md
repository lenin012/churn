# 0145: Recover the follow-up of a driver relay

- Status: proposed
- Date: 2027-01-01
- Related: supplements [0132](0132-project-wide-driver-delegation.md) and [0142](0142-guard-driver-mcp-relays.md)

## Context

A driver action commits and then starts or ends something: a curator, a wake, the lead, or the stop of attempts. If that work fails or its process dies, a replay returns the recorded result, and nothing does the work.

## Decision

The column `operations.follow_up` holds, as JSON, what a committed action still has to start or end: `curate`, `wake` (each order with its event), `lead` (orders, and the pid that handed them in), `release` (an order) or `stop` (attempts). It is written with the audit row. `NULL` means that nothing is left, or that the action was recorded before this column, so older keys only replay.

Only a replay that matches the recorded operation, under the same live grant, recovers. It never repeats the action. A follow-up is obsolete, and is settled with no dispatch, when the records have moved on: an answer is no longer the newest entry of a running request, or an order is not open, is held, waits for another order or for the lead, or its event is settled. A release is obsolete on the same grounds or with nothing left to start. A lead start is obsolete unless an order is still held for the lead and a holder in its repository is dead or is the process that handed the orders in. Until a lead starts, that process holds them under its own pid, so its being alive does not mean that a lead runs; the follow-up records the pid. A stop keeps only the attempts that are still pending.

A start is settled in the transaction that dispatches it, so of two concurrent calls only one dispatches, and a start that fails stays pending. The work of hold and release is asynchronous, so a file lock for each operation guards it. A crash between a spawn and its commit can start a second process; `wake.lock`, `curate.lock` or the lead's lock makes it harmless.

A runner pid 0 means that nothing runs. It is never signalled, and a request whose curator could not start records it. `failKilled` may still fail such a request, which makes its follow-up obsolete and lets the owner answer.

The column raises the schema version, so older runtimes refuse the database.

## Consequences

The driver finishes a missed start by making the same call with the same key. Nothing recovers without that call.

## Alternatives considered

- A new table: its rows would have to move with their repository separately. A column moves with its row.
- A pid claim on the operation: it needs liveness and start-time checks that a transaction or a file lock avoids.
