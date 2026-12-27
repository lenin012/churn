# Package test cache: historical baseline (step 1)

## Status

The owner ran the replay on the factory's data on 2026-12-27 at 04:11 UTC, because the worker's rules deny reading the database. The worker has not read it.

**Result, 2026-12-26T00:00:00Z to 2026-12-27T04:00:00Z (28 hours):** of 72 recorded landings on `main`, a per-package cache would have hit `@sf/sf` on 15 (20.8%) and skipped 2798.003 of its 15372.049 recorded seconds (18.2%). Over all seven packages it would have skipped 395 of 504 package runs and 5522.844 of 18398.597 summed package seconds (30.0%). All 15 `sf` hits are landings where all seven packages hit; the other 57 landings miss `sf`. They count what a cache keyed on these inputs would have skipped against the immediately prior landing only. They are not shown to be safe savings.

```sh
node spikes/task-cache/replay.mjs ~/.local/state/software-factories --until 2026-12-27T04:00:00Z
```

The owner ran it from this worktree with Node 24.20.0: exit 0, empty stderr. The cutoff is fixed, so a rerun sees the same landing records. The window includes both ends. The script writes only to stdout and to a temporary directory that it removes. `--repo <dir>` replays another checkout.

## Owner's run (recorded input for this report)

This is the owner's summary of the script's stdout. The full stdout is not in the repository.

- Schema version 29, branch `main`. First landing `535ab61` at 2026-12-26T04:11:39.232Z (prior `39d4ea5`, before the window); last `77372fd5554cff6d23dce93d28ed76a3384807fe` at 2026-12-27T03:57:29.659Z.
- 85 merged records = 72 landings + 13 feature slices left out.
- 72 priors known, 0 unknown, 0 unmatched; 72 landings with a whole successful run. So the three samples (all recorded, evaluable, complete) are each these 72.

| measure (computed from recorded durations) | value |
|---|---|
| `@sf/sf` hits / landings, in each of the three samples | 15 / 72 |
| `@sf/sf` hits with seconds | 15 / 15 |
| `@sf/sf` seconds skipped / recorded | 2798.003 / 15372.049 |
| package slots | 504 = 395 hit + 109 miss + 0 equal but unproven + 0 unknown predecessor |
| summed package seconds skipped / recorded | 5522.844 / 18398.597 |
| modeled suite seconds (recorded minus skipped) | 12875.753 |
| hits with unknown seconds | 0 |

The 15 `sf` hits, with the landing's recorded suite seconds: `535ab61` 126.730, `0001d6b` 150.645, `6bc30bb` 143.057, `553d31b` 147.045, `9d2fe26` 140.407, `19130c6` 145.842, `f3765d9` 193.483, `f394da7` 294.988, `974acf5` 300.249, `fe8ea21` 295.880, `8b3a563` 273.647, `5c96a60` 337.276, `a16393a` 331.053, `b11f3a7` 273.979, `ac39f05` 253.553.

- `b68146f`: recorded suite 259.935, `sf` and modeled suite 218.299, skipped 41.636, `merge.log` interval 260.855.
- `46f366b` and `1403c01` have no merge test log but have complete evidence of the same commit from an attempt.
- 96 entries of discrepancies and other runs: merge logs of other commits and unused attempt logs; 21 landings timed by `orders.updated_at` for lack of an `order.merged` event; two disagreements between the event and `updated_at` (`07cba16`, `b90c619`); and commits between landings that no attempt made (direct, or rewritten, so not shown to be direct).
- Changes under `.factory/` at `535ab61`, `0001d6b`, `8846af2`, `023a211`, `46f366b`, `07cba16`, `3f69e86`, `18c1b5f`, `7f09347`, `6432197`, `5a98d8f`; under `skills/` at `1702837` and `77372fd`.

**Two of the 15 `sf` hits, `535ab61` and `0001d6b`, changed `.factory/`, which tests read (finding 4).** A cache keyed on these inputs would have skipped those tests after such a change.

## Cross-check of the owner's run without the database

