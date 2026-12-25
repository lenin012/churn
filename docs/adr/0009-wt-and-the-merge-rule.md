# 0009: wt owns worktrees, and only a checked commit merges

- Status: superseded by [0021](0021-wt-hooks-and-the-merge-rule.md)
- Date: 2026-12-25

## Context

The owner chose wt for worktrees. `wt merge` squashes, rebases onto the target, and fast-forwards it. If the target moved, that rebase produces code that no check has seen.

Spike S4 found a second problem. `-y` runs project hooks with no approval, and `wt merge` reads the hooks from the branch being merged. A `.config/wt.toml` written by a worker would run inside the daemon.

## Decision

wt makes, commits in, rebases, merges, and removes worktrees. Calls use `--format json` and `-y`; `switch` also uses `--no-cd`. Apart from the rebase abort below, plain git is used only to read.

**Hooks.** wt hooks run only when a new branch is created from the target, because their text then comes from the target. Every other call that accepts `--no-hooks` passes it. A repository's `pre-merge` commands must be declared as checks; `sf validate` warns if `.config/wt.toml` has any.

**Ensure a worktree:** look for the branch in `wt list --branches`. If it is absent, `wt switch --create`. If it exists, `wt switch`. `--create` on an existing branch is an error, so the lookup comes first.

**Commit messages** come from the daemon. wt takes them from `commit.generation.command`, which the daemon sets per call to print a prepared file. Workers do not commit.

**The merge rule.** The daemon merges only if every required check passed on the commit at the branch head, the worktree is clean, and the target is an ancestor of that commit. The squash may create a new commit, but its tree must equal the checked one. The merge stage does this:

1. `wt step rebase <target>`. If it conflicts, abort the rebase and send the conflict to the implement stage.
2. If the head changed, run all required checks again. The owner's approval stands, because the change is the same.
3. `wt merge <target> --branch <branch> --no-rebase --no-remove --no-hooks`. If the target has moved again, wt exits 2 with `merged: false`; return to step 1.
4. Compare the trees, record the target's new commit, then `wt remove <branch> --foreground`.

The daemon never passes `--force` or `-D`, and never pushes.

**Merges are serial** per factory.

## Consequences

- What lands was tested as it lands.
- Busy targets cost repeated check runs.
- Registering a factory means trusting the wt hooks on its target branch.
- Hooks for merge, commit, and remove do not run for work done by the factory.
- wt has no command to abort a rebase, so the driver uses `git rebase --abort` for a rebase it started.
- Commits are signed on this machine (`commit.gpgsign=true`). If signing needs a passphrase and no one is there, the item becomes `blocked` with wt's error.

## Alternatives considered

- **Plain `wt merge` after approval.** It can land untested code.
- **Drop `-y` and let the owner approve hooks.** Safe, but each changed hook would stop the daemon with an error to resolve in a terminal.
- **Open a pull request and let CI decide.** Right for teams; this repository has no remote yet. It is a later value of `x-sf.action`.
