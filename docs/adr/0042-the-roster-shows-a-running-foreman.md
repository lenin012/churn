# 0042: The roster shows when an order's foreman is running

- Status: accepted
- Date: 2026-12-26

## Context

Between the end of one task and the start of the next, the foreman runs and the roster shows no sign of it. An order with no tasks says "The foreman is deciding" whether or not one is running. The owner cannot tell a working order from a stuck one.

## Decision

**The factory database has a table `foreman_runs`, with at most one row for each work order.** The order's `wake.lock` lets only one wake work on it.

| Column | Holds |
|---|---|
| `order_id` | The work order. Primary key. |
| `pid` | The wake process. |
| `asked_at` | When the foreman run started. |

The wake writes the row just before it runs the foreman, replacing any row a killed wake left. It deletes its row when the run ends, on success or failure.

**Each work order in `sf roster --json` has `foreman`.** It is null, or `{ "askedAt": <ISO time> }`, whether or not the order has tasks. A dead process is not reported.

**The curator and the lead do not set it.**

## Consequences

- Readers can count the seconds from `askedAt`.
- A killed wake leaves its row until the order's next foreman run.
- If the system reuses that pid, the order shows a foreman that is not running.
- An `sf` from before the migration refuses the database.

## Alternatives considered

- **Let readers infer it from an order with no tasks.** That is today's wrong guess.
- **Read whether `wake.lock` is held.** A wake also holds it while it starts a worker, a merge holds it too, and it gives no start time.
