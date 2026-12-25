# 0010: A role renders to a full agent launch, so permissions are set once

- Status: superseded by [0019](0019-roles-render-to-isolated-launches.md)
- Date: 2026-12-25

## Context

The owner's complaint is "having to manage permissions per session". Claude Code 2.1.358 takes everything needed by flag: `--settings`, `--setting-sources`, `--mcp-config`, `--strict-mcp-config`, `--plugin-dir`, `--append-system-prompt-file`, `--session-id`, `--resume`, `--effort`. The spec has no permission field.

## Decision

An **agent adapter** turns a role into files in the run's directory and an argument list. v0.1 has two: `claude-code`, and `stub` for tests.

**Permissions** are declared in `x-sf.permissions`:

- `access: read | write`. `read` removes the file editing tools.
- `unlisted: deny | auto | ask`: what happens to an action no rule covers. For Claude Code these map to the modes `dontAsk`, `auto`, and `acceptEdits` (or `manual` when `access` is `read`).
- `allow` and `deny`: rules in the harness's own syntax. Deny wins.

The daemon always adds denials for `git commit`, `git push`, `git merge`, `wt`, `hc`, reading `.env` files, and the daemon's config and state paths, and an allowance for `sf report`.

**Results.** A worker ends a run with `sf report <run> --outcome <word>` and its text on standard input. This works for any agent that has a shell, and for read-only roles.

**Folder trust.** An untrusted folder makes Claude Code stop at a "Trust this folder?" prompt, and hc reports `blocked`. Claude Code's documentation says a worktree uses the trust of its main checkout; new worktrees have nevertheless been seen to prompt. The daemon handles it in this order:

1. `sf apply` fails if the main checkout is not trusted, and prints one command that opens Claude Code there for the owner to accept.
2. If a new worktree still prompts, the daemon answers the prompt itself, but only if the terminal is one it just started, no turn has begun, the folder is a worktree it created, and the owner has set `trust.worktrees: true` for that factory. Otherwise the prompt goes to the room.

The daemon does not edit `~/.claude.json`.

**Other prompts** appear in the room with the terminal's screen. The owner's answer is sent as keys.

## Consequences

- A change to a role applies to every later work item, with no per-session step.
- `allow` and `deny` rules are tied to one harness, so switching a role's harness means rewriting them.
- These rules are guard rails, not a sandbox. A worker runs as the owner's user, and checks run code the worker wrote.

## Alternatives considered

- **An agent-neutral rule language.** It would need a translator per agent and would hide which rule really applied.
- **`bypassPermissions`.** No prompts, and no limits either.
- **Results through an MCP tool.** Validated input, but every adapter would need MCP support.
- **Read the last assistant message.** It depends on an undocumented transcript format.
