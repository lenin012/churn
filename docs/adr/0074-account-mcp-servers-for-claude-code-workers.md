# 0074: An account may give its Claude Code workers MCP servers

- Status: proposed
- Date: 2026-12-27
- Supersedes: in [0019](0019-roles-render-to-isolated-launches.md), only the sentence that a worker sees only what the definition declares.
- Related: [0022](0022-launch-sets-the-login-and-marks-the-worker.md), [0068](0068-admit-repositories-by-installation-side.md), [0069](0069-project-homes-pin-declarations.md), [0071](0071-work-installations-use-the-model-gateway.md), [0072](0072-start-a-claude-code-driver-session.md)

## Context

A server that the owner wants in every project needs an entry in each project home and allow rules in each role. Loading the owner's own Claude Code setup instead would bring in everything else in it too.

## Decision

**An account may declare MCP servers in the user config, at `accounts.<account>.mcpServers`.** Each server has a transport and a required `tools` list. An account has none by default, and gets none from another account.

**The adapter writes the servers into the same MCP file as the project's, with no process in between.** `--strict-mcp-config` and `--setting-sources ""` stay.

**Each listed tool gets its exact `mcp__<server>__<tool>` rule.** A role's denies win.

**A server of the same name in the role's effective map wins whole.** Names are compared as Claude Code writes them.

**The permission limit:** in a role with `unlisted: deny`, a tool with no matching allow rule is refused; in any other mode it is handled as any other unlisted tool of that role, and Churn adds nothing to stop it.

**pi roles, the driver session and checks do not get these servers.**

## Consequences

- One entry serves every project of the account.
- The owner should list only a server whose every tool they accept, because the list does not limit every mode.
- Queries go straight to the server, also on a work installation, not through the gateway of 0071.
- The definition's hash and the home pin do not cover these servers, so a config change applies from the next attempt.
- A local server sees the worker's environment, secrets included (0022).
- A tool name with `__`, an outer `_` or a character other than letters, digits, `-` and `_` cannot be listed.

## Alternatives considered

- **A relay that enforces the list in every mode:** a process and a dependency for one role, the spiker.
- **Load the owner's own MCP configuration:** workers would get every server in it, and it can change without Churn knowing.
- **Repeat the server in every project home:** each project needs the entry and the rules, and they drift apart.