The worker built a stand-in database from the `merged` lines of `orders/*/merge.log` and ran the unchanged `replay.mjs` on it, with a symlink to the real order logs and Git history. It gave the owner's figures exactly: 85 = 72 + 13, 15 of 72 `sf` hits (the same commits), 2798.003 / 15372.049, 395 + 109 = 504, 5522.844 / 18398.597, 72 whole runs, last commit `77372fd5…`. Two runs under Node 26.14.0 and one under Node 24.20.0 gave identical output (`cmp`).

This is not independent of the owner's run everywhere. The stand-in took these choices:

- The 13 slices are chosen by hand: the three of "Shorten the @sf/sf suite at landing", the five of "Admit Claude workers according to subscription allowance" and the five of "Let the owner hold, release, cancel, and retire work", as their attempt briefs name them. The `land-*` orders are the feature landing orders.
- Where a landing has no merge log, an attempt log in `checks/<prefix of the landed tree>/test.log` stands for its proof. For example `46f366b` has tree `bdcd105…` and `1403c01` has tree `2e6d014…` (`git log --no-walk --format='%h %T' 46f366b 1403c01`).
- The baseline `39d4ea5` uses the older path `attempts/implementer-2/checks/test.log`. Without it the replay gave 14 hits and 388 package hits: one seven-package hit less, `535ab61`.

The stand-in has no attempt records and no outbox events, so its discrepancy list is not the owner's. Its build script was a temporary file and is not in the repository, because this step may change only two files.

## Landings

**Reconstructed** by the cross-check above, not the owner's stdout. All times are 2026, UTC. "Miss" lists the packages that miss; the others of the seven (`agents contracts definition hc journal sf wt`) hit, and `-` means all hit. Seconds are sums of package durations. Skipped and modeled values are computed; the modeled suite is suite minus skipped. "merge.log s" is recorded as the time between two log lines; `?` means the log has no such pair. Evidence `M` is `orders/<order>/merge/<commit>/test.log`; `A` is an attempt's test log. Per-package seconds are the `ℹ duration_ms` lines of that file. Order names are directory names under `projects/sf/orders/`.

