# 0088: Each new work order records how it was handed in

- Status: proposed
- Date: 2026-12-28
- Supersedes: nothing. It follows [0026](0026-the-foreman-is-pi-run-per-event.md), [0032](0032-the-curator-turns-a-request-into-work-orders.md), [0046](0046-external-requests-wait-for-hand-in.md), [0063](0063-one-plan-and-warm-implementers-for-a-feature.md), [0078](0078-delegated-factory-authority.md), [0081](0081-one-factory-can-declare-lanes.md) and [0083](0083-owner-gates-for-reviewed-changes.md).

## Context

The foreman decides from its prompt alone ([0026](0026-the-foreman-is-pi-run-per-event.md)). The prompt did not tell an owner's explicit Hand in from the other ways an order comes to be, so the foreman could ask the owner to hand in again.

## Decision

**The first input event of each new work order records `provenance`**, an additive field with four values: `owner_hand_in`, `automatic_hand_in`, `grant_hand_in` and `owner_order`. An owner's exact confirmation counts as `owner_hand_in`. The request's origin, the time of the Hand in and the lane stay on the request.

**It is atomic.** It is written in the transaction that makes the orders and marks the request handed in, before any wake. All orders of one Hand in have the same value. A repeat or a replay writes nothing.

**The foreman is shown it** in one `Hand in` line. A missing value means unknown. It is never inferred from the request's origin or from a missing link to a request.

**It grants nothing.** Intake permission, lane rules and owner gates do not change.

There is no schema change and no backfill.

## Consequences

The foreman can rely on a recorded fact and need not ask again. The costs:

- Older orders stay unknown.
- A new way to hand in must name its actor, or its orders show as unknown.

## Alternatives considered

- **A column or a table.** It needs a migration for one value per order.
- **Infer it from the request's origin.** An owner's request can be handed in automatically or explicitly.
- **Use `Direct`.** It is about how the work runs, not who started it.
