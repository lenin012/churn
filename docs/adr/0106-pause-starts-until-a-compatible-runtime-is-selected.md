# 0106: A landing that needs a newer Churn release pauses its project until one is selected

- Status: proposed
- Date: 2026-12-29
- Supersedes: nothing
- Related: supplements [0062](0062-prove-check-changes-from-the-landing-commit.md), [0082](0082-installations-run-owner-selected-releases.md) and [0089](0089-record-default-branch-merge-recovery.md)

## Context

A landing in Churn's own source can change the factory definition in a way that only the new code reads. The selected release ([0082](0082-installations-run-owner-selected-releases.md)) then cannot read the candidate, so the merge cannot compare its checks ([0062](0062-prove-check-changes-from-the-landing-commit.md)), and after such a landing it could not start work in that project either.

## Decision

**Only the owner's merge may read a candidate with the candidate's own loader.** This applies only to the source checkout of a selected release, for a nonempty landing on the default branch, with no project home. The foreman hands the merge to the owner without running that loader.

**The candidate's definition supplies check declarations only.** The target keeps its authority over the account, review, the gate, protected paths and policy. A candidate that its own loader rejects, or whose merge target is not the default branch, stays invalid.

**The wait is recorded before the fast-forward.** It becomes a landed wait only when the target holds the commit.

**The selected release clears the wait once it can read the landed commit.** The checks of `churn update` do not change, and nothing updates automatically.

## Consequences

The owner can land a change that the selected release cannot read, and the project starts no work that the release would read wrongly. Costs:

- The candidate is installed during the merge's turn in the test line.
- The candidate's loader gets a short environment and a scratch home, but the operating system does not sandbox it.
- The candidate must already contain the `definition-info` command.
- Other merges already in line are blocked and must be asked for again.
- A rollback made after the wait has cleared behaves as it does today.

## Alternatives considered

- Refuse the landing until the owner updates: `churn update --commit` can take the unlanded commit, but the owner should not have to run the whole installation on code that has not landed.
- Update automatically after the landing: only the owner changes the runtime.
- Read every candidate with its own loader: it would run unapproved code for the foreman and for repositories whose definition the release can read.
