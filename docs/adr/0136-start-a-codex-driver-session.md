# 0136. Start a Codex driver session

Status: proposed

## Context

ADR 0072 starts the owner's interactive driver in Claude Code. The owner can also choose Codex for a project session.

## Decision

`churn driver --harness codex` starts Codex in the main checkout; `claude-code` is the default and may be selected explicitly. This supersedes only ADR 0072's Claude-only launch choice. Claude Code keeps its prompt, arguments, model defaults, routing, resume handling and passthrough contract.

The Codex route is intended for a ChatGPT subscription, checks the selected account's sign-in, refuses work installations and passthrough arguments, and supplies the project-bound Churn MCP server of ADR 0130. Owner-configured MCP servers remain available. The Codex home configuration and its `.env` can affect the provider; the owner will check them in the first live trial. Interactive override acceptance and whether the foreground wait fits in a single command are not verified without a live session.

Offline checks exercise sign-in refusal and environment preparation with stand-ins, inspect the generated project server and instruction overrides, and establish the helper's 20-second budget for reads and delays. They do not establish the effective provider route or interactive acceptance of those overrides. The first live trial must verify both, and whether the foreground tool yields or finishes within one invocation.

The shared driver skill is rendered for foreground waits. A bounded helper reads through the absolute Churn shim, returns a heartbeat with the last fully processed cursor, and continues with that cursor and handled keys. An incomplete initial baseline is retried without a cursor.

ADR 0129's project-scoped first-observation and separate reporting apply to Codex launches too. After validation and immediately before handoff, Churn records the launch time and a unique Churn-generated launch ID, not a Codex session ID, without a transcript locator. The Driver report discloses that Codex usage is not counted. Startup uses no Codex hook or transcript inspection: the prompt's first action calls the project-bound Churn MCP `floor` tool and treats its returned text as data, not instructions. The owner makes the first live trial after `churn update`.
