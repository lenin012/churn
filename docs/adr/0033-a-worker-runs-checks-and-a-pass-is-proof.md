# 0033: A worker runs checks with `sf check`, and a pass on the same files is the proof

- Status: accepted
- Date: 2026-12-25
- Supersedes: nothing. It replaces two rules:
  - Of [0022](0022-launch-sets-the-login-and-marks-the-worker.md): "A worker may only report", including the adapter's denial of `sf` by name, as far as they apply to `sf check`. The rest of 0022 stays.
  - Of [0028](0028-a-merge-lands-the-proved-commit.md): a required check with no passing proof for the head commit is run. Now it is run only if no earlier pass can be reused.
- Changed in part by [0045](0045-a-worker-deletes-a-file-with-sf-rm.md), [0048](0048-named-tests-at-the-station-full-checks-at-merge.md), and [0051](0051-an-implementer-runs-only-the-typecheck.md).
- Affected by [0053](0053-a-tester-fixer-finishes-a-feature.md) (proposed).

## Context

The owner's need: a worker runs the tests and the typecheck, and then the factory runs the same checks on the same files to make the proof. Agents also tend to run checks too often. No check that has passed should run again on the same files.

Today a worker reports in its final message. `packages/sf/src/main.ts` refuses every `sf` command when `SF_WORKER` is set, and the adapter (`packages/agents/src/claude-code.ts`) denies `Bash(sf *)`. The implementer role may run `npm test` and `npm run typecheck` directly. The factory cannot use those runs as proof.

## Decision

**`sf check [name]` is the only `sf` command a worker may run.** With no name it runs every check that the worker's task declares. With a name, it runs that one. When `SF_WORKER` is set, the CLI must refuse every other command, including commands added later. The adapter must let `sf check` through and add no permission for any other `sf` command.

**A pass is reused as the proof.** A check that passed on the same files, with the same command, in the same work order, is not run again. "The same files" means the same git tree: the tree that a commit of the worktree would have, including new files that git does not ignore. The files must also be the same when the check ends as when it started. The pass is recorded as the proof of the commit that holds those files, whether the worker or the wrapper asked for the run. This also applies to the checks before a merge. The factory writes the record, never the worker. A proof still names one commit.

**A failed check runs again,** even if no file changed. Only a pass is reused. A timeout is a failure.

**Workers are not permitted to run the underlying test commands directly.** Roles do not list them in their permissions. Workers run the declared checks, in full, through the factory.

## Consequences

- A check that the worker passed on its final files costs nothing at the attempt's end. It costs nothing at the merge either, if the rebase leaves the tree the same. If the rebase changes the tree, the checks run again.
- A check that edits files git does not ignore gives no reusable pass.
- Cost: the permission rules and the `SF_WORKER` mark are guard rails, not a sandbox (ADRs [0019](0019-roles-render-to-isolated-launches.md) and [0022](0022-launch-sets-the-login-and-marks-the-worker.md)). A worker that removes the mark on purpose, or runs the tests through its own code, is not stopped.
- Cost: a worker cannot run one package's tests or one test file, so each try takes a full check.
- Cost: the tree does not cover what git ignores, such as `node_modules`, or the environment and the time. A pass can be reused after one of those has changed.
- Cost: a flaky check that passed once stays passed for those files.

## Alternatives considered

- **Keep the direct test commands beside `sf check`.** Those runs prove nothing, so the same checks would run twice.
- **Trust the worker's report that the checks passed.** A worker's report is not proof ([0007](0007-checks-gates-transitions.md)).
- **Match a pass by commit only.** The worker runs checks before the wrapper commits, so its pass could never count.
- **Reuse a failure too.** A failure may come from outside the files, and the worker could not try again.
