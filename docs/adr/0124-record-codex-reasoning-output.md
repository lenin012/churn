# 0124: Record optional Codex reasoning output as a subset of output tokens

- Status: proposed
- Date: 2026-12-31

## Context

Codex session totals can record reasoning output separately within output tokens. The existing settlement totals and pricing do not show that subset.

## Decision

At settlement, read the reasoning output delta from the same cumulative totals as output. A new session starts at zero; a continued launch requires a recorded starting counter. Both counters must be nonnegative safe integers, and the delta must be between zero and the output delta inclusive. Otherwise the reasoning counter is absent while valid ordinary totals remain available.

Store the optional counter in a nullable `attempts.reasoning_output_tokens` column in the settlement transaction. NULL means unavailable; zero is a measured value. Existing attempts are not backfilled or restored. The counter is included in output, not additional usage. The four token totals, model parts, and pricing remain unchanged.

## Consequences

Later reports can show recorded reasoning output without charging for it twice. Older or incomplete readings remain unknown. The schema version rises, so rollback requires a backup.

## Alternatives considered

- **Treat missing counters as zero.** This would turn unknown usage into a measured value.
- **Add reasoning to output.** Codex already includes it in output, so that would double count it.
