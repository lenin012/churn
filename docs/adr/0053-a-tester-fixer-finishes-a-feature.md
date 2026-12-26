# 0053: A tester-fixer finishes a feature

- Status: proposed
- Date: 2026-12-26
- Supersedes: nothing. It replaces or adds to parts of eight ADRs, as far as said below; the rest of each stays:
  - Of [0026](0026-the-foreman-is-pi-run-per-event.md): the foreman is asked about every end of an attempt.
  - Of [0027](0027-intake-wakes-and-the-foremans-three-tools.md): any order that is not direct gets a planner task first, and `add_task` takes any role but the foreman.
  - Of [0030](0030-merges-wait-in-line-and-a-failed-merge-is-an-event.md): the foreman gives a failed merge's fix to any worker.
  - Of [0033](0033-a-worker-runs-checks-and-a-pass-is-proof.md) and [0048](0048-named-tests-at-the-station-full-checks-at-merge.md): a pass of a worker's run is a proof, and an attempt's end runs what the worker asked for.
  - Of [0049](0049-a-review-approves-each-change.md): every merge needs an approval, and a later attempt voids one.
  - Of [0050](0050-each-project-has-one-test-line.md): tester-fixer runs do not join the test line.
  - Of [0052](0052-slices-land-on-a-feature-branch.md): live enrollment stays off, and nothing carries a feature target to the default branch.

## Context

ADR 0052 puts a feature's slices on a branch of their own, with no check run. Something has to prove the whole feature, fix what is broken, and land it. A standalone order whose landing fails a check needs a worker that can run the tests.

## Decision

**The tester-fixer is the worker of the blueprint's first verify stage.** In a factory with it and a review stage, handing in a feature enrolls it.

**The landing order lands the whole feature.** Hand-in makes it with the slices. It waits for all of them, and its first task, a tester-fixer's, then starts without the foreman. The brief carries the need, the decisions, each slice with its proof and report, and the whole diff. Its branch starts from the feature target, which must hold every landed slice. It merges into the default branch with every declared check.

**Only the tester-fixer works on a landing order,** conflicts included. Another such task needs a failed merge or the owner's word. When all its tasks pass, the code asks for the merge if the policy is `auto`.

**On any other order the tester-fixer only fixes a failed check** of the newest merge. A conflict there still goes to the implementer or the spiker.

**Its `sf check` runs are diagnostics.** A run other than the typecheck takes a turn in the project's test line. The attempt's end proves only the typecheck; the tests are proved by the merge.

**A landing order needs no review.** Its slices were reviewed. Elsewhere, a tester-fixer's change needs a new review, but an attempt that committed nothing new leaves the approval in place.

**An order outside the feature that the lead makes wait for a slice waits for the landing order.**

**The owner keeps authority over protected paths.** A foreman's merge, a landing order's included, still refuses to change one; only the owner's merge lands it.

## Consequences

- A feature reaches the default branch whole, after one full gate.
- Cost: the tester-fixer's fixes to a feature are not separately reviewed. The merge's checks are their only sign-off.
- Cost: a tester-fixer's diagnostics can hold up its own project's line, landings included.
- Cost: the feature target remains after the feature lands.
- Cost: a slice that waits for an order outside the feature may not have that order's code, because that order lands on the default branch and the slice starts from the feature target.

## Alternatives considered

- **Review the tester-fixer's fixes to a feature.** It costs another run over the whole diff.
- **Count the tester-fixer's test runs as proofs.** They run only picked and named files, not the full suite.
- **Give a failed check to the implementer.** It runs no test (ADR 0051).
