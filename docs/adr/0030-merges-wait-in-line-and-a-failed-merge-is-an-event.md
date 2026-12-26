# 0030: Merges wait in line for each repository, and a merge a worker can fix goes back to the foreman

- Status: accepted
- Date: 2026-12-25
- Supersedes: nothing. It replaces three parts of earlier ADRs and leaves the rest. Of [0028](0028-a-merge-lands-the-proved-commit.md): "any failure blocks the order", "only an open order merges", and "one commit per attempt" for an order that met a conflict. Of [0026](0026-the-foreman-is-pi-run-per-event.md): an event now has three kinds.
- Affected by [0049](0049-a-review-approves-each-change.md), [0050](0050-each-project-has-one-test-line.md), [0052](0052-slices-land-on-a-feature-branch.md), and [0053](0053-a-tester-fixer-finishes-a-feature.md) (proposed).
- Related: [0054](0054-the-roster-groups-a-features-orders.md) (proposed) shows the place in line.

## Context

The owner does not want to be the bottleneck for merges into the local target branch. The owner's gate is the push to a remote, which no part of the factory does.

Under ADR 0028 the factory could not run that way:

- The lock is per work order. Two orders of one repository that finish together both run their checks, one lands, and the other runs its checks again. With more orders the last one uses up its 4 tries and blocks.
- A conflict, or a check that fails on the rebased commit, blocks the order until the owner replies.
- Nothing enforces `x-sf.protectedPaths`, so under `merge.policy: auto` a worker's change to `.factory/` would land and rewrite the worker's own rules.
- The rebase signs commits with no time limit.

Workers run no git command that changes anything. The wrapper does all git, and that stays.

## Decision

**One merge at a time for each repository.** A merge takes the repository's lock, then the order's lock, and waits as long as it takes. The lock is a file under the state directory, named by a hash of the repository's path. The retries for a moved target stay, for commits made outside the factory.

**The owner or the foreman gives the command, and the merge knows which.**

| | The owner (`sf merge`) | The foreman (`merge` tool, policy `auto`) |
|---|---|---|
| Order's state | `open`, or `blocked` | `open` |
| Every task passed | required | required |
| Protected paths | not checked | a change to one blocks the order |
| After a `merge_failed` event | allowed | refused until a later event |

**A foreman's merge never lands a change to a protected path.** After the rebase, the merge lists the paths that differ from the target and match a pattern of `x-sf.protectedPaths`. Git's own ignore matcher decides, with only those patterns, read from the main checkout's definition. If any path matches, the order is blocked with the paths, and only the owner's merge lands it.

**A merge that a worker can fix becomes an event.** The event kind is `merge_failed`. It has two causes:

- `conflict`: the branch does not rebase onto the target. The event names the files.
- `check`: a required check failed on the rebased commit. The event names the checks and their logs.

The merge records the event, reopens the order if it was blocked, and wakes the foreman. The foreman adds a task and starts an attempt. When the order has as many `merge_failed` events since the owner's last input as `limits.attempts`, the next failure blocks the order. Every other failure blocks the order as before. So does a failure of an order that has no foreman.

**An attempt of a task with checks starts on the current target.** Before the worker starts, the wrapper rebases the branch onto the target. It skips the rebase if the worktree holds uncommitted work or an unresolved conflict. A task without checks is not rebased.

**A conflict is one commit that the worker resolves and the wrapper finishes.**

1. The wrapper builds the tree of the target merged with the branch, conflict markers included, without touching the worktree.
2. It puts that tree on the target as one unsigned commit with the subject `sf: unresolved`. The commit's body holds the conflicted files, git's notes, and the subject of each commit it replaces.
3. It moves the branch to that commit. The worktree is clean, on its branch, and holds the order's whole change.
4. The worker's brief gains a section with the files and the notes. The worker removes every marker and runs no git.
5. When the worker reports `done`, the wrapper amends that commit into one signed commit. If a marker is left in a conflicted file, the attempt fails and names the files. If the resolution equals the target, the branch returns to the target.

No rebase or merge is ever left open in a worktree. A merge refuses a branch whose head is an unresolved conflict.

**The rebase has the time limit of a commit.** Past it, the rebase is aborted and the merge or the attempt fails.

**This repository's factory uses `merge.policy: auto`.** Its review stage has no gate. Nothing is pushed.

## Consequences

- Checks are the only sign-off until a reviewer exists. A wrong change that passes them lands on the local target, and later orders build on it. The owner undoes it with a revert before the push.
- The target moves under the owner's own checkout whenever an order finishes.
- An order that met a conflict lands as one commit. The subjects of its earlier commits are in that commit's body.
- A proof names a commit, and the rebase at an attempt's start gives new commits. The old proofs go unused, and the merge proves the commit it lands.
- A merge waits behind another order's checks. A merge also holds the line while it waits for its own order's lock, which a wake holds while the foreman decides.
- The lock is not first come, first served.
- A merge that dies while it waits, such as at a reboot, is not started again. The owner gives the command.
- If every worker is busy when a `merge_failed` event arrives, the foreman's attempt is refused and it blocks the order.
- An implementer cannot delete a file, so it cannot resolve a conflict between a change and a deletion by deleting.
- After a rebase that changes the lock file, `node_modules` is stale until a worker runs `npm ci`.
- A signing key that asks for a passphrase or a touch stops a merge at the time limit, and then the owner is the bottleneck again.
- The roster marks an order "Merging" until it is `merged` or `blocked`. After a `merge_failed` event the order is `open`, so the mark stays until the roster is opened again.

## Alternatives considered

- **Leave the rebase open for the worker and continue it from the wrapper.** It stops once for each conflicting commit, and a killed wrapper or a lost attempt leaves a half-done git operation that every later command trips over. An abort throws away the worker's partial resolution. It lost to the conflict commit, which is ordinary state: a clean worktree on its branch.
- **Let the worker run `git rebase`.** It needs rules that allow history changes in every implementer task, and a rebase asks for an editor. It lost because workers run no git.
- **Rebase only after a `merge_failed` conflict.** The attempt would have to learn the cause from the event that started it, and loses it when another event starts the retry. Rebasing at every start needs no such link and finds a conflict before the work, not after it.
- **Keep the per-order lock and raise the retries.** Each retry runs every check again. It lost to waiting in line, where each order rebases once.
- **A merge commit on the branch in place of the conflict commit.** A later rebase flattens it and loses the resolution.
- **Block on a protected path for the owner's merge too.** The owner is the one who may change those paths.
