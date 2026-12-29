# `churn report` performance

How long `churn report --days 30 --json` takes, before and after its Git work was batched, and with `--previous`. The baseline was taken before any change to the product code: the product source it measures is that of commit `b0a32eb`.

## Fixture

`packages/cli/test/integration/report-performance.test.ts` builds a throwaway repository and state directory of about this repository's size. It asserts the report's figures and no wall-clock time.

| | |
|---|---|
| Groups | 240: 150 landed in the last 30 days, 50 landed earlier, 20 open, 20 cancelled |
| Orders | 480 |
| Attempts | 1,120 |
| Curator and foreman runs | 220 |
| Commits | 1,465 over 400 files, 1,000 of them base commits |
| Database | 1,822,720 bytes |
| Expected in the window | 150 landed, 1,400 changed lines, 1,063 runs, 170 settled orders |

With `CHURN_REPORT_BENCHMARK=1`, the file spawns the command twelve times: once for the figures, five times without and five times with `--previous` for the wall times, and once for the profile. Without the variable it spawns the command once, for the figures, and skips the timings. The baseline, from before `--previous`, spawned it seven times, at about 5 s each. The file's total run time was not measured.

## Machine

Apple M4 Pro, 12 CPUs, 24 GB, macOS (Darwin 27.3.0), Node v24.20.0, git 2.50.1 (Apple Git-155).

## Commands

From the repository root:

```sh
cd packages/cli && CHURN_REPORT_BENCHMARK=1 node --import tsx --test test/integration/report-performance.test.ts
```

The figures are written to `node_modules/.cache/report-performance.json` at the worktree root.

The timings run only with `CHURN_REPORT_BENCHMARK=1`. A check does not set it, so the gate and `churn check integration` skip them: on a busy machine the run under `--cpu-prof` sometimes never ends. In the stuck process the main thread waits for a lock in `crypto.getHashes()` and the profiler's signal interrupts it again and again (Node v24.20.0, macOS 27.3.1).

## Baseline

| Figure | Fixture | This project |
|---|---|---|
| Wall time, five runs | 5,152, 5,068, 4,776, 4,829, 4,933 ms | pending |
| Wall time, median | 4,933 ms | pending |

One more run, under `--cpu-prof`, took 5,095 ms with 5,058 ms sampled:

| Phase | What is counted | Time |
|---|---|---|
| Git | `changedLines` | 4,733 ms |
| Startup and configuration | everything outside `reportOf` | 230 ms |
| SQLite | `reportRecords` | 44 ms |
| Grouping | the rest of `recordsIn`, with `lifetimeRuns` (20 ms) | 35 ms |
| Other in `reportOf` | the rest of `reportOf` | 13 ms |
| Pricing | `summarize` | 2 ms |

## Profile findings

- Git is about 94 % of the sampled time. `changedLines` runs `git log` and `git diff` once each for every group that landed in the window.
- All other work in `reportOf` is under 100 ms together. The profile does not separate the outbox scan for `mergedAt` from the rest of `reportRecords`.
- This agrees with the owner's measurement of this repository on an idle machine: 4.7 s for a 30-day report, about 4.3 s of it in `spawnSync` for about 280 `git` processes, and about 20 ms in all database queries. It was not reproduced here.

## After batching Git

`changedLinesOf` now reads the history in pages of 1,000 commits and counts all landings with one `git diff-tree --stdin`. The same fixture and machine:

| Figure | Before | After |
|---|---|---|
| Wall time, five runs | 5,152, 5,068, 4,776, 4,829, 4,933 ms | 338, 41,728, 384, 357, 381 ms |
| Wall time, median | 4,933 ms | 381 ms |
| Profiled run, sampled | 5,058 ms | 367 ms |
| Git (`changedLines`, after it `changedLinesOf`) | 4,733 ms | 46 ms |
| Startup and configuration | 230 ms | 227 ms |
| SQLite | 44 ms | 50 ms |
| Grouping | 35 ms (`lifetimeRuns` 20 ms) | 35 ms (`lifetimeRuns` 24 ms) |
| Other in `reportOf` | 13 ms | 6 ms |
| Pricing | 2 ms | 1 ms |

A second benchmark run gave 352, 351, 376, 346 and 349 ms (median 351 ms), with 48 ms in Git of 350 ms sampled.

