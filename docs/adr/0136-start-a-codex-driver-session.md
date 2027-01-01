# 0136. Start a Codex driver session

Status: proposed

## Context

ADR 0072 starts the owner's interactive driver in Claude Code. The owner can also choose Codex for a project session.

## Decision

`churn driver --harness codex` starts Codex in the main checkout; `claude-code` is the default and may be selected explicitly. This supersedes only ADR 0072's Claude-only launch choice. Claude Code keeps its prompt, arguments, model defaults, routing, resume handling and passthrough contract.

The Codex route is intended for a ChatGPT subscription, checks the selected account's sign-in, refuses work installations and passthrough arguments, and supplies the project-bound Churn MCP server of ADR 0130. Owner-configured MCP servers remain available. The Codex home configuration and its `.env` can affect the provider; the owner will check them in the first live trial. Interactive override acceptance and whether the foreground wait fits in a single command are not verified without a live session.

The shared driver skill is rendered for foreground waits. A bounded helper reads through the absolute Churn shim, returns a heartbeat with the last fully processed cursor, and continues with that cursor and handled keys. An incomplete initial baseline is retried without a cursor.

ADR 0129's project-scoped first-observation and separate reporting apply to Codex observations too. Startup observation and first-action floor instructions will be wired in a later step; this decision does not claim they already run. The owner makes the first live trial after `churn update`.