| landed | commit | order | prior | packages or root changed | outside inputs | miss | s skipped | suite s | merge.log s | evidence |
|---|---|---|---|---|---|---|---|---|---|---|
| 12-26T04:11:39 | 535ab61 | have-this-factory-s-workers-run-checks-o | 39d4ea5 | none | .factory/ | - | 126.730 | 126.730 | ? | A |
| 12-26T04:18:26 | 5cca6b3 | show-on-the-roster-how-long-an-auto-merg | 535ab61 | sf | - | sf | 36.322 | 145.149 | ? | A |
| 12-26T05:30:09 | 0001d6b | declare-an-install-check-that-runs-befor | 5cca6b3 | none | .factory/ | - | 150.645 | 150.645 | ? | A |
| 12-26T06:36:09 | 6bc30bb | write-adr-0035-one-long-lived-driver-per | 0001d6b | none | - | - | 143.057 | 143.057 | ? | A |
| 12-26T06:42:02 | 553d31b | show-a-running-curator-request-in-the-ro | 6bc30bb | none | - | - | 147.045 | 147.045 | 147.965 | M |
| 12-26T06:52:27 | 9d2fe26 | show-merge-timers-and-the-running-curato | 553d31b | none | - | - | 140.407 | 140.407 | ? | A |
| 12-26T07:32:03 | 8846af2 | run-a-spike-as-a-work-order-with-a-spike | 9d2fe26 | definition, sf | .factory/ | agents definition sf | 34.916 | 143.532 | ? | A |
| 12-26T09:28:05 | 19130c6 | record-the-decision-that-a-lead-orders-t | 8846af2 | none | - | - | 145.842 | 145.842 | ? | A |
| 12-26T09:32:29 | 9a61bf5 | load-a-lead-role-that-runs-on-pi-and-is | 19130c6 | contracts, definition, sf | - | agents contracts definition hc journal sf wt | 0.000 | 145.489 | ? | A |
| 12-26T09:45:30 | 9b161c7 | store-waits-with-a-reason-and-show-it-in | 9a61bf5 | sf | - | sf | 39.175 | 146.806 | ? | A |
| 12-26T09:50:45 | f3765d9 | show-the-lead-s-reason-in-the-roster-mod | 9b161c7 | none | - | - | 193.483 | 193.483 | ? | A |
| 12-26T10:07:49 | a14e162 | run-the-lead-once-on-a-digest-with-the-s | f3765d9 | sf, package.json | - | agents contracts definition hc journal sf wt | 0.000 | 144.689 | ? | A |
| 12-26T10:27:50 | 55cc895 | ask-the-lead-before-handed-in-orders-sta | a14e162 | sf | - | sf | 37.140 | 148.133 | ? | A |
| 12-26T10:36:44 | cbf987b | add-sf-release-to-start-an-order-that-th | 55cc895 | sf | - | sf | 39.569 | 170.063 | ? | A |
| 12-26T10:43:49 | d549b8f | ask-the-lead-again-when-an-order-merges | cbf987b | sf | - | sf | 37.910 | 155.574 | 156.501 | M |
| 12-26T10:48:46 | 023a211 | declare-this-repository-s-lead | d549b8f | definition | .factory/ | agents definition sf | 34.381 | 152.992 | ? | A |
| 12-26T11:00:01 | 5d541fa | tell-every-worker-that-ending-its-turn-e | 023a211 | journal | - | journal sf | 71.617 | 347.627 | 348.673 | M |
| 12-26T11:07:07 | c62af69 | stop-three-sf-sf-test-files-from-failing | 5d541fa | sf | - | sf | 47.881 | 377.278 | 378.353 | M |
| 12-26T11:13:15 | deaeb00 | a-wrapper-finishes-its-work-when-signall | c62af69 | sf, wt | - | sf wt | 9.189 | 361.620 | 362.744 | M |
| 12-26T11:19:06 | 92df62c | background-wakes-run-as-sf-wake-run | deaeb00 | sf | - | sf | 128.019 | 345.296 | 346.880 | M |
| 12-26T11:26:09 | 6541309 | add-an-outbox-of-outward-events-and-sf-o | 92df62c | sf | - | sf | 47.582 | 274.581 | ? | A |
| 12-26T11:36:57 | c5e9bd6 | nine-sf-tests-name-the-project-s-state-d | 6541309 | sf | - | sf | 58.604 | 264.348 | 265.426 | M |
| 12-26T12:02:09 | 0ac2870 | prove-an-unchecked-order-with-all-declar | c5e9bd6 | sf | - | sf | 39.414 | 314.015 | ? | A |
| 12-26T12:25:09 | 947a5d2 | a-repeated-command-with-the-same-key-doe | 0ac2870 | sf | - | sf | 48.915 | 228.820 | 229.800 | M |
| 12-26T12:28:18 | 2cab3a5 | sf-wake-starts-a-background-wake-and-re | 947a5d2 | sf | - | sf | 35.856 | 184.262 | 185.059 | M |
| 12-26T12:31:21 | 5956ea8 | the-curate-and-lead-tests-name-the-proje | 2cab3a5 | sf | - | sf | 37.179 | 178.309 | 179.196 | M |
| 12-26T12:37:12 | 8c8c892 | let-a-worker-with-write-access-delete-a | 5956ea8 | agents, sf | - | agents sf | 41.766 | 308.680 | ? | A |
| 12-26T12:43:08 | e2acd00 | reconcile-wakes-lost-attempts-and-orders | 8c8c892 | sf | - | sf | 43.594 | 319.447 | 320.562 | M |
| 12-26T12:51:10 | 959f822 | the-state-paths-know-a-project-s-directo | e2acd00 | agents, journal | - | agents journal sf | 34.651 | 178.529 | 179.444 | M |
| 12-26T12:54:19 | c944c9e | record-the-owner-s-merge-and-refuse-a-se | 959f822 | sf | - | sf | 35.806 | 184.852 | 185.768 | M |
| 12-26T13:03:03 | 47bb466 | sf-roster-json-says-when-an-order-s-fore | c944c9e | sf | - | sf | 41.494 | 338.721 | ? | A |
| 12-26T13:13:15 | 5a6b2a0 | the-roster-mods-read-merge-state-from-sf | 47bb466 | sf | - | sf | 38.891 | 246.869 | ? | A |
| 12-26T13:22:01 | 9285db8 | start-a-merge-again-when-its-process-die | 5a6b2a0 | sf | - | sf | 35.697 | 202.319 | ? | A |
| 12-26T13:36:54 | 8b603de | show-a-failed-merge-on-the-roster-and-dr | 9285db8 | sf | - | sf | 36.675 | 207.879 | ? | A |
| 12-26T13:44:39 | f394da7 | the-mods-show-the-foreman-only-while-it | 8b603de | none | - | - | 294.988 | 294.988 | ? | A |
| 12-26T13:49:09 | dffdeb0 | sf-warns-of-a-running-merge-and-reports | f394da7 | sf | - | sf | 37.502 | 236.179 | 237.149 | M |
| 12-26T13:56:05 | 974acf5 | both-rosters-show-that-a-merged-order-ha | dffdeb0 | none | - | - | 300.249 | 300.249 | ? | A |
| 12-26T14:03:29 | fe8ea21 | both-reply-forms-show-that-a-merge-is-ru | 974acf5 | none | - | - | 295.880 | 295.880 | ? | A |
| 12-26T14:12:27 | 2b5a93b | sf-runs-a-work-order-kept-in-a-project-d | fe8ea21 | sf | - | sf | 37.681 | 233.158 | 234.050 | M |
| 12-26T14:24:44 | 6550334 | the-roster-and-curator-see-every-state-d | 2b5a93b | sf | - | sf | 37.230 | 232.557 | ? | A |
| 12-26T14:53:13 | 682eca2 | a-repository-without-shared-records-star | 6550334 | sf | - | sf | 37.917 | 245.296 | 246.281 | M |
| 12-26T15:34:53 | eb80096 | sf-move-state-moves-one-repository-s-rec | 682eca2 | sf | - | sf | 36.979 | 234.740 | ? | A |
| 12-26T15:54:54 | 46f366b | move-the-reworked-test-waits-to-not-veri | eb80096 | definition | .factory/ | agents definition sf | 41.450 | 346.687 | ? | A |
| 12-26T16:04:30 | b68146f | make-sf-help-and-sf-h-print-usage-succes | 46f366b | sf | - | sf | 41.636 | 259.935 | 260.855 | M |
| 12-26T16:18:20 | 1403c01 | read-project-outboxes-without-changing-t | b68146f | sf | - | sf | 43.655 | 335.500 | ? | A |
| 12-26T16:23:23 | 8b3a563 | record-the-driver-boundary-and-external | 1403c01 | none | - | - | 273.647 | 273.647 | 274.646 | M |
| 12-26T16:49:59 | 9d5a96a | validate-the-optional-project-driver-rol | 8b3a563 | contracts, definition, sf | - | agents contracts definition hc journal sf wt | 0.000 | 469.014 | 470.112 | M |
| 12-26T17:31:58 | 07cba16 | build-and-test-the-private-osc-7577-prot | 9d5a96a | sf | .factory/ | sf | 59.991 | 269.230 | 270.801 | M |
| 12-26T17:41:18 | b90c619 | support-kept-hc-terminals-without-changi | 07cba16 | contracts, hc | - | agents contracts definition hc journal sf wt | 0.000 | 248.694 | 249.696 | M |
| 12-26T18:03:30 | d931eaf | record-worker-proofs-for-explicitly-name | b90c619 | contracts, definition, sf | - | agents contracts definition hc journal sf wt | 0.000 | 244.613 | ? | A |
| 12-26T18:32:30 | 3f69e86 | gate-landing-on-the-full-suite-and-enabl | d931eaf | agents, sf | .factory/ | agents sf | 35.088 | 270.553 | 271.453 | M |
| 12-26T19:28:15 | 18c1b5f | require-a-read-only-review-before-an-ord | 3f69e86 | journal, sf | .factory/ | journal sf | 38.661 | 303.468 | 304.461 | M |
| 12-26T20:03:54 | ebd8984 | serialize-each-project-s-final-merges-on | 18c1b5f | sf | - | sf | 36.994 | 290.921 | 291.855 | M |
| 12-26T21:10:11 | 7f09347 | take-tests-off-the-implementer-station | ebd8984 | agents, sf | .factory/ | agents sf | 36.968 | 304.432 | 305.402 | M |
| 12-26T21:33:26 | a2c9c5e | keep-review-approvals-through-context-on | 7f09347 | sf | - | sf | 39.434 | 312.143 | 313.154 | M |
| 12-26T21:47:20 | 5c96a60 | compare-the-runtime-and-factory-with-the | a2c9c5e | none | - | - | 337.276 | 337.276 | 338.214 | M |
| 12-26T21:53:54 | 6432197 | land-reviewed-slices-on-their-feature-br | 5c96a60 | sf | .factory/ | sf | 42.211 | 366.080 | 367.100 | M |
| 12-26T22:31:06 | a16393a | profile-sf-sf-tests-and-rank-fixes-by-me | 6432197 | none | - | - | 331.053 | 331.053 | 332.127 | M |
| 12-26T22:51:38 | 5a98d8f | finish-features-with-a-tester-fixer-and | a16393a | agents, sf | .factory/ | agents sf | 38.338 | 354.078 | 355.166 | M |
| 12-26T22:58:50 | 368077c | show-early-check-failures-in-fix-briefs | 5a98d8f | sf | - | sf | 37.866 | 325.570 | 326.469 | M |
| 12-26T23:17:57 | 633b42d | show-feature-progress-and-record-the-new | 368077c | sf | - | sf | 40.557 | 362.330 | 363.277 | M |
| 12-26T23:31:14 | 3e137e1 | land-shorten-the-sf-sf-suite-at-landing (feature) | 633b42d | agents, sf | - | agents sf | 37.019 | 283.977 | 284.874 | M |
| 12-26T23:35:42 | fbddb1a | split-feature-landing-tests-into-three-f | 3e137e1 | sf | - | sf | 38.079 | 262.766 | 263.723 | M |
| 12-26T23:48:20 | f3cfb98 | make-owner-only-merge-blocks-actionable | fbddb1a | sf | - | sf | 37.544 | 261.315 | 262.233 | M |
| 12-26T23:59:17 | b11f3a7 | put-merge-before-reply-in-the-desk-and-r | f3cfb98 | none | - | - | 273.979 | 273.979 | 274.971 | M |
| 12-27T00:03:48 | 7c719af | give-the-remaining-order-blocks-a-concre | b11f3a7 | sf | - | sf | 38.916 | 265.095 | 266.060 | M |
| 12-27T00:13:58 | ac39f05 | measure-claude-and-codex-subscription-al | 7c719af | none | - | - | 253.553 | 253.553 | 254.358 | M |
| 12-27T00:31:00 | cf7832a | do-not-spend-an-attempt-when-the-worker | ac39f05 | sf | - | sf | 35.991 | 268.186 | 269.096 | M |
| 12-27T02:08:05 | 8363613 | land-let-the-owner-hold-release-cancel-a (feature) | cf7832a | sf | - | sf | 37.743 | 291.384 | 292.337 | M |
| 12-27T02:37:33 | 1702837 | teach-claude-code-sessions-to-drive-a-fa | 8363613 | sf | skills/ | sf | 39.179 | 294.983 | 295.902 | M |
| 12-27T03:33:26 | 212ec89 | land-admit-claude-workers-according-to-s (feature) | 1702837 | agents, contracts, definition, sf | - | agents contracts definition hc journal sf wt | 0.000 | 299.423 | 300.777 | M |
| 12-27T03:57:29 | 77372fd | make-external-requests-wait-for-the-owne | 212ec89 | sf | skills/ | sf | 38.138 | 302.580 | 303.489 | M |