The fixture median is under 2 s. In the first run, the second of the five timings took 41.7 s. It did not recur in the second run, and its cause is not known: the benchmark keeps only a timing's wall time. This project's records have not been measured after the change.

`git diff` is still used for a single landing, when the batch fails, and when `diff.ignoreSubmodules` or a diff driver's `algorithm` is set, which `diff-tree` options do not reproduce. `diff.renames` and `diff.algorithm` are passed to `diff-tree` as options.

Skipped, because together they could save less than 100 ms on the fixture:

- Grouping: `lifetimeRuns` still rebuilds every run for every group, and `recordsIn` still builds one set and filters the rows for each group.
- SQLite: `mergedAt` in `timingRecords` still scans the outbox once for each order.

## With `--previous` and restored landing times

Measured after the report gained `--previous` and began to read restored landing times, with the same fixture, whose database is now 1,830,912 bytes, and machine:

| Command | Five runs | Median |
|---|---|---|
| `report --days 30 --json` | 395, 397, 372, 376, 369 ms | 376 ms |
| `report --days 30 --json --previous` | 373, 430, 364, 359, 353 ms | 364 ms |

The profiled run without `--previous` had 364 ms sampled: startup and configuration 220 ms, Git 53 ms, SQLite 45 ms, grouping 36 ms, the rest of `reportOf` 6 ms and pricing 3 ms.

| This project | Time |
|---|---|
| Baseline | pending |
| After, `--days 30 --json` | pending |
| After, `--days 30 --json --previous` | pending |

## With stored metrics

The report now reads each landing's changed lines and first pass from the database and starts no `git` process to count them ([ADR 0112](adr/0112-record-and-restore-landing-metrics.md), proposed). Git counting now happens only in `churn restore-landings`, so what is said above of `git diff` and `git diff-tree` is about that command. The sections above are historical baselines. The profile no longer has a Git phase.

| Command | Five runs | Median |
|---|---|---|
| `report --days 30 --json` | 952, 678, 529, 451, 455 ms | 529 ms |
| `report --days 30 --json --previous` | 494, 494, 452, 603, 956 ms | 494 ms |

The profiled run without `--previous` had 720 ms sampled: startup and configuration 508 ms, grouping 131 ms (`lifetimeRuns` 78 ms), SQLite 55 ms, the rest of `reportOf` 25 ms and pricing 2 ms. The fixture's database is now 1,839,104 bytes.

The machine is the same but was busy: its load average was 40 to 54 on 12 CPUs shortly after the run. Startup, which this change does not touch, took more than twice as long as before. So these times cannot be compared with those above, and do not show whether the report became faster; a run on an idle machine is pending.

## This project's records

These commands only read the project's records. They work on a copy of the database: with the real state directory, `churn`'s dispatch runs the selected release and not the code of the checkout that was called. Run the baseline first, because restoring upgrades the copy to a schema that the baseline cannot read.

1. Make a checkout of the baseline, the commit that added this file, and run `npm ci` in it.
2. Copy the database into a new, empty directory `<copy>`:

   ```sh
   mkdir -p <copy>/projects/churn
   sqlite3 <db> "VACUUM INTO '<copy>/projects/churn/churn.sqlite'"
   ```

   `<db>` is `projects/churn/churn.sqlite` in the real state directory.
3. Run the report of the baseline checkout on the copy:

   ```sh
   CHURN_STATE_DIR=<copy> /usr/bin/time -p node <baseline>/packages/cli/src/main.ts report --repo <main checkout> --days 30 --json
   ```

4. Make a checkout of the code to measure, `<after>`, and run `npm ci` in it. From the main checkout, restore what the earlier landings did not record on the copy, which also upgrades it:

   ```sh
   cd <main checkout>
   CHURN_STATE_DIR=<copy> node <after>/packages/cli/src/main.ts restore-landings
   ```

5. Run both report forms on the copy:

   ```sh
   CHURN_STATE_DIR=<copy> /usr/bin/time -p node <after>/packages/cli/src/main.ts report --repo <main checkout> --days 30 --json
   CHURN_STATE_DIR=<copy> /usr/bin/time -p node <after>/packages/cli/src/main.ts report --repo <main checkout> --days 30 --json --previous
   ```
