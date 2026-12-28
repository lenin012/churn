# 0080: A monetary ceiling reserves the worst case before each paid launch

- Status: proposed
- Date: 2026-12-27
- Supersedes: nothing.
- Related: [0059](0059-admit-workers-by-subscription-allowance.md), [0064](0064-record-attempt-usage-for-timing.md), [0078](0078-delegated-factory-authority.md), [0079](0079-supervise-delegated-work.md)

## Context

Delegated work starts paid runs with nobody watching. Churn records the tokens of an attempt ([0064](0064-record-attempt-usage-for-timing.md)), but holds no price and enforces no limit on money. The [allowance](0059-admit-workers-by-subscription-allowance.md) bounds a subscription's use, not spending.

## Decision

**A monetary ceiling is optional in a [grant](0078-delegated-factory-authority.md).**

**With one, a reservation of the worst case is made before each paid launch:** curator, lead, foreman and worker. Known usage settles it. Unknown usage keeps the full reservation. An unpriced launch is refused.

**Today no route has an enforceable price,** so a capped grant pauses at its first paid launch.

**Without a ceiling nothing is reserved.** Retries, expiry, concurrency and the allowance still apply.

**The allowance is a separate control for every grant.**

## Consequences

A grant with a ceiling cannot spend past it. The costs:

- A ceiling is of no use until a route has an enforceable price.
- Reserving the worst case stops work that would in fact have fitted.
- A launch with unknown usage holds its reservation for good.
- A grant without a ceiling has no limit on money.
- Only Claude workers are gated by the allowance: not the foreman, curator or lead, and Codex is not read.

## Alternatives considered

- **Count after the launch.** It learns of the overrun when the money is spent.
- **Estimate a typical cost.** A long run would pass the ceiling.
- **Require a ceiling on every grant.** No grant could run today.
- **Let the allowance serve as the ceiling.** It is shared by everything on the login, and says nothing about money.
