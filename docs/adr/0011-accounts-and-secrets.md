# 0011: Accounts and secrets are references resolved at launch

- Status: superseded by [0020](0020-a-factory-names-its-account.md)
- Date: 2026-12-25

## Context

Workers use the owner's subscriptions or API keys. The spec allows only secret names in factory files. hc applies `env` overrides to replacement shells as well, so it must store them; a secret passed that way would be written to hc's state.

## Decision

User config names **accounts** and **secrets**. A role picks an account with `x-sf.account` and lists secret names in the spec's `secrets` field.

- An account sets plain environment values, such as the directory of a subscription login, and may map variables to secrets.
- A secret is `env: NAME` or `command: [...]`, for example a macOS Keychain lookup.

The daemon passes plain values through hc's `env`. For secrets it prefixes the command with `sf with-secrets VAR=name ... --`, which resolves them at start and replaces itself with the agent (`process.execve`). Only names reach hc, the process arguments, state, and logs. MCP servers that need secrets are wrapped the same way.

## Consequences

- One mechanism serves every agent and MCP server.
- Because the daemon restarts lost workers itself (ADR 0008), the prefix always applies.
- A Keychain entry may ask for permission the first time it is read.
- The agent can read its own environment. Give a role only the secrets it needs.

## Alternatives considered

- **Secrets in hc `env`.** They would be stored on disk.
- **Claude Code's `apiKeyHelper`.** Good for one key of one agent; the prefix covers all.
- **A `.env` file.** Easy to commit, and to be read by workers.
