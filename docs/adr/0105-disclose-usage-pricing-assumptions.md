# 0105: Reports price unrecorded Claude Code cache creation at the 1-hour rate and say what they assume

- Status: proposed
- Date: 2026-12-29
- Supersedes: nothing. It replaces one part of [0101](0101-report-local-list-price-equivalents.md): the 5-minute rule for cache creation with no recorded lifetime, for the harness `claude-code` only. The rest of 0101 stays.
- Related: [0080](0080-bound-delegated-spending.md), [0104](0104-restore-historical-usage.md)

## Context

The owner asked for a price of earlier runs. Many recorded no cache lifetime, and Claude Code on a subscription writes its cache for 1 hour: three reviews in `spikes/lean-reviewer/REPORT.md` measured only 1-hour writes. That supports an assumption, not a measurement. Some models are now read from a transcript or a declaration ([0104](0104-restore-historical-usage.md)) and were not recorded at settlement.

## Decision

**Cache creation of Claude Code with no recorded lifetime is priced at the 1-hour rate.** It holds for every such run, also one whose model was recorded at settlement, and for each part of a split run. Any other or unknown harness keeps the 5-minute rate. Measured portions keep their own rates. A run whose card entry lacks the rate that it needs has no price; the other rate is never used.

**`churn report` and `churn timing` count the priced runs** whose model is recorded, restored and inferred, and those priced at the 1-hour rate by this rule.

**Kept from 0101:** the model ID must match the card exactly, reports are offline and write nothing, and the card authorizes no spending ([0080](0080-bound-delegated-spending.md)).

## Consequences

A price is closer to what Claude Code writes, and the reader sees what it rests on. The cost: a run that in fact used 5-minute caching is priced too high.

## Alternatives considered

- **Keep the 5-minute rate.** It prices the measured case too low.
- **Use whichever rate the card has.** A price could then rest on the other lifetime without saying so.
- **Read the role's declared lifetime.** It is a request, and earlier roles declared none.
