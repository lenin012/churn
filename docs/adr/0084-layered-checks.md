# 0084: With layered checks, an ordinary merge leaves out the `full` checks

- Status: proposed
- Date: 2026-12-28
- Supersedes: nothing. For a definition with `x-churn.layeredChecks.enabled: true` only, it replaces parts of two ADRs; the rest of each stays:
  - Of [0048](0048-named-tests-at-the-station-full-checks-at-merge.md): that a merge runs every declared check, and which worker runs take the test line's turn.
  - Of [0051](0051-an-implementer-runs-only-the-typecheck.md): that an implementer's only check is `typecheck`.
- Changed in part by [0085](0085-periodic-full-checks-and-integration-repairs.md) (proposed).
- Changed in part by [0094](0094-run-changed-full-check-files-before-landing.md) (proposed).
- Related: [0050](0050-each-project-has-one-test-line.md), [0062](0062-prove-check-changes-from-the-landing-commit.md), [0070](0070-home-approval-and-landing-proofs.md), [0082](0082-installations-run-owner-selected-releases.md)

## Context

Each ordinary merge runs the whole test suite, one merge at a time. The suite is slow, and most of its time goes to tests that start processes. The owner's need: an ordinary merge takes about a minute, and the slow tests still have a place where they run.

## Decision

**A factory opts in.** `x-churn.layeredChecks.enabled: true` turns the layers on, and then every check declares a `level`. Without the switch, 0048 and 0051 hold unchanged.

**The level is the earliest gate that runs a check.**

| Level | Meant for |
|---|---|
| `station` | A worker, and the merge |
| `merge` | The merge |
| `full` | Only a full gate |

A stage's `checks` still decide what a worker runs. The runtime treats `station` and `merge` alike.

**An ordinary merge runs every declared check but those of level `full`,** on the commit that lands. No name adds a `full` check to it: not a task's, and not an earlier failure's. If none is left to run and no task names another, only the owner merges.

**Only a `full` check takes a turn in the test line** at a station, in a `churn check` and at the attempt's end. Other checks run at once. A merge holds the line as before.

**An implementer runs the typecheck and its unit files.** It gets `typecheck`, and also `unit` if its task has that check with `runFiles`. It may name more unit files.

**A change of the switch, a level or a check needs the owner's merge with every check** (0062), `full` ones included.

**Home approval runs every check** when the switch, a level or a check changes (0070). **`churn update` runs every check** of the commit that it takes (0082).

**A station run and `churn full-check <commit>` are diagnostics, never proofs.** No run at a station counts at a merge. `full-check` runs every check of one commit in a copy of its own and records nothing.

## Consequences

- An ordinary merge and most worker runs no longer wait for the slow tests.
- Cost: a change can land and break a `full` check. Nothing runs one by itself; until something does, only the owner's `churn full-check`, a change of checks, a home approval or `churn update` finds it.
- Cost: an implementer's attempt takes longer by its unit files.
- Cost: the runtime reserves a second check name, `unit`.
- Cost: an installation needs a runtime that knows the new keys before its factory can declare them.

## Alternatives considered

- **Run the whole suite at each merge, but faster.** Caching and splitting files did not bring it near the target.
- **Pick the merge's tests from the changed files.** It needs a dependency graph, and it misses files that are read and not imported.
- **Run the `full` checks after each landing.** It needs stored status and a way to repair a broken branch. That is later work.
