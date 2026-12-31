# 0120: Enforce the Codex worker launch boundary

- Status: proposed
- Date: 2026-12-31

## Context

[ADR 0118](0118-stage-codex-worker-rollout.md) gives a Codex worker a sandbox profile and a `PreToolUse` hook. The profile denied the factory's state, configuration and `.env` files, but not the login file of the Codex home, `auth.json`. The hook compared protected paths as text, so a link, a second spelling of a path, a wildcard or a recursive read could reach them.

## Decision

**Login file.** The profile and the hook protect `auth.json` and `.env` of the Codex home and, if one is a link, its target. Codex itself runs outside that sandbox, so its login still works.

**Aliases.** A path is protected if its text, ignoring case, is in a protected entry, or if the path or one of its ancestors is the same file as an entry. For a path that does not exist, the nearest existing ancestor counts.

**Wildcards.** The hook refuses an unquoted wildcard unless the part before it is in the worktree, no `..` follows it, and everything that it can reach is in the worktree and not protected. The hook expands it as a superset of the shell's expansion. It refuses `***`, an unclosed `[` and more than 20,000 entries.

**Recursive reads.** `find`, `rg`, `grep`, `egrep`, `fgrep`, `diff`, `ls -R` and `git --no-index` are refused if a word or the working folder holds a protected entry.

Steps 2 to 4 of this work order add the rest of the launch boundary.

## Consequences

- The login file cannot be read by name, through a link or through a pattern.
- The hook does not walk links below a folder that is read recursively. The sandbox profile denies those.
- Some harmless commands are refused, such as `rg / src`, where `/` is a pattern.
- A wide pattern, such as `**` over installed packages, can pass the limit and be refused.

## Alternatives considered

- **`fs.globSync` for wildcards.** Its handling of dotfiles and links differs from the shell's.
- **Refuse a start whose `auth.json` is a link.** A linked file is a normal way to log in.
- **Refuse every wildcard.** Workers use patterns inside their worktree all the time.
