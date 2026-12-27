# 0028: A merge lands the proved commit by fast-forward, and the factory declares who gives the command

- Status: accepted
- Date: 2026-12-25
- Supersedes: nothing. It replaces the merge rule of [0023](0023-an-approval-covers-one-change.md), which was written for the daemon that [0025](0025-no-daemon-tables-events-herdr-app.md) removed. The target rule of 0023 stays.
- Affected by [0058](0058-retired-failures-count-as-settled.md) (proposed): the rule that every task has passed.

## Context

A proof names a commit (ADR 0025). The orchestrator merged a work order of two commits with `wt merge`, which squashed them into a new commit, `f19f72a`, with the subject "Squash commits from sf/...". No proof names that commit, and both workers' subjects were lost.

The owner wants no gate in the funnel, and also wants each slice used before it is trusted with more.

## Decision

**`sf merge <order>` lands the commit that the checks passed on.** It refuses unless the order is open, has a task, has no running task, and every task has passed. Then, under the order's lock:

1. It rebases the branch onto the target. A conflict blocks the order with the files.
2. The required checks are every check named by a task of the order. Each one that has no passing proof for the branch's head commit is run on it, and its proof is recorded. Any required check without a passing proof for that commit blocks the order.
3. It fast-forwards the target to that commit. Nothing is squashed. If the target moved, it starts again from step 1, at most 3 more times.
4. It confirms that the target's head is the proved commit, sets the order `merged` with that commit, and removes the worktree and the branch.

**The factory declares who gives the command.** With `merge.policy: manual`, the default, the owner does, from the roster or the command line. With `auto`, the foreman gets a fourth tool, `merge`, with the same refusals, and the wake runs the merge after pi exits.

**A blocked merge is retried by a reply.** `sf say` reopens the order.

## Consequences

- The target branch holds one commit per attempt that committed, with the subject the worker gave. A failed attempt's commit lands too.
- A rebase gives new commits, so the checks run again before the merge. Merging an order that is behind the target costs a full run of its checks.
- Nothing is pushed. The merge is local.
- The first real merge took 0.6 seconds: the target had not moved, so the task's proofs held.
- An order whose tasks name no check merges with no proof.
- `x-sf.protectedPaths` is not enforced by the merge. Under `auto`, nothing stops a change to `.factory/` from landing.
- The rebase signs commits and has no time limit. A waiting passphrase prompt holds the order's lock.
- No reviewer exists. Under `auto`, checks are the only sign-off.

## Alternatives considered

- **Squash, and require the squash commit's tree to equal the checked tree** (ADR 0023). It lost because the commit on the target is then one that no proof names, and because per-task subjects are worth keeping.
- **A merge commit.** It lost for the same reason: a new commit with no proof.
- **Merge as a task with its own attempt and terminal.** It would show the merge's checks in the roster. It lost because it adds a kind of task with no worker; the merge writes its log to `<state>/orders/<slug>/merge.log` instead.
