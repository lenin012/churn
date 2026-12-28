# 0048: A worker runs its own test files, and the merge runs every check

- Status: accepted
- Date: 2026-12-26
- Supersedes: nothing. It replaces parts of three ADRs; the rest of each stays:
  - Of [0033](0033-a-worker-runs-checks-and-a-pass-is-proof.md): bare `sf check` runs every check of the task; workers run the declared checks in full; a worker cannot run one test file; a pass of a worker's run counts at the merge.
  - Of [0041](0041-an-unchecked-order-is-proved-by-every-check.md): which checks a merge requires, and that the owner's merge runs only those the tasks name.
  - Of [0028](0028-a-merge-lands-the-proved-commit.md): the required checks are those named by a task of the order.
- Changed in part by [0051](0051-an-implementer-runs-only-the-typecheck.md).
- Changed in part by [0084](0084-layered-checks.md) (proposed), for definitions with layered checks.
- Affected by [0052](0052-slices-land-on-a-feature-branch.md) and [0053](0053-a-tester-fixer-finishes-a-feature.md) (proposed).

## Context

Each try of a worker took the full suite, and several workers ran it at once. The owner's need: a worker runs the tests of its change, and the full suite runs when the change is about to land.

## Decision

**A check declares what a worker leaves out.** With `workerDefault: false`, bare `sf check` skips the check, `sf check <name>` runs it, and the attempt's end runs it only if the worker asked for it. With `runFiles: { run, files }`, a worker never runs the check's `run`: it runs `runFiles.run` on selected files only. `files` is a git glob from the repository root.

**The selection is the picked and the named files.** Picked: the regular files that match the glob and that the branch or the worktree adds or changes since it left the merge target. Named: those given to `sf check <name> <file>...`; they must match the glob, and they stay selected for the attempt. A path is one literal argument. One with a leading `-` or one of `* ? [ \`, or a link, is refused. With no selected file, the check passes and runs nothing.

**Each file has a proof of its own.** One run takes all selected files with no pass on the current tree and the same command. They share its result and its log. At the attempt's end, the wrapper picks again on the final tree and reruns the files whose proof is stale.

**A failure ends the run.** `sf check` stops at the first failed check, names those not run, and shows the last 20 lines of the log. In this factory, `runFiles.run` runs one package at a time and stops at the first package that fails; the files of one package run together, three at a time.

**A factory with either key has the full merge gate.** When a merge would land a new commit, the owner's or the foreman's, every declared check must have a proof that a merge made for that commit, including checks with `required: false`. Those without one are run in declared order, under the repository's merge lock, in full. A proof from an attempt does not count. A proof of an earlier merge of the same commit does. A merge that lands nothing needs no check. A check that a task names, or that failed for the foreman, and is no longer declared is refused.

**A factory with neither key keeps the earlier rules.**

In this factory, `install` has `workerDefault: false`, `test` has `runFiles`, and the merge runs install, typecheck, and the full suite.

## Consequences

- A try costs the typecheck and the tests of the change.
- Cost: a change can break a test that nobody selected, and the worker learns of it only at the merge.
- Cost: each new candidate runs the whole gate, even if the worker just passed, and holds the repository's merge line while it does.
- Cost: the owner can no longer land an unproved commit in such a factory.
- Cost: a proof of one file says nothing about the other files that ran with it, or about those that did not.
- The new gate is read from the target's definition, so the change that turns it on lands under the previous rules.

## Alternatives considered

- **Pick the tests that import a changed file.** It needs a dependency graph, and it misses files that are read and not imported.
- **Keep the full suite for each worker.** It is what this replaces.
- **Run one file at a time.** It loses the concurrency within a package.
