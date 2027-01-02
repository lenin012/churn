# 0155: The driver MCP server serves the guide as plain text

- Status: proposed
- Date: 2027-01-02
- Supersedes: [0130](0130-driver-mcp.md) in part, for the closed tool surface.
- Related: [0132](0132-project-wide-driver-delegation.md), [0142](0142-guard-driver-mcp-relays.md)

## Context

A driver session needs to look up how Churn works and how its project is set up. `churn guide` prints this from the running release (`packages/cli/src/driver-guide.ts`). The driver MCP server's closed surface (0130) has no tool for it, and 0142 lets its reads go on after the owner selects another runtime, which would serve one release's pages beside another's selection.

## Decision

The driver MCP server offers a read-only `guide` tool beside the reads of 0130. It takes only an optional `topic` and reads the bound project. It returns the guide's plain text, not JSON. It needs no grant.

A `guide` call takes the shared release guard for its own duration only. It is refused while a restore is unfinished, and after the selected runtime changes, which requires a new driver session. This qualifies 0142's "Reads can continue after a selection change"; the other reads are unchanged.

Project binding, admission, grants and relay authority do not change.

## Consequences

A driver gets the same text as `churn guide`, without reading the release's source. A driver must restart after a switch to read the guide, and a guide call can briefly delay a switch.

## Alternatives considered

- **Return structured JSON:** the pages are prose for a model to read, and a JSON string adds only escaping.
- **Serve stale pages after a switch:** they could describe commands that the selected release does not have.
- **Take a repository argument:** it would give a tool argument authority beyond the bound project (0130).
