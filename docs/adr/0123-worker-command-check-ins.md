# 0123: Give workers a check-in when a check command runs long

- Status: proposed
- Date: 2026-12-31

## Context

A worker waiting for a long `churn check` command cannot tell whether it is still making progress. A factory may want to prompt the worker to consider whether the command is hung without changing the check's verdict or timeout.

## Decision

[ADR 0134](0134-codex-check-progress.md) supersedes the Codex check-in timing and delivery described below. The configured one-shot Claude Code behavior remains in force.

A factory may set `x-churn.commandCheckInMinutes` to a positive finite number of minutes. Omission disables check-ins. Each attempt snapshots the value from its resolved definition, including its pinned home and selected lane; an older attempt without it has check-ins disabled.

For an explicit worker check, the clock runs only while a command executes, after any test-line wait and execution gate. Each executing command may produce one advisory when the interval elapses. A reused proof or an empty selection executes no command and produces no advisory. Delivery failure does not change the check's verdict or timeout.

For Claude Code, Churn sends a chat message to the matching working attempt asking the worker to see whether the named check is hung. For Codex, the existing `churn_check` tool returns a still-running notice; the worker repeats the call with the same arguments to collect the original result. The notice is advisory and grants no proof. Only the eventual check verdict can supply proof under the existing rules ([ADR 0033](0033-a-worker-runs-checks-and-a-pass-is-proof.md), [ADR 0048](0048-named-tests-at-the-station-full-checks-at-merge.md), [ADR 0084](0084-layered-checks.md)).

[ADR 0125](0125-codex-check-verdict-freshness.md) partially supersedes the promise to retrieve the original Codex result when a completed verdict is stale.

The Codex launch boundary and the existing tool's permissions remain in force ([ADR 0118](0118-stage-codex-worker-rollout.md), [ADR 0120](0120-enforce-the-codex-worker-launch-boundary.md)). This decision does not add a tool or change the sandbox.

## Consequences

- Workers can investigate a long-running command while it continues to run.
- A notice does not establish that a command is hung, and delivery may fail.
- Codex must retrieve the original result after a running notice.

## Alternatives considered

- **Repeated reminders.** They add noise while a valid long check runs.
- **Shorter timeouts.** They would fail legitimate checks instead of asking the worker to inspect them.
