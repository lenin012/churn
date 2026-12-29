# 0098: Hand in reserves a work order's ADR numbers

- Status: proposed
- Date: 2026-12-28
- Supersedes: nothing. It supplements [0004](0004-open-factory-spec.md), [0046](0046-external-requests-wait-for-hand-in.md), [0063](0063-one-plan-and-warm-implementers-for-a-feature.md), [0082](0082-installations-run-owner-selected-releases.md) and [0093](0093-the-owner-confirms-feature-cancellation.md).

## Context

Orders that run at the same time each take the next free ADR number on their branch, so they pick the same one. The collision shows only at the merge: it costs a failed merge, a fix task and another turn in the test line ([0050](0050-each-project-has-one-test-line.md)).

## Decision

**A project opts in** with `x-churn.adrNumbering`: a `directory`, and a `filenamePattern` whose one capture group is the number.

**One number is reserved for each description** in a draft's `needs_adr`. In a feature, each slice names the descriptions that it writes.

**Hand in allocates, in the transaction that makes the orders.** The first number is above the highest on the default branch and above every number that an order of the same factory id ever got. Gaps are not filled.

**The end of an order ends its reservation, and the record stays**, so the number is not given again.

**Landing orders, direct orders and lane-definition orders get none.**

**A brief is written from the stored rows.** The planner and the implementer are told the numbers, the directory and the pattern, on every attempt.

## Consequences

Orders that are handed in through Churn do not collide with each other. The costs:

- Cancelled work leaves gaps.
- The numbers of unlanded ADRs made outside this are unknown, so the check for duplicate numbers stays.
- A split draft that was stored before this change, and does not say which slice writes an ADR, gets no number.
- The database's schema version rises, so a rollback needs its backup ([0082](0082-installations-run-owner-selected-releases.md)).
- An older runtime refuses the key.

## Alternatives considered

- **Reserve when a worker starts.** The order of starts would decide the numbers, and every start would need the logic.
- **Renumber at the merge.** Churn would have to rewrite a worker's files and links after the checks.
- **Fill gaps.** A cancelled order's branch may still hold an ADR with that number.
- **A fixed `docs/adr`.** Other projects name and place their ADRs differently.
