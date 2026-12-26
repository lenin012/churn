# 0023: An approval covers one change, and only the default branch is a merge target

- Status: accepted
- Date: 2026-12-25
- Supersedes: [0021](0021-wt-hooks-and-the-merge-rule.md)
- Affected by [0052](0052-slices-land-on-a-feature-branch.md) (proposed).

## Context

ADR 0021 let the owner's approval stand after a rebase, "because the change is the same". Nothing tested that. A review of the runtime (R1) ran the merge effects with the real wt driver and found:

- A commit added to the branch after the approval landed once the checks passed on it. The owner had not seen it, and a protected path in it was not marked.
- After `wt merge` squashes, the branch points at the squash commit. A daemon that died after landing found no checks for that commit, ran them again, and could send a merged item back to a worker.
- `wt remove` calls a branch merged by comparing it with the repository's default branch. With another target, a new branch without commits can be kept, so a failed creation hook can never be retried.
- wt uses the message it is given only when it squashes. A single commit lands with its own message.

The owner decided that an approval covers only the approved change.

## Decision

wt makes, commits in, rebases, merges, and removes worktrees. Plain git is used only to read, and to abort a rebase that the driver started.

**Hooks.** `pre-start` and `post-start` run once, when the daemon creates the branch. The driver creates the worktree with `--no-hooks`, then runs `wt hook pre-start` and `wt hook post-start` inside the new worktree, where their text comes from the item's base commit. No other wt hook runs. A repository's `pre-merge` commands must be declared as checks.

**Setup is recorded by the engine, not inferred.** `WorkItem.worktree` is set only after creation and its hooks have succeeded. While it is unset, the daemon first removes what an earlier try left, then creates again. If wt refuses the removal because of loose files, or keeps the branch because it has commits, the item becomes `blocked`.

**Commit messages** come from the daemon, through `commit.generation.command`, and end with the trailer `Work-Item: <item>`. Workers do not commit.

**The target** must be the repository's default branch. Applying a definition with another `merge.target` is refused.

**The merge rule.** The daemon merges only the change the engine recorded, only if every required check passed on the commit at the branch head, the worktree is clean, and the target is an ancestor of that commit. The squash may create a new commit, but its tree must equal the checked one. The merge stage does this:

1. If the branch head is already in the target and its tree equals the checked one, the change has landed. Go to step 8.
2. If the branch head is not the commit the engine recorded, compare `git patch-id --stable` of both, each against the target. If they differ, the item becomes `blocked`, and the message names the extra commits.
3. Rebase onto the target. If it conflicts, abort the rebase and send the conflict to the implementing stage.
4. If the head changed, run all required checks again. The approval stands, because step 2 has shown that the change is the same.
5. Check that the worktree is clean, because wt would add loose changes to the squash.
6. Check that the target is an ancestor of the branch. If it is not, return to step 1 without calling `wt merge`.
7. `wt merge` with `--no-rebase --no-remove --no-hooks`. If the target moved since step 6, return to step 1. Then compare the trees.
8. Record the target's new commit, then remove the worktree.

The daemon never passes `--force` or `-D`, and never pushes. **Merges are serial** per factory.

## Consequences

- What lands was tested as it lands, and is what the owner approved. Busy targets cost repeated check runs.
- An owner who adds a commit by hand must remove it and use `/resume`, or cancel the item. `/resume` alone blocks again.
- A patch id includes the lines around a change. If the daemon dies between a rebase and recording it, and someone else changed those lines, the item can block although nothing was added.
- If the target moves between steps 6 and 7, the branch may be left squashed. The patch id is the same, and the new head is checked again.
- An item with one commit lands under that commit's subject, not under the item's title.
- A repository that merges into another branch cannot use v0.1.
- Registering a factory means trusting the `pre-start` and `post-start` hooks on its target branch. They run in the daemon's process, with no time limit and no log in the journal. Setup that takes long or may fail belongs in the runner's `setupCommands`.
- `post-start` runs in the background, and wt does not say when it ends or whether it failed.
- If signing a commit fails, the item becomes `blocked` with wt's error.

## Alternatives considered

- **Compare commit ids.** A rebase, and a squash before a moved target, change the id without changing the content.
- **Trust every commit in the worktree.** Then a process the worker left running could add code after the approval.
- **Open the gate again for the new head.** A better answer than blocking, but the gate belongs to an earlier stage and the blueprint has no edge back to it.
- **Delete kept branches with `-D` to support other targets.** It could delete unmerged work.
- **Let `wt switch --create` run the hooks, or run none.** ADR 0021 gives the reasons against both.
- **Open a pull request and let CI decide.** Right for teams; it is a later value of `x-sf.action`.
