# 0134: Return progress while a Codex worker waits for a check

- Status: proposed
- Date: 2027-01-01

## Context

Checks can take many minutes, including time waiting for admission or the test line. A Codex worker needs a bounded response while the check continues, and a way to collect its verdict without starting another run.

## Decision

For Codex's existing `churn_check` tool, each accepted call has a response deadline within 60 seconds, starting before admission, test-line or execution waits. The default is independent of `x-churn.commandCheckInMinutes`. If the verdict is ready first, the call returns it; otherwise it returns progress. This supersedes the Codex timing and delivery in [ADR 0123](0123-worker-command-check-ins.md). That ADR's configured one-shot Claude Code check-in remains in force.

Progress identifies the current check when known, its waiting or execution phase, and elapsed time. During execution it may include a bounded tail of live output; completed-file counts require explicit file-completion data. Progress is neither a verdict nor a proof. The worker repeats the same arguments until it collects a verdict. Matching calls attach to the same run, each with its own response window; they do not restart it or reset its elapsed time.

While a check is active, a call with different arguments receives an immediate response identifying the active check or request. The requested check is neither queued nor started; it can be retried after the original verdict is collected. The active run retains its lock and test-line turn as appropriate until it ends.

[ADR 0125](0125-codex-check-verdict-freshness.md) continues to govern checked-tree freshness, stale attached verdicts and replacement of completed stale verdicts. The existing check selection, proof, test-line and launch rules remain in force ([ADR 0084](0084-layered-checks.md), [ADR 0120](0120-enforce-the-codex-worker-launch-boundary.md)).

## Consequences

- A worker can see that a check is waiting or executing without treating progress as a pass or failure.
- Live output is limited to a recent tail, so earlier output may be absent.
- A different check must be retried after the active verdict is collected.

## Alternatives considered

- **Keep configured command check-ins for Codex.** They leave waiting time and an unset interval without bounded feedback.
- **Start every repeated call independently.** It duplicates work and makes collecting the original verdict uncertain.
