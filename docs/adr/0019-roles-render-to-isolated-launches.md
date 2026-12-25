# 0019: A role renders to a launch that loads nothing else, and denies what is not listed

- Status: accepted
- Date: 2026-12-25
- Supersedes: [0010](0010-roles-render-to-launches.md)

## Context

The owner's complaint is "having to manage permissions per session". Spike S3 rendered one role to one Claude Code command line that needed no permission step, and settled what ADR 0010 left open:

- A git worktree inherits folder trust from its main checkout.
- `dontAsk` refuses what no rule allows. `auto` lets a classifier decide, and can raise a dialog that hc does not report.
- `--setting-sources ""` loads only what the launcher declares. It also drops the repository's `CLAUDE.md`, its `.claude/skills`, and the owner's hooks and settings.

## Decision

An **agent adapter** turns a role into files in the run's directory and an argument list. v0.1 has two: `claude-code`, and `stub` for tests.

**Isolation.** The `claude-code` adapter passes `--setting-sources ""`, `--settings`, `--mcp-config`, `--strict-mcp-config`, `--append-system-prompt-file`, and `--plugin-dir`. A worker sees only what the definition declares.

**Repository guidance.** A role lists the files it needs in `x-sf.guidance`, for example `[AGENTS.md]`. `sf apply` reads them at the applied commit into the definition. The adapter puts them before the role's own instructions. `sf validate` warns if the repository has a root `CLAUDE.md` or `AGENTS.md` that no role lists, and if a listed file imports another with `@`.

**Permissions** are declared in `x-sf.permissions`:

- `access: read | write`. `write` allows edits inside the worktree. `read` removes the file editing tools.
- `unlisted: deny | auto | ask`, for an action that no rule covers. **The default is `deny` for both access levels.** The same rules then give the same behavior on every run, and a worker never waits for a tool prompt. A role may choose `auto`; it accepts a classifier's judgment.
- `allow` and `deny`: rules in the harness's own syntax. Deny wins.

The daemon always adds denials for `git commit`, `git push`, `git merge`, `wt`, `hc`, reading `.env` files, and the daemon's config and state paths, and an allowance for `sf report`. Refused actions are shown with the run, so that a missing rule can be added to the role once.

**Results.** A worker ends a run with `sf report <run> --outcome <word>` and its text on standard input.

**Folder trust.** The owner accepts the main checkout once, with `sf trust`. `sf apply` fails until then. The daemon does not answer trust prompts and does not edit `~/.claude.json`.

**Other prompts** appear in the room with the terminal's screen. The owner's answer is sent as keys.

## Consequences

- A change to a role applies to every later work item, with no per-session step.
- A new role will be refused some commands until its list is complete. A worker that cannot go on reports `failed`.
- The owner's hooks and personal instructions do not apply to workers. What a worker needs must be in the definition.
- Claude Code reuses the system prompt of a resumed session. This is safe because a work item pins its definition (ADR 0005).
- Rules are tied to one harness, and they are guard rails, not a sandbox. Checks run code the worker wrote.

## Alternatives considered

- **`auto` as the default for `write`.** Fewer refusals, but the result of the same command can differ, and its dialog blocks unseen.
- **Load the repository's own settings.** Its allow rules, hooks, and imports would widen what the role declares, and a worker could edit them on its branch.
- **Always include `CLAUDE.md`.** Simple, but often written for a person's session, with rules a worker must not follow.
- **Let the daemon accept trust prompts.** Not needed, since worktrees inherit trust.
- **`bypassPermissions`.** No prompts, and no limits either.
- **An agent-neutral rule language, or results through an MCP tool.** Each adds work to every adapter.
