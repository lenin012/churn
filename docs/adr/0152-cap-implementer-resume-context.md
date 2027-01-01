# 0152: A Claude Code implementer starts cold when the step before it ended at 120,000 context tokens

- Status: proposed
- Date: 2027-01-01
- Supersedes in part [0063](0063-one-plan-and-warm-implementers-for-a-feature.md), and nothing else of it: when an implementer step resumes the session of the step before it.

## Context

Under 0063 a Claude Code implementer step of a standalone order or a one-order feature resumes the session of the step before it while that session holds less than 80 % of its context window. That is 400,000 tokens on a Sonnet model, and every request of the next step reads the whole session again.

The delegated driver supplied these figures from seven days of work. They are observations, and this order did not check them.

| Figure | Value |
|---|---|
| Mean list-price cost, later fresh attempts (retries included) | $0.72 |
| Mean list-price cost, later resumed attempts | $0.94 |
| Mean context, fresh attempts | 81,000 tokens |
| Mean context, first step | 75,000 tokens |
| Mean context, second step | 147,000 tokens |
| Attempts in each group | not supplied |
| Cache-write and cache-read parts of the costs | not supplied |
| Exact request counts | not supplied |
| Mean context of later resumed attempts | not supplied |
| Dates of the seven days | not supplied |

The later fresh group includes retries, so the two groups differ in more than their sessions.

## Decision

**An implementer step that 0063 would let resume does so only if the last recorded request of the step before it held fewer than 120,000 tokens.** The size is the uncached, cache-read and cache-creation input of that one request. It is not a total over the attempt or the session. At 120,000 or more the step starts a new session.

Every condition of 0063 stays, the 80 % guards for the window and the minutes included. Every Codex attempt still starts a new session ([0118](0118-stage-codex-worker-rollout.md)), and no other role changes.

The delegated driver selected 120,000 as a first value to follow up. Its estimate of the break-even point is $0.09 of saved reading ÷ (about 8 requests × $0.0003 per 1,000 cache-read tokens) ≈ 37,500 more tokens, which added to 81,000 is about 118,500.

The estimate is weak:

- The derivation of the $0.09 was not supplied. It is not the $0.22 between the two mean costs.
- The bundled price card (`packages/cli/assets/pricing/model_prices_and_context_window.json`) has $0.0001 per 1,000 cache-read tokens for `claude-sonnet-5-6`, not $0.0003. At that rate the same arithmetic gives 112,500 more tokens, about 193,500 in all. The cutoff stays at 120,000.
- The averages prove neither a break-even point nor how many steps will resume.

## Consequences

- A long session is not read again by the next step.
- Cost: more steps start cold. Such a step reads the code again, and does not have the report of the implementer step before it or what that step read and dropped.

## Alternatives considered

- **Only the 80 % guard.** It lets a Sonnet step resume a session of up to 400,000 tokens.
- **Every step starts cold.** It also gives up the resumption of small sessions, which have the least to read again.
- **A cutoff on cumulative usage.** It counts the same context once for each request, so it measures the work done and not what the next request must read.
