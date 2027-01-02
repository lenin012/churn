# 0153: Record what an order release lifted and what remains

- Status: proposed
- Date: 2027-01-01
- Related: supplements [0132](0132-project-wide-driver-delegation.md) and [0145](0145-recover-driver-relay-follow-up.md)

## Context

The recorded result of a driver's release held only `order` and `slug`. It did not say which hold ended, which waits of the lead were removed, or what still blocks the order.

## Decision

The JSON in `operations.result` also holds `releasedHold`, `removedLeadWaits` and `remaining`, taken in the release transaction. `churn release` prints the same fields.

A matching replay returns the recorded result as it is and never recomputes it. A result recorded earlier keeps only `order` and `slug`. `follow_up` is unchanged, and there is no migration.

## Consequences

A replay can describe blockers that have since gone, so current state comes from a read of the order. Readers must accept an old result without the new fields.

## Alternatives considered

- Recompute on replay: it would report `null` for a hold that the release already ended.
- New columns or a table: a migration for data that the JSON payload already carries.
- Put the facts in `follow_up`: it is cleared once it is settled.
