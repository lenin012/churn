# Integration tests: restoration

The owner parked integration work on 2027-01-01 and lifted the parking for workers the same day. Workers write, repair and run integration tests again: the `integration` check has its `runFiles` block, so a worker names files with `churn check integration <file>...`, and a merge runs the integration files that its landing adds or changes.

One part of the parking remains. `fullEveryMerges` is 100000, which postpones periodic full runs and their repair drafts; it does not disable them. The owner can start `churn full-check <commit>`, which runs every declared check.

The whole layer last passed on 2026-12-31 and does not pass now. A plain run of the layer on `09bfa685` on 2027-01-01 failed 62 tests in 21 files of `packages/cli` and 1 test in `packages/definition`; the log is not in the repository. Once the repairs have landed and `churn full-check main` passes, the owner restores `fullEveryMerges: 10` and removes this document's second paragraph.

## Repairs owed since the parking

Plain `churn update` now refuses when there is no version tag, so the following fixtures under `packages/cli/test/integration/` must name `--commit` when integration work resumes:

- `release-update.test.ts`: In `first`, use `passes(top, ["update", "--commit", "refs/heads/main"], { cwd: source, main: mainOf(source) })`. In both `passes(a, ["update"])` assertions, use `passes(a, ["update", "--commit", three])`. In the failed-check and active-work refusals, use `["update", "--commit", "refs/heads/main"]`. In the overtaken case, use `run(top, ["update", "--commit", candidate])`. In the migration test, use `passes(top, ["update", "--commit", later])`.
- `release-periodic-check-turn.test.ts`: In `made`, use `[mainOf(repo), "update", "--commit", "refs/heads/main"]`. In `update()`, use `[cli, "update", "--commit", mainHead()]`.
- `layered-full-check.test.ts`: In the local `update` helper, use `[main, "update", "--commit", "refs/heads/main"]`.
- `pending-runtime-update.test.ts`: Use `const compatible = await update(["--commit", landed]);` and `const again = await update(["--commit", landed]);`.