`merge.log` has an interval for 43 of the 72 landings, 12166.459 s in all. It runs from the last `running test on <commit>` line to `merged <commit>`: the test check, the fast-forward and the record of the merge. It is not the whole merge.

The 13 feature slices left out:

| merged | commit | order |
|---|---|---|
| 12-26T23:14:35 | 66da7f6 | split-the-merge-tests-into-three-balance |
| 12-26T23:19:56 | 7dc5da5 | use-release-signals-and-shorten-hung-sig |
| 12-26T23:23:17 | 9cf37f1 | shorten-the-stopped-grace-in-four-tests |
| 12-27T00:44:47 | f6f74d1 | record-owner-stopped-attempts-without-sp |
| 12-27T01:06:20 | 8b05f0f | hold-and-release-orders-from-the-command |
| 12-27T01:19:49 | 78b2043 | cancel-a-standalone-order-without-strand |
| 12-27T01:29:32 | beb26b7 | show-owner-holds-on-the-roster |
| 12-27T01:40:21 | bfbab36 | let-the-owner-retire-a-superseded-failed |
| 12-27T02:17:54 | db3afbf | declare-the-claude-allowance-policy-in-u |
| 12-27T02:27:23 | d91ba64 | read-and-evaluate-claude-allowance-witho |
| 12-27T02:56:16 | 920a15c | use-one-claude-allowance-policy-on-all-w |
| 12-27T03:13:05 | a6e2d39 | record-confirmed-claude-rejections-witho |
| 12-27T03:20:52 | 7a31a71 | show-why-and-until-when-claude-workers-w |

