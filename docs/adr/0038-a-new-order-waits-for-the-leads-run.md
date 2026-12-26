# 0038: A new order waits for the lead's run

- Status: accepted
- Date: 2026-12-26
- Supersedes: nothing. It fills in [0037](0037-a-lead-orders-the-queue.md).

## Context

[0037](0037-a-lead-orders-the-queue.md) has the lead say what each order waits for. An order that is handed in starts as soon as a worker is free, so it could start before the lead has seen it.

## Decision

- In a factory with a lead, an order that is handed in is held until a run of the lead that covers it has ended. `orders.lead_pid` names the process that owes that run.
- There is one run at a time for each repository. A run takes over every held order of the repository, so hand-ins that arrive during a run share the next one.
- A wake of a held order leaves its events unsettled. This extends what [0032](0032-the-curator-turns-a-request-into-work-orders.md) says about an order that waits for a merge.
- If the run fails, the orders are released. If its process is dead, a reconcile releases them.

## Consequences

The lead can order a new order before it starts. The costs: a new order starts later by one run of the lead, and an `sf` from before the migration refuses the database file.

## Alternatives considered

- Start at once and let the lead order what is left: an order that has an attempt cannot be made to wait, so the new ones would mostly escape it.
- A table of runs: one column says all that is needed, which process owes the run of which orders.
