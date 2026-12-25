# 0021: wt owns worktrees; its hooks run once, at creation; only a checked commit merges

- Status: superseded by [0023](0023-an-approval-covers-one-change.md)
- Date: 2026-12-25
- Supersedes: [0009](0009-wt-and-the-merge-rule.md)

## Context

`wt merge` squashes, rebases onto the target, and fast-forwards it. If the target moved, that rebase produces code that no check has seen. `-y` runs project hooks with no approval.

ADR 0009 assumed that hooks run by `wt switch --create` come from the target branch. Building the driver (WP-03, wt 0.85.1) showed otherwise:

- wt reads hooks from the worktree the command runs in. With `-C` on the owner's checkout, that is whatever branch is checked out there, with uncommitted edits.
- `wt merge --no-rebase` squashes the branch before it rejects a moved target.
- A failed `pre-start` leaves the worktree in place. The next `ensure` adopts it and does not run the hook again. The same happens if the daemon dies between creation and hooks.

## Decision

wt makes, commits in, rebases, merges, and removes worktrees. Plain git is used only to read, and to abort a rebase that the driver started.

**Hooks.** `pre-start` and `post-start` run once, when the daemon creates the branch. The driver creates the worktree with `--no-hooks`, then runs `wt hook pre-start` and `wt hook post-start` inside the new worktree, where their text comes from the item's base commit. No other wt hook runs. A repository's `pre-merge` commands must be declared as checks.

**Setup is recorded by the engine, not inferred.** `WorkItem.worktree` is set only after creation and its hooks have succeeded. While it is unset, the daemon first removes what an earlier try left, then creates again. No worker has run at that point, so nothing of value is lost. If wt refuses the removal because of loose files, or keeps the branch because it has commits, the item becomes `blocked`.

**Commit messages** come from the daemon, through `commit.generation.command`. Workers do not commit.

**The merge rule.** The daemon merges only if every required check passed on the commit at the branch head, the worktree is clean, and the target is an ancestor of that commit. The squash may create a new commit, but its tree must equal the checked one. The merge stage does this:

1. Rebase onto the target. If it conflicts, abort the rebase and send the conflict to the implementing stage.
2. If the head changed, run all required checks again. The owner's approval stands, because the change is the same.
3. Check that the worktree is clean, because wt would add loose changes to the squash.
4. Check that the target is an ancestor of the branch. If it is not, return to step 1 without calling `wt merge`.
5. `wt merge` with `--no-rebase --no-remove --no-hooks`. If the target moved since step 4, return to step 1.
6. Compare the trees, record the target's new commit, then remove the worktree.

The daemon never passes `--force` or `-D`, and never pushes. **Merges are serial** per factory.

## Consequences

- What lands was tested as it lands. Busy targets cost repeated check runs.
- If the target moves between steps 4 and 5, the branch may be left squashed. Its content is the same, and the rebase in step 1 leads to new checks.
- Registering a factory means trusting the `pre-start` and `post-start` hooks on its target branch. They run in the daemon's process, with no time limit and no log in the journal. Setup that takes long or may fail belongs in the runner's `setupCommands`.
- `post-start` runs in the background, and wt does not say when it ends or whether it failed.
- `pre-switch`, `post-switch`, commit, merge, and remove hooks do not run for work done by the factory.
- If signing a commit fails, the item becomes `blocked` with wt's error.

## Alternatives considered

- **Run no wt hooks at all.** Simpler, and `setupCommands` already covers setup with logs and time limits. It lost because a repository that sets up worktrees with wt hooks would have to declare the same steps twice.
- **Let `wt switch --create` run the hooks.** It would run text from the owner's current checkout.
- **Plain `wt merge` after approval.** It can land untested code.
- **Drop `-y` and let the owner approve hooks.** Each changed hook would stop the daemon.
- **Open a pull request and let CI decide.** Right for teams; it is a later value of `x-sf.action`.