## What the replay does

- Copies `projects/sf/sf.sqlite` and its `-wal` as plain files, retries if either changes during the copy, and runs `quick_check` on the copy. SQLite never opens the source. It refuses a schema that lacks a column it reads.
- Takes merged orders of this repository, with the time of their `order.merged` outbox event, or `orders.updated_at` where there is none (marked `*`). Feature slices are left out, and feature landing orders stay.
- Orders landings by first-parent history of `main`. The baseline of a landing is the landing just before it, also from before the window. The baseline is unknown, and not bridged, if a record without a placed commit lies between, if times contradict history, or if two orders share a commit.
- Compares modes and blobs of each package and of the packages it declares or may import (the `AGENTS.md` table and `contracts`, at both commits), plus root `package.json`, `package-lock.json`, `tsconfig*.json` and `.nvmrc`.
- Calls a package a `hit` only if those inputs are equal and it passed in the prior landing's run. `equal, unproven` means equal inputs without that evidence.
- Counts as evidence the landed commit's `merge/<commit>/test.log`, or else the log of a passing `test` proof of an attempt, labelled `attempt proof`. A log with a proof must match its hash. `.files.` logs never count.
- Takes skipped seconds only from the current landing's own package duration. A hit without one still counts as a hit, and its seconds stay `unknown`.
- Lists commits that no attempt made (matched by author date and subject), missing events, time differences over 5 s, retries, and unused logs.

