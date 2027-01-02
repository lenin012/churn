# 0130: Bind the driver MCP server to one project

- Status: proposed
- Date: 2027-01-01
- Supersedes: nothing. It adds to [0072](0072-start-a-claude-code-driver-session.md).
- Changed in part by [0155](0155-add-the-driver-guide-to-mcp.md) (proposed).

## Context

The driver needs project-scoped factory reads and a way to relay owner decisions without accepting repository or command choices from tool calls.

## Decision

Each stdio server binds to one registered, admitted project and its canonical main checkout. Its closed surface offers `floor`, `order`, `request`, and `diff` reads and a `relay` for the supported owner operations. Returned factory records and text are labeled data.

Churn registers its absolute shim with Claude using `--mcp-config` and `--strict-mcp-config`, and refuses forwarded registration overrides. This adds to the launch in 0072.

Relay uses the existing commands and their authority and refusals. MCP intake is always external; the CLI remains available for exact owner text. The driver relays only explicit owner instructions, and Hand in requires explicit direction for the specific draft. This is a relay rule, not authentication: a model argument cannot establish the owner's identity.

Feature cancellation through MCP returns the command's no-effect listing. The owner confirms in a terminal with `churn cancel <id> --yes`. Standalone cancellation remains available through MCP.

New request, answer, Hand in, and reply use the existing durable command-key replay. Merge, hold, release, and cancel use in-memory replay only for the lifetime of the same server. Refusals can be retried.

## Consequences

The driver can read and relay within its project while the commands keep their existing checks. Restarting the server loses in-memory replay. The relay rule depends on the driver observing the owner's direction.

A key already used by another project in a shared store is passed on and follows the command's own checks, without storing ownership of keys. A changed path that is also a folder prefix of another changed path, and a filename starting with a colon, are known limitations of diff selection.

Duplicate order IDs across stores can make a project's order inaccessible when an earlier store holds the same ID for another project.

SQLite reads can create WAL sidecar files in a writable state directory.

## Alternatives considered

- **Accept arbitrary commands or projects:** this would give tool arguments authority beyond the bound project and existing operations.
- **Treat a model argument as owner authentication:** the server cannot verify who supplied that instruction.
