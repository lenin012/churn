# 0135: Start each foreman wake with a fresh session

- Status: proposed
- Date: 2027-01-01
- Supersedes in part: the **Memory** provision of [0026](0026-the-foreman-is-pi-run-per-event.md), replacing its one pi session file per work order.

## Context

The foreman wakes repeatedly for a work order. Reusing its conversation accumulates history and compaction summaries, which can exhaust the model's context and prevent a wake from completing. The tables already hold the authoritative state from which each event is handled.

## Decision

**Each foreman invocation starts a fresh pi session**, including a retry of an event. It must not resume an earlier conversation. Existing session files stay untouched.

**The tables remain the truth.** Per-run JSONL output stays associated with the work order, as does usage: [0100](0100-record-factory-run-usage-and-landed-lines.md) records each ended foreman run in `pi_runs` linked to its order.

The rest of [0026](0026-the-foreman-is-pi-run-per-event.md) stays, including one run per event and role isolation. The order-scoped folder, wake lock and event settlement rules of [0027](0027-intake-wakes-and-the-foremans-three-tools.md) also stay.

## Consequences

Earlier conversations cannot fill a later wake's context. Each run depends on the durable records and its prompt rather than conversational memory. Fresh sessions also leave separate session files on disk.

## Alternatives considered

- **Keep one session per order.** Accumulated history can exhaust context despite compaction.