Recorded values: times, commits, package durations, their sum, and the `merge.log` interval. Computed values: changed inputs, classes, skipped seconds and modeled suite seconds.

## Findings from Git and the order logs

These were made before the owner's run. The `b68146f` figures agree with it.

**1. The planner's example parses as expected.** The `ℹ duration_ms` lines of `orders/make-sf-help-and-sf-h-print-usage-succes/merge/b68146f/test.log`, read with `awk`, all with `fail 0` and `cancelled 0`:

```
agents 1.381, contracts 0.064, definition 1.258, hc 6.168, journal 0.072, sf 218.299, wt 32.694
sum 259.935
```

**2. One miss and one hit by `git diff`.**

```
$ git diff --name-status 46f366b b68146f
M	packages/sf/src/main.ts
M	packages/sf/test/sf.test.ts
$ git diff --name-status b68146f 1403c01
M	docs/plan/BACKLOG.md
M	docs/roadmap/roadmap.json
M	packages/sf/src/db.ts
M	packages/sf/src/main.ts
M	packages/sf/test/outbox.test.ts
```

`sf` misses on both. `contracts` has equal inputs on both, and on the second pair its prior (`b68146f`) has a passing log, so it is a hit there.

**3. Some landings have no merge test run.** `46f366b` and `1403c01` have no `merge/<commit>/test.log`, and the merge of `1403c01` took one second:

