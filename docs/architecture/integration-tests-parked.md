# Integration tests: restoration

The owner parked integration work on 2027-01-01 and lifted the parking for workers the same day. Workers write, repair and run integration tests again: the `integration` check has its `runFiles` block, so a worker names files with `churn check integration <file>...`, and a merge runs the integration files that its landing adds or changes.

One part of the parking remains. `fullEveryMerges` is 100000, which postpones periodic full runs and their repair drafts; it does not disable them. The owner can start `churn full-check <commit>`, which runs every declared check.

The whole layer last passed on 2026-12-31 and does not pass now. A plain run of the layer on `09bfa685` on 2027-01-01 failed 62 tests in 21 files of `packages/cli` and 1 test in `packages/definition`; the log is not in the repository. Once the repairs have landed and `churn full-check main` passes, the owner restores `fullEveryMerges: 10` and removes this document's second paragraph.
