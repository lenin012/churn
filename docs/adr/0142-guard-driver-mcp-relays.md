# 0142: Guard driver MCP relays against runtime switches

- Status: proposed
- Date: 2027-01-01
- Supersedes: [0082](0082-installations-run-owner-selected-releases.md) in part, for driver MCP guard duration.
- Changed in part by [0155](0155-add-the-driver-guide-to-mcp.md) (proposed).

## Context

Driver MCP sessions can remain open while idle. Holding the release guard for their lifetime prevents the owner from switching runtimes.

## Decision

Startup dispatches under the shared release guard and records the selected runtime ID while binding the project. Idle sessions and reads hold no lifetime guard. Each supported relay takes the shared guard, checks that the runtime ID still matches and that no restore is unfinished, and holds it through the effect, attribution and wake scheduling. A changed selection requires a new driver session. An unfinished restore also refuses reads.

## Consequences

An idle driver no longer blocks an update, but must start a new session before relaying work after a switch. Reads can continue after a selection change.

## Alternatives considered

- Hold the guard for the session: this blocks updates while the driver is idle.
- Compare commits: distinct runtime releases can contain the same commit.