```
2026-12-26T16:18:19.067Z merge sf/read-project-outboxes-without-changing-t after waiting 0 s, asked by the foreman
2026-12-26T16:18:20.109Z merged 1403c0154856c3a00b2a71281bcbf17fea4acc45
```

For such a landing the seconds of a hit are unknown unless an attempt proof has a log, and the next landing's hits may be unproven. A rate over all landings and one over complete samples can therefore differ; the replay prints both.

**4. The compared inputs are not all that the tests read.** `rg 'new URL\("\.\./\.\./\.\.' packages/*/test` shows reads from the repository root:

- `packages/agents/test/claude-code.test.ts:35` and `packages/definition/test/load.test.ts` (and `packages/sf/test/review.test.ts:456`) load this repository's `.factory/`.
- `packages/sf/test/driver-skill.test.ts:33` reads `skills/sf-driver`.

A cache keyed on the inputs above could skip a test after a change that breaks it. The replay keeps the brief's input set and reports changes to `.factory/` and `skills/` in their own column. The search covers only that one pattern, so there may be other outside reads.

## Test of the script

On a synthetic repository and a state directory built with `openDb` from `packages/sf/src/db.ts`, with its rows only in the WAL, under Node 24.20.0:

| Case | Result |
|---|---|
| Change to `wt` only | `sf` and `wt` miss (`sf` imports `wt`), the others hit, 3.000 s skipped |
| Change to docs only, evidence only from an attempt proof | all hit |
| Change to `definition`, `sf` summary missing from the log | `definition` and `sf` miss; suite seconds unknown |
| Next landing after that | `sf` is `equal, unproven` |
| Off-branch record, and the landing after it | prior unknown for both |
| Feature slice | left out |
| Direct commit before an attempt's range | listed; the attempt's own commit is not |

```
exit 0 identical true
leftover temp dirs: 0
package slots: 20 = 11 hit + 4 miss + 1 equal but unproven + 4 unknown predecessor
```

Two runs gave identical output, and the source directory kept the same database files. The fixture script is not in the repository, because this step may change only two files.

`sf check` (spiker attempt 2): `typecheck passed`, `test passed: no files to run`. The typecheck does not cover `spikes/`.

## Not verified

- The per-landing rows against the owner's stdout. Only the figures listed under the owner's run were compared.
- The owner's discrepancy list, beyond its summary.
- Repeatability on the factory's database: the owner ran the replay once.
- The retry when the database changes during the copy, and the refusals for a bad schema or a failed `quick_check`.
- Soundness. Equal inputs and an earlier pass are necessary for a safe skip, not sufficient: see finding 4, and the machine, environment, installed tools, check command and flaky tests are not compared.
- Savings in end-to-end time. The seconds are sums of package durations, over one 28-hour window. They are not a daily rate.
- Any cache tool, and any split of the `sf` package. That all 15 `sf` hits are whole-suite hits supports looking at a split; no split was measured.

## Known gap in the script

The "other runs" entries look only for `attempts/<attempt>/checks/<hash>/test.log`, so they never list an older `attempts/<attempt>/checks/test.log`. The window's orders have 7 such files in 4 orders; some may be the evidence that was used. So the count of unused attempt logs can be up to 7 short. Hits and seconds are not affected. The script is left as the owner ran it.

No API credit was spent, and no cache tool was installed.
