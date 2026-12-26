# 0045: A worker with write access deletes a file with `sf rm`

- Status: accepted
- Date: 2026-12-26
- Supersedes: nothing. It changes in part two rules, and ends one consequence:
  - Of [0033](0033-a-worker-runs-checks-and-a-pass-is-proof.md): "`sf check [name]` is the only `sf` command a worker may run."
  - Of [0036](0036-a-spiker-runs-spikes.md): "The spiker itself still runs only `sf check`", and the CLI refusing every command but `check`.
  - Of [0030](0030-merges-wait-in-line-and-a-failed-merge-is-an-event.md): the consequence that an implementer cannot delete a file. Its rule that workers run no git stands.

## Context

A worker could not delete a file. It could not resolve a conflict between a change and a deletion by deleting, so it reported `needs_input` and the order waited for the owner.

## Decision

**A worker with write access may run `sf rm <path>` besides `sf check`.** It deletes one file of its worktree, tracked or not.

It must refuse a folder, a path outside the worktree, a link that leads outside (a dangling one too), `.git` and anything under it, a missing path, and any use outside an attempt. A link that leads inside is removed, and its target stays.

The adapter allows the command to write roles, denies it to read roles, and tells every write role about it. The CLI must refuse every other `sf` command to a worker.

## Consequences

A worker can finish work that removes a file, a conflict included. The costs:

- `sf rm` does not check a role's own `Edit(...)` deny rules or `protectedPaths`. A foreman's merge still blocks a change to a protected path.
- A deleted file that git does not track cannot be recovered.
- Deleted lines count against `diffLines`, so deleting a large file can fail an attempt.
- It takes one file per call.
- It is a guard rail, not a sandbox.

## Alternatives considered

- **Allow `git rm`.** It does not remove an untracked file, `-r` removes whole folders, and workers run no git that changes anything.
- **Allow the shell's `rm`.** No rule holds it to one file in the worktree.
- **Keep reporting `needs_input`.** The owner becomes the bottleneck.
