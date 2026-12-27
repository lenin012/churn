# 0069: A factory may live in a project home, and work pins its commit

- Status: proposed
- Date: 2026-12-27
- Supersedes: only the placement of the declaration in `<repo>/.factory/` of [0024](0024-terminals-are-found-by-labels.md). Its terminal labels and the other state paths stay.
- Related: [0070](0070-home-approval-and-landing-proofs.md) (approval and landing), [0061](0061-bootstrap-a-factory-from-a-static-starter.md) (onboarding), [0062](0062-prove-check-changes-from-the-landing-commit.md) (changed checks).

## Context

A work repository cannot carry `.factory/` ([spike report](../../spikes/project-home/REPORT.md)). The tree's layout, file formats and identity are the Open Factory Spec's, pinned at `131a6e0` (`SPEC.md:18-72`, [0004](0004-open-factory-spec.md)). Finding the tree outside the code repository is this runtime's own. The spike did not settle whether the spec requires the tree inside the repository that it describes.

## Decision

**Placement.** A project home is a Git repository of its own for one factory, with `.factory/` and the files that the factory names at the same paths as before. It is the top of its checkout. It shares no Git directory with the code checkout, and lies apart from it and from the state directory. A new home is not inside another Git repository.

**Registry authority.** Only the owner's `config.yaml` says where a factory is: `factories: [{ path, home: { path, commit } }]`. One entry names each checkout and each home. Nothing in the code repository or the home can point elsewhere. `commit` is the approved commit ([0070](0070-home-approval-and-landing-proofs.md)). `churn home migrate` makes a home from the committed factory of a checkout, and `churn home relink` records a move.

**Pins.** A work order records the approved commit that it was made with, its home pin. Its foreman, its workers and their attempts read that commit, so an edit or a later approval in the home does not reach them. What lands is judged by the approved commit at the time (0070).

**No fallback.** A registered home that cannot be used is refused with a remedy. The checkout's `.factory/` is never read in its place: `churn roster` and the dashboard only say that it is ignored. A moved checkout that lost its registration is refused too. Work from before a home does not continue with one, and pinned work does not continue without its home: finish or cancel it first. A repository with no home is read from itself, as before.

**Worker permission boundary.** A Claude Code worker is denied edits of the home, and reads and edits of the config directory. These are the agent's permission rules, not a sandbox: a command that a worker or a check runs has the owner's rights. Reading from an approved commit keeps an edit of the home's files from taking effect.

**Worktrunk.** With a home, a new worktree runs only the hooks of the owner's `wt` config, never those of the code repository.

**Memory.** With a home, a merged order's page is written to ai-memory only if `.ai-memory.toml` is committed in the commit that landed ([0029](0029-workers-get-project-memory-through-hooks.md)).

## Consequences

- A code repository can be worked on without any factory file in it.
- Cost: the factory has a second repository, which the owner keeps and backs up. A lost home stops its work.
- Cost: a change to the factory is a commit in the home and an approval, not part of a code change.
- Cost: that `wt`'s `user:` filter leaves out every hook of the repository has not been verified.

## Rollout and undo

The home adds columns and a table to every `churn.sqlite`.

- *Preflight:* hold new work and wait until no attempt, wake, merge, curator or lead runs. Take a consistent copy of every `churn.sqlite` with SQLite's backup, not a file copy, because committed rows sit in the write-ahead log. Run `PRAGMA integrity_check` on each copy.
- *Why nothing may run:* an old connection keeps working after the migration, but an old attempt wrapper opens the database again at its end, is refused, and cannot record its result.
- *Failed migration:* it rolls back whole. Go back to the old code.
- *Applied migration:* a plain Git revert is not enough, because old code refuses the newer schema. Revert the behavior but keep the `migrations` entries.
- *Restoring the copy:* only when nothing was written since it was taken. Otherwise that work is lost.
- *Before older code runs:* remove `home:` entries, which it refuses. Pinned orders must be finished first.

## Alternatives considered

- **A folder in the state or config directory with no Git.** It has no commit to approve, pin or compare.
- **A pointer file in the code repository.** The repository would still carry a factory file, and a worker could change it.
- **Read the checkout's `.factory/` when the home fails.** The factory would change without the owner knowing.
- **Read the home's working files.** A half-finished edit would become live.
