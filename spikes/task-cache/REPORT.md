# Recommendation: none

**Do not build a package test cache now, with Turborepo, Nx or a hash inside `sf merge`.** This is the one recommendation of the spike. Step 3's preference for a hash in `sf merge` says only which mechanism to use if the owner decides to build one anyway.

| Weighed | |
|---|---|
| Rerun trigger | Met. `@sf/sf` would still run on 57 of 72 landings (baseline) or 62 of 72 (inventory). |
| Modeled saving, inventory keys | 4811.115 of 18398.597 summed package seconds (26.1%), about 4100 to 4900 s a day at this window's rate. `@sf/sf`: 2150.115 of 15372.049 (14.0%). |
| Test tasks inside `@sf/sf`, on top | Estimated 1050 to 1248 elapsed s over the window with a task per file, about 900 to 1260 s a day. |
| Proof requirement | A new ADR that lets a merge reuse a result it did not execute, new records and logs per execution, and a hand-kept inventory of outside inputs ([step 3](#step-3-the-proof-change-and-the-tools-on-paper)). |
| Safety of the saving | Not shown. Tool versions, `hc`, `wt` and `pi` state and the environment are in no file key, and no skip was checked against a test result. |

The saving is not small, but it is test seconds, not landing time, from one 28-hour window, and it would be bought by weakening what a merge proof says. That is a judgment, and the owner's to make.

This changes nothing by itself: the merge gate is as it was, and the request stays a draft until the owner hands it in (ADR 0046).

Worth a new look if the tests that read the live repository are moved out of what is cached (step 2, safeguard 1; not measured) and a rate has been measured with slices on feature branches.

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

The "other runs" entries look only for `attempts/<attempt>/checks/<hash>/test.log`, so they never list an older `attempts/<attempt>/checks/test.log`. The window's orders have 7 such files in 4 orders; some may be the evidence that was used. So the count of unused attempt logs can be up to 7 short. Hits and seconds are not affected. Step 2 added options to the script and did not change this.

# Step 2: test inputs and inventory sensitivity

## Result

Adding the tracked files that tests read from outside their package to the cache keys lowers `@sf/sf` hits from **15 to 10 of 72** landings, the `sf` seconds skipped from 2798.003 to 2150.115, package hits from 395 to 345 of 504, and all seconds skipped from 5522.844 to 4811.115. This is a sensitivity analysis on stand-in records, not proof that the 10 hits are safe.

```sh
node spikes/task-cache/replay.mjs ~/.local/state/software-factories --until 2026-12-27T04:00:00Z --stand-in spikes/task-cache/REPORT.md --inventory
```

Run with Node 24.20.0. `--stand-in` reads the "Landings" and slice tables of this report, so do not reformat them. It reads order logs and Git, not the database.

`--inventory` appends one section to stdout after the baseline output: the two totals side by side, each removed hit with its changed paths, the landings that changed each entry, and what is unresolved. Without it, nothing is added.

| Check | Result |
|---|---|
| Step 1's script and the new one without options, on the same throwaway database made from the stand-in records | `cmp` equal, 207 non-empty lines, SHA-256 `38a8439d…` |
| Miss set, seconds skipped and suite seconds of each stand-in row against the "Landings" table | 72 rows compared, 0 differ |
| `--inventory` output up to the baseline's length against the baseline | equal |
| Two `--inventory` runs | equal |

The throwaway database and the two comparison helpers were temporary files and are not in the repository. Neither the new script nor `--inventory` has run on the owner's database.

## Inputs outside the package and its allowed imports

Line numbers are at this commit. "Key" says what a sound key would have to do.

| Read | Test, path and line | How it is reached | Key | Class |
|---|---|---|---|---|
| `.factory/**` | `agents` `claude-code.test.ts:35-36`, `definition` `load.test.ts:43,63,75`, `sf` `review.test.ts:456-458` | `loadDefinition` lists and reads it (`definition/src/load.ts:24-28`, `sources.ts:43-58`); roles, stage prompts, skills, the runner and the hooks folder come from it | whole tree, additions and removals | tracked |
| `AGENTS.md`, `docs/adr/README.md` | same three | guidance named in `.factory/factory.yaml:24` and `workers/curator/worker.md:10`, read by `guidance.ts:11-27` | content and presence | tracked |
| `CLAUDE.md`, `.config/wt.toml` (both absent) | same three | `guidance.ts:40-47` looks for both. Adding one adds a warning at most, which fails `load.test.ts`, as it asserts no problems; `CLAUDE.md` counts only while no role lists it, `wt.toml` only with a `pre-merge` hook | presence | tracked, relevant absence |
| `packages/journal/` `package.json`, `tsconfig.json`, `src/**`, `test/brief.test.ts`, `test/state.ts` | `agents` `claude-code.test.ts:41-46,48,116-119` | runs the live factory's test command, in `sh`, on `contracts` and `journal` test files with the repository as cwd. `journal` is not an allowed import of `agents` | those files | tracked |
| `skills/sf-driver/**` | `sf` `driver-skill.test.ts:33-48` | reads `SKILL.md`, copies the folder and runs `wait.mjs` | whole tree | tracked |
| Git and `wt` state of this repository | `claude-code.test.ts:14-16,36`, `load.test.ts:43,63,75` | `directorySource` runs `wt -C <dir> config state default-branch get` (`sources.ts:21-28`), also for the example fixture. A default branch other than `main` is a load error (`load.ts:57-62`). `review.test.ts:458` turns this off | cannot be a file key | ambient |
| root `node_modules` | `claude-code.test.ts:124`, and every import of a dependency | symlinked into a temporary tree; resolution also probes `packages/node_modules` | installed state, not only the lockfile | ambient |

The example factory under `packages/definition/test/fixtures/` is read by `agents` too (`claude-code.test.ts:14-16`), but `definition` is its allowed import, so the package key already has it. The `for package in packages/*` loop of the live test command also lists `packages/`; a package with no named file is skipped.

## Other inputs

| Input | Where | Class |
|---|---|---|
| Temporary repositories, factories, user config, fake models, stand-ins for `claude`, `pi`, `sf`, `ai-memory`, `gpg`; fixed clocks in `driver-skill.test.ts:68` and `allowance.test.ts:11` | throughout | controlled |
| `HC_`, `SF_`, `XDG_` variables | cleared by `sf/test/env.ts:19` only. Not cleared in `agents`, `definition`, `hc`, `wt`, or in the `sf` tests `allowance`, `curator`, `draft`, `feature-sections`, `lead-run`, `memory-page`, `osc7577`, `start`, `tools` | ambient |
| Other variables (`PATH`, `GIT_*`, `WORKTRUNK_*`, `ANTHROPIC_*`, `CLAUDE*`, `NODE_OPTIONS`, `TMPDIR`, `LANG`, `SHELL`) | `env.ts:20-26` replaces `HOME`, `HC_SESSION`, the two state dirs and prefixes `PATH`; the rest is inherited. `stub.test.ts:21` and `claude-code.test.ts:43` pass on the whole environment. `launch.test.ts:35` and `claude-usage.test.ts` build theirs | ambient |
| The `hc` server: session, config, shell | `hc.test.ts` and `starter.ts` set no `HC_SESSION` and keep the caller's `HOME`; `lead-run.test.ts:20` uses the fixed name `sf-test-lead` | ambient |
| Git config and signing | `makeRepo` in `env.ts` sets `gpgsign=false` in the repository; `wt.test.ts:13-17` redirects global config and GnuPG, not system config; `curator.test.ts` runs `git init` and `add` with the caller's `HOME`, so a global excludes file applies; `sources.test.ts:24` isolates only its commit | ambient |
| Programs: `git`, `wt`, `hc`, `pi`, `sh`, `ps`, `/bin/ps`, `pgrep`, `lsof`, `sleep`, `awk`, `grep`, `echo` | `env.ts`, `merge-env.ts`, `wt.test.ts`, `hc.test.ts`, `db.ts:2046` | ambient |
| `pi` present or not | `fake.ts:9` sets `withoutPi`, which skips tests. A run without `pi` passes with fewer tests, so a key and the cached proof must record it | ambient |
| Node version and path | `env.ts:25`, `spawnPi` in `pi.ts`, the live test command's `$HOME/.nvm/versions/node/v24.20.0`. `.nvmrc` says 24.20.0; the attempt's default `node -v` was v26.14.0 | ambient; `.nvmrc` is keyed |
| Platform and architecture | `unsupported.ts:5,54-56` compares a runner with `process.arch`, and `.factory/runners/mac.yaml` says `aarch64`, so the live loads fail elsewhere. `lsof`, `/bin/ps` and `/tmp` (`env.ts:17`) assume this kind of system | ambient |
| Home, temporary and checkout paths | `user-config.test.ts:67` uses `homedir()`; `claude-usage.test.ts:32` uses `process.cwd()`; `env.ts:17` uses `/tmp`, others `tmpdir()` | ambient |
| Load and timing | waits and timeouts, e.g. `env.ts` `until`, `claude-code.test.ts:45` 60 s, process searches by command line | ambient |

`.ai-memory.toml` is looked for only in the order's repository (`memory.ts:31`), which in tests is temporary.

## Coverage

87 files under `packages/*/test`. Each is in one group below. The groups come from a text classification of every file (imports, child processes, temporary directories), not from reading every line.

**reads tracked repository files outside the package** (4 files)

- `agents`: claude-code.test.ts
- `definition`: load.test.ts
- `sf`: driver-skill.test.ts, review.test.ts

**data or program fixture inside the package** (16 files)

- `agents`: claude-code.test.ts.snapshot, direction.test.ts.snapshot, fixtures/launch.ts, fixtures/session.jsonl
- `definition`: fixtures/example/**

**throwaway root from env.ts; real git, and hc/wt/pi through sf** (40 files)

- `sf`: allowance-admission.test.ts, allowance-rejection-reconcile.test.ts, allowance-rejection-wrapper.test.ts, allowance-rejection.test.ts, canary.test.ts, cancel.test.ts, check.test.ts, conflict.test.ts, curate.test.ts, env.ts, fake.ts, feature-branch.test.ts, feature-landing-2.test.ts, feature-landing-3.test.ts, feature-landing-env.ts, feature-landing.test.ts, foreman-factory.ts, hold-roster.test.ts, lead-hand-in.test.ts, lead-rerun.test.ts, lead-store.test.ts, memory.test.ts, merge-2.test.ts, merge-3.test.ts, merge-env.ts, merge.test.ts, move.test.ts, outbox.test.ts, owner-action.test.ts, owner-stop.test.ts, proofs.test.ts, queue.test.ts, release.test.ts, retire-task.test.ts, sf.test.ts, signals.test.ts, state.test.ts, test-line.test.ts, waits.test.ts, wake.test.ts

**starts programs, with its own setup (not env.ts)** (12 files)

- `agents`: launch.test.ts, stub.test.ts
- `definition`: sources.test.ts
- `hc`: fake-hc.mjs, fake.test.ts, hc.test.ts, starter.ts
- `sf`: allowance.test.ts, curator.test.ts, lead-run.test.ts, tools.test.ts
- `wt`: wt.test.ts

**temporary files or package fixtures only** (11 files)

- `agents`: claude-usage.test.ts, direction.test.ts, helpers.ts
- `definition`: diff.test.ts, helpers.ts, user-config.test.ts
- `journal`: brief.test.ts, files.test.ts, state.ts
- `sf`: draft.test.ts, memory-page.test.ts

**no file, process or environment use found** (4 files)

- `contracts`: unions.test.ts
- `sf`: feature-sections.test.ts, osc7577.test.ts, start.test.ts

Method:

```sh
rg -n "import\.meta|new URL\(|process\.cwd|process\.env|\.\./\.\./|homedir|tmpdir|['\"]/(usr|bin|opt|tmp|etc|dev|Users|private|var)\b" packages/*/test -g '!*.snapshot'
rg -on "(execFileSync|execFile|spawnSync|spawn|exec|execSync)\(\s*[^,)]+" packages/*/test
rg -n "skip:|platform|GIT_|gpg|pgrep|lsof|/bin/|node_modules|https?://" packages/*/test -g '*.ts' -g '*.mjs'
rg -n "from \"|import\(\"" packages/*/test
rg -n "loadDefinition|directorySource|commitSource|loadFactory" packages/*/test
rg -n "import\.meta|process\.env|homedir|readFile|readdir|existsSync|spawn|execFile" packages/*/src
```

The shared helpers were read in full, the outside-reading tests and the definition loader where they read, and other files where a search hit. Test package imports name only allowed packages; the one outside package is reached through the subprocess above.

### Runtime trace of two files

A preload recorded paths for `definition` `load.test.ts` (124 pass) and `agents` `claude-code.test.ts` (22 pass), with a stand-in `wt` that exits 1. It found the outside paths of the table above, plus `tsconfig.base.json` (already keyed) and resolution probes under `packages/node_modules`, and two `wt ... default-branch get` calls in each run, on this repository and on the example fixture. It sees JavaScript `fs` and `child_process` calls and imports, not what `git`, `wt` or Node itself reads natively (`package.json` did not show). `driver-skill.test.ts` and `review.test.ts` were not run.

Save as `trace.mjs` outside the repository, make `stub/wt` an executable `#!/bin/sh` with `exit 1`, and in the package's folder run:

```sh
PATH=<stub>:$PATH TRACE_ROOT=<repository>/ TRACE_OUT=<file> NODE_OPTIONS=--import=<trace.mjs> node --import tsx --test test/load.test.ts
```

```js
// Preload: records each path under $TRACE_ROOT that a test process opens, lists, stats, imports or passes to a program.
import cp from "node:child_process";
import fs from "node:fs";
import { registerHooks, syncBuiltinESMExports } from "node:module";
import { fileURLToPath } from "node:url";
const root = process.env.TRACE_ROOT;
const log = fs.appendFileSync;
const seen = new Set();
const record = (kind, value) => {
  const path = value instanceof URL || String(value).startsWith("file:") ? fileURLToPath(value) : String(value);
  const line = `${kind} ${path.startsWith(root) ? path.slice(root.length) || "." : path}`;
  if ((kind === "run" || path.startsWith(root)) && !seen.has(line)) seen.add(line), log(process.env.TRACE_OUT, line + "\n");
};
const wrap = (object, name, kind) => {
  const real = object[name];
  object[name] = function (path, ...rest) {
    if (kind === "run") record(kind, [path, ...(Array.isArray(rest[0]) ? rest[0] : [])].join(" "));
    else if (typeof path === "string" || path instanceof URL) record(kind, path);
    return real.call(this, path, ...rest);
  };
};
for (const n of ["readFileSync", "readdirSync", "statSync", "lstatSync", "existsSync", "openSync", "realpathSync", "cpSync", "symlinkSync"]) wrap(fs, n, "fs");
for (const n of ["readFile", "readdir", "stat", "lstat", "open", "cp"]) wrap(fs.promises, n, "fs");
for (const n of ["spawn", "spawnSync", "execFile", "execFileSync"]) wrap(cp, n, "run");
syncBuiltinESMExports();
registerHooks({ load: (url, context, next) => (url.startsWith("file:") && record("import", url), next(url, context)) });
```

## What the inventory removes

21 package entries over 11 distinct paths. Removed hits: 50 = 24 `definition` + 21 `agents` + 5 `sf`.

| `sf` commit | no longer skipped (s) | changed |
|---|---|---|
| `535ab61` | 91.046 | `.factory/workers/implementer/worker.md`, `AGENTS.md` |
| `0001d6b` | 111.363 | `.factory/factory.yaml` |
| `6bc30bb` | 106.246 | `docs/adr/README.md` |
| `19130c6` | 108.347 | `docs/adr/README.md` |
| `8b3a563` | 230.886 | `docs/adr/README.md` |

The seconds here come from each log's `sf` summary. 3 of the 5 `sf` removals, 15 of 24 `definition` and 14 of 21 `agents` come from `docs/adr/README.md` alone. `review.test.ts` asserts no warning, so for `sf` an edit to that file's text is unlikely to change a result; a rename or removal would. The inventory counts any change.

| Entry | Landings of 72 that changed it |
|---|---|
| `docs/adr/README.md` | 23 |
| `.factory/` | 11 |
| `AGENTS.md` | 5 |
| `packages/journal/src/` | 3 |
| `packages/journal/test/brief.test.ts` | 2 |
| `skills/sf-driver/` | 2 |
| `CLAUDE.md`, `.config/wt.toml`, and `journal`'s `package.json`, `tsconfig.json`, `test/state.ts` | 0 |

The script lists 16 "historically different" notes: at many replayed commits the reading test did not exist yet (`agents` 51 of 73, `review.test.ts` 52, `driver-skill.test.ts` 70). The entries still count there, which can only remove hits. The script does not work out what an older test read, beyond the two detectors below.

## Is a hand-kept inventory viable?

For the tracked files, it is small enough to keep: five shared paths, five `journal` paths and one skill folder. It is not safe on its own:

- A `.factory/` change can name a new guidance file. That landing misses, but later edits to the new file alone would hit until someone adds it. The script flags a one-line `guidance: [...]` name that no entry covers, and any other `guidance:` spelling as unread. It does not check hook paths; today's one is under `.factory/`.
- A new outside read in a test is invisible. The script flags only `new URL("../../../` in a test file that has no entry. `join(import.meta.dirname, "../..")`, a subprocess, or a read from `src/` passes unnoticed.
- Both detectors were tried: with the `docs/adr/README.md` and `skills/sf-driver/` entries removed from a copy of the script, it named the missing guidance and `driver-skill.test.ts`.

Safeguards, none built or measured:

1. Move the tests that read the live repository (the four files of the first coverage group, or only their live parts) into a check that is never cached. Then package keys need no outside entries. This is the one I would try first.
2. Otherwise, declare the inventory next to the tests and fail a run that opens an undeclared tracked path, with a preload like the one above. It would not see reads by `git`, `wt` or other programs.
3. In either case, record Node, `pi`, `hc`, `wt`, `git` and the architecture with a cached pass, and do not reuse a pass that had skips.

## Not verified in step 2

- Tool versions of `wt`, `hc`, `pi` and `gpg`, system and global Git settings, and installed `node_modules` against `package-lock.json`. A command that probed this machine for them was denied by the attempt's permission check, and they were not measured.
- What `git`, `wt`, `hc` and `pi` read by themselves.
- A runtime trace of the other test files, including `driver-skill.test.ts` and `review.test.ts`.
- Whether any test depends on the current date without an injected clock. The dates found by searching were not all traced into the code.
- Which changed paths would really have changed a test result. No historical commit's tests were run.
- What moving the live-repository tests out would save or cost.

`sf check` (spiker attempt 3): `typecheck passed`, `test passed: no files to run`. The typecheck does not cover `spikes/`, and the spike has no test files of its own.

No API credit was spent, and no cache tool was installed.

# Step 3: the proof change and the tools, on paper

No cache tool was installed or run, nothing was implemented, no ADR was drafted and the merge gate is unchanged. Code and ADRs were read at commit `a1ca787`. No API credit was spent.

## Result

- Reusing a package test result is a new kind of proof. It needs a new ADR that revises the merge rule of ADR 0048. A tool's cache hit alone is not that proof.
- If it is pursued (step 4 recommends that it is not, for now), the mechanism I would use is a small input hash in `sf merge`, for the `test` check only, with `install` and `typecheck` still executed. Turborepo and Nx both need the same proof records built around them, and add configuration that a candidate branch or a worker-writable cache could influence unless `sf` guards it.
- Whether it is worth it is open. With step 2's inventory the estimate is 10 of 72 `sf` hits, 2150 of 15372 recorded `sf` seconds (14.0%) and 4811 of 18399 seconds over all packages (26.1%), from stand-in records. None is shown to be safe.

## Statuses

`rg -n "^- Status" docs/adr/00{28,33,36,46,48,49,50,51,52,53}-*.md`: 0028, 0033, 0036, 0046, 0048 and 0051 are accepted. **0049, 0050, 0052 and 0053 are proposed.** The code already does what 0050 describes (`packages/sf/src/test-line.ts`, `merge.ts:219`), but only the owner accepts it.

## What happens today

From `packages/sf/src/merge.ts` (`prove`, lines 73-116; `land`, 132-193), `checks.ts` (`passOrRun`), `attempt.ts:260-311` and `db.ts:2322` (`hasPassingProof`):

- This factory has `workerDefault: false` and `runFiles`, so it has 0048's full gate. A merge of a new commit needs a merge-made proof of every declared check for that exact commit. A proof whose log is in an attempt's run directory does not count.
- **Same-commit exception.** A proof that an earlier merge of the order made for the same commit is kept, and that check is not run again. The lookup is by order, check name, commit and pass. It does not compare the command, the toolchain or the environment.
- A merge that lands nothing (`head === target`) runs no check.
- The merge calls `runCheck` directly, not `passOrRun`. It never reads the same-tree passes of 0033.
- **Same-tree station reuse (0033) is narrower.** `check_passes` is keyed by order, check or file, git tree and command. `sf check` and the attempt's end use it. It never crosses orders, and under the full gate it never proves a landing: 0048 replaced 0033's "a pass of a worker's run counts at the merge".
- A factory with neither `workerDefault: false` nor `runFiles` keeps the older rule: the merge accepts an attempt's proof for the same commit.

| | Execute the candidate check (today) | Reuse by declared input equivalence (not built) |
|---|---|---|
| What ran | the check's command in the candidate's worktree | the command on an earlier **source commit** |
| Claim | this command passed on this commit | it passed on another commit, and every declared input that can change the result is equal |
| Rests on | exit status, log and its SHA-256 | the same from the source, plus the completeness of the declaration |
| Fails when | the test is flaky, or the machine differs later | also when an input is not declared (step 2 found such inputs) |

## The decision a new ADR would revise

0048, "A factory with either key has the full merge gate": "every declared check must have a proof that a merge made for that commit [...] Those without one are run in declared order, under the repository's merge lock, in full. A proof from an attempt does not count. A proof of an earlier merge of the same commit does."

The smallest change: **for the `test` check, a merge's proof of a candidate commit may be made of one result per package, each either executed on that commit or reused from an execution that an earlier merge of this project made, under equal inputs.** Keep the rest: attempt proofs do not count, `install` and `typecheck` run, a failure is never reused, and every declared check still needs a proof.

The ADR must also say that it changes the wording of 0028 ("the commit that the checks passed on"; step 2, "is run on it"), and 0050's "a merge still rebases, runs the install, the typecheck and the full suite". 0052 (slices run no check) and 0053 (a landing order runs the full gate), both proposed, would need the same note for landing orders. 0053 keeps tester-fixer runs diagnostic, so they are never sources.

**Keeping 0028's candidate binding.** The proof names the candidate commit, is built after the rebase and before the fast-forward, and `main` is fast-forwarded to exactly that commit. On `target_moved` the new head gets new fingerprints and a new proof. The check that the worktree did not change stays, also when every package is reused.

**Keeping the line and the lock of 0050.** Lookup, validation, execution, recording and the fast-forward all happen inside the merge's turn, under the repository lock. A merge with only hits still waits its turn. Each executed package is a check run with `onStart`, one at a time, so the ticket keeps one process group. No lookup runs ahead of the turn.

## What a candidate proof would record

One record per candidate commit, check and package:

| Field | Content |
|---|---|
| candidate | commit and tree, order |
| package, check, command | for example `sf`, `test`, the exact command and timeout from the target's definition |
| specification | its version and hash, read from the target, never from the candidate branch |
| fingerprints | candidate's and source's, equal, each with its list of entries: path, mode and git blob, and for a relevant absence "absent" |
| environment | platform, architecture; versions of Node, npm, `git`, `wt`, `hc`, `pi` (or "absent") and `gpg`; `package-lock.json` blob; the values or digests of the declared variables; the environment the command was given |
| source | the execution's id, order, commit and time; exit code, not timed out, test counts with no failed, cancelled or skipped test |
| log | path that is never overwritten, and SHA-256 |
| kind | `executed` (source is itself) or `reused` |

- **The chain ends in a real execution in one step.** A reused record points directly at an `executed` record, never at another reused one. A replayed log is not an execution.
- **Run the package** if anything is missing or invalid: no source record; unknown specification version; an input that cannot be read or resolved; any difference in inputs, command or environment; a log that is gone or does not match its hash; a source with a skip, a failure or a timeout; a source not made by a merge; or the owner asking for a full run. An error in the lookup is a miss, not a pass.
- **New storage.** Today `proofs` rows are replaced on a rerun (`db.ts:780`) and `merge/<head7>/<check>.log` is opened with `"w"` (`checks.ts`, `runCheck`), so neither can be a durable source as it is.
- **New granularity.** Today `test` is one command, `npm test`, with one exit code and one log. The new proof needs one command, result and log per package, such as `npm run test -w @sf/sf`. The `ℹ duration_ms` lines that the replay read are not such a result. Old proofs should not be turned into sources.
- **Declaration.** `.factory/**` is already a protected path. A specification kept elsewhere (`turbo.json`, `nx.json`, a new file) would have to be added to `protectedPaths`; none of these is covered today.

## Tools compared

Versions from `npm view <name> version time` on 2026-12-26: `turbo` 2.11.17 (2026-12-17), `nx` 24.2.1 (2026-12-23). The web docs are not versioned and were fetched on 2026-12-26; that they describe exactly these releases is not verified. **All tool behavior below is as documented, none was tried. Every "integration" item is my design, not a tool feature.**

| Criterion | Turborepo (shared local cache) | Nx (local cache) | Input hash in `sf merge` |
|---|---|---|---|
| Repository files and dependencies | Default: the package's source-controlled files, its `package.json` and lockfile changes that affect it [T1]. A dependency's sources are not in that table; `test` needs `dependsOn` with transit nodes to miss on them [T3]. Outside files: `$TURBO_ROOT$` inputs or `globalDependencies` [T2] | File sets with `{projectRoot}` and `{workspaceRoot}`; `^` inputs for dependencies, to be declared for `test`; gitignored files are left out unless `includeIgnored` [N2] | Git object ids of the package, its allowed imports, the root files and step 2's inventory. All of it written and maintained here |
| Protected paths, who controls the key | `turbo.json` is read from the checkout that runs, so from the candidate (integration risk). Add it, and any per-package one, to `protectedPaths` | Same for `nx.json` and `project.json` | `sf` can read the specification from the target, as it does `protectedPaths` |
| npm workspaces, root `npm test` | Uses npm workspaces and `package.json` scripts; wants `devEngines.packageManager` or `packageManager` in the root [T5]. Root `npm test` would call `turbo run test`, or stay as it is for people | Makes targets from `package.json` scripts [N4]; `nx init` adds it [N5] | No change to workspaces or `npm test`. `sf` runs `npm run test -w <name>` |
| Order and concurrency | Default 10 tasks at once [T6]. `npm test --workspaces` runs one package after another [P1], so set `--concurrency=1` for this timing-sensitive suite | `parallel` is configurable [N3]; set 1 | Sequential by construction |
| Node 24, direct TS, `node --test` | Runs the script; with no build there are no `outputs`, so only logs are cached [T1] | Caches terminal output and declared outputs [N1] | Runs the script |
| Default hash | Root `package.json`, lockfile, root internal dependencies, task definition, package files [T1] | Project files, configuration, external dependency versions, "runtime values, such as the operating system and CPU architecture", arguments [N1] | None: only what is listed |
| Outside inputs, environment, tools | `env`, `globalEnv`; strict mode filters undeclared variables, which does not guarantee a failure [T4]. No runtime-command input appears in the pages read; a digest of tool versions passed in `globalEnv` is an integration idea | `env` and `runtime` inputs, such as `node --version`; `externalDependencies` [N2] | `sf` records and compares each value itself |
| Storage and worktrees | Linked worktrees share the main worktree's `.turbo/cache`; setting `cacheDir` ends the sharing [T1]. Workers can write there (integration risk): use a cache of the merge's own with `--cache-dir` | `~/.nx/<id>/cache`, "shared by every checkout of the workspace"; `nx reset` clears it; entries unused for 7 days are removed [N3]. Workers can write there too. That `wt` worktrees get one id is not verified | Records in the project's database and logs in the state directory: shared by every worktree, outside the repository |
| Proof integration | A hit replays the old log [T1]. `sf` must map the hash to its own execution record, and run with `--force` when it has none. `--summarize` writes run metadata [T6] | A hit prints the stored output [N1]. Same need for a mapping and a forced run | The lookup is the proof record |
| Adoption | One dev dependency with per-platform binaries, `turbo.json`, `.gitignore`, root manifest [T5]; owner merges; proof code and ADR | One package with many dependencies (`npm view nx@24.2.1 dependencies`), `nx.json`, a daemon and an analytics prompt [N3]; owner merges; proof code and ADR. TypeScript peers are optional and stop below 7 (`npm view nx@24.2.1 peerDependencies peerDependenciesMeta`); this repository has 7.1.2 | No dependency. The most own code: fingerprints, inventory, records, rules for misses |
| Rollback and removal | Remove the dependency, `turbo.json`, `.turbo` and the `sf` integration. Not tried | `nx reset`, then remove the dependency, configuration and integration. I found no official removal page (one guessed URL returned 404) | Turn reuse off so every package runs; old records stay readable. Remove the code and tables' use. Not tried |

For all three: the proof records, the schema migration, the ADR and the step 2 safeguards are the same work, and none of the defaults covers the live-repository reads, the `hc`/`wt`/`git` state or the ambient environment of step 2. `npm test` runs `node --import tsx --test`, so the installed `tsx` is an input. Node 24.20.0 also strips types itself, and reads no `tsconfig.json` for that [D1]; each test file runs in its own process by default [D2].

## Sources

- [T1] <https://turborepo.dev/docs/crafting-your-repository/caching>
- [T2] <https://turborepo.dev/docs/reference/configuration> (`inputs`, `$TURBO_ROOT$`, `globalDependencies`, `cacheDir`, `envMode`)
- [T3] <https://turborepo.dev/docs/crafting-your-repository/configuring-tasks> ("Dependent tasks that can be run in parallel")
- [T4] <https://turborepo.dev/docs/crafting-your-repository/using-environment-variables>
- [T5] <https://turborepo.dev/docs/getting-started/add-to-existing-repository>
- [T6] <https://turborepo.dev/docs/reference/run> (`--concurrency`, `--force`, `--summarize`)
- [N1] <https://nx.dev/docs/features/cache-task-results>
- [N2] <https://nx.dev/docs/reference/inputs>
- [N3] <https://nx.dev/docs/reference/nx-json>, <https://nx.dev/docs/reference/environment-variables>, <https://nx.dev/docs/getting-started/tutorials/caching>
- [N4] <https://nx.dev/docs/reference/project-configuration> ("Ignoring package.json scripts")
- [N5] <https://nx.dev/docs/getting-started/start-with-existing-project>
- [P1] <https://github.com/npm/cli/blob/v11.6.2/docs/lib/content/using-npm/workspaces.md> (the local npm is 11.21.3)
- [D1] <https://github.com/nodejs/node/blob/v24.20.0/doc/api/typescript.md>
- [D2] <https://github.com/nodejs/node/blob/v24.20.0/doc/api/test.md>

To read a page again as text: `curl -sSL <page URL>.md` for the T and N pages, and the `raw.githubusercontent.com` form of the P and D URLs.

## Not verified in step 3

- Any behavior of Turborepo or Nx: hits, misses, hashes on this repository, `wt` worktrees, TypeScript 7, per-package logs, failed-task handling and removal.
- The proposed records, rules and ADR wording. Nothing was built.
- Whether telemetry, the Nx daemon or either cache directory works under the factory's permission rules.
- The savings of matching any earlier merge execution instead of only the previous landing.

# Step 4: the trigger, a split of `@sf/sf`, and seconds per day

## Command

```sh
node spikes/task-cache/replay.mjs ~/.local/state/software-factories --until 2026-12-27T04:00:00Z --stand-in spikes/task-cache/REPORT.md --split
```

`--split` appends one section, "@sf/sf reruns and test tasks", to stdout. It can be given with `--inventory`, whose section then comes first. Without `--split`, stdout is what it was before this step: the output with no option (207 non-empty lines, SHA-256 `548d0e46…`) and with `--inventory` (308, `deaf3a5e…`) was `cmp` equal to that of the script at commit `3ad2cc4`, run from a temporary copy beside it. Two `--split` runs were equal. All runs used the stand-in records under Node 24.20.0.

The other commands of this step, with `$A` for the arguments above without `--split`:

```sh
git show 3ad2cc4:spikes/task-cache/replay.mjs > spikes/task-cache/.old.mjs   # removed afterwards with sf rm
node spikes/task-cache/.old.mjs $A [--inventory] | shasum -a 256
node spikes/task-cache/replay.mjs $A [--inventory] | shasum -a 256
git rev-list --first-parent main                                             # where the slice commits are
grep -c 'running test on' ~/.local/state/software-factories/projects/sf/orders/<slice>/merge.log
sysctl -n hw.ncpu                                                            # 12
sf check
```

## Do most landings still rerun `@sf/sf`?

Yes. A rerun here is a modeled miss: an input differs from the prior landing's.

| keys | confirmed reruns / known | unproven or unknown | if every unknown and slice were a hit | if every one were a rerun |
|---|---|---|---|---|
| baseline (computed) | 57 / 72 (79.2%) | 0 | 57 / 85 (67.1%) | 70 / 85 (82.4%) |
| inventory (computed) | 62 / 72 (86.1%) | 0 | 62 / 85 (72.9%) | 75 / 85 (88.2%) |

- So the skip rate of `@sf/sf` is 15 / 72 (20.8%) in the baseline and 10 / 72 (13.9%) with the inventory.
- All 72 landings have a known prior. No miss is "equal, unproven".
- The 13 feature slices ran no test at their merge: none of their `merge.log` files has a `running test on` line. Their changes are in their three features' landing orders, which are counted. Even as 13 hits they would not change the answer.
- No miss has `sf` inputs equal to those of an earlier replayed landing, so matching any earlier landing of the window, not only the prior one, would add no baseline `sf` hit. Executions before the window or of other commits were not compared.

## Several test tasks inside `@sf/sf`

What `--split` models:

- **Inputs of a test file**, at both commits: itself, its relative imports and `new URL` paths, followed through helpers and sources; the whole of each workspace package it imports, with what that one may import; `@sf/sf`'s files outside `src/` and `test/`; the root files of the package keys.
- A file that reaches `src/main.ts` also gets all of `src/` and every package that `sf` may use. That is 38 of 46 files at the last landing. The other 8 are `allowance`, `curator`, `draft`, `feature-sections`, `lead-run`, `memory-page`, `osc7577` and `tools`.
- **Outside inputs** (inventory keys): step 2's entries, only on the file that reads them: `review.test.ts` and `driver-skill.test.ts`.
- A new file, or a landing that changed a root input, runs.
- **Durations**: each `✔ name (ms)` line of the `sf` section of the landing's log, given to the file whose source has that test name. All 72 landings have one. Of 86384.767 summed test seconds, 0.624 fit no file and none fit two.
- Files that run again share one `node --test` call.

A sum of test durations is 5.62 times the recorded package seconds, because files run at once. It is not elapsed time. So elapsed time is estimated two ways:

- **Schedule model:** start the files in order on 11 workers (`node --test` uses one less than the 12 cores here), each with its recorded duration. With all files this gives 0.98 to 1.00 (median 0.99) of the recorded package time. It assumes that a file does not get faster when fewer run beside it.
- **Work-share model:** the package time falls by the share of test work skipped.

Only landings where the package misses are counted, so this is on top of the package cache.

| keys | tasks | package misses | misses with a skipped file | files skipped | test work skipped, summed s | elapsed s, schedule | elapsed s, work share | s/day |
|---|---|---|---|---|---|---|---|---|
| baseline | per file | 57 | 55 | 231 / 1478 | 4603.984 | 401.965 | 599.894 | 345 to 606 |
| baseline | four | 57 | 18 | 135 / 1478 | 2393.578 | 249.339 | 298.502 | 214 to 301 |
| inventory | per file | 62 | 60 | 320 / 1567 | 7849.570 | 1049.852 | 1247.767 | 900 to 1260 |
| inventory | four | 62 | 23 | 224 / 1567 | 5639.164 | 897.227 | 946.376 | 769 to 956 |

"Four" is: the files that reach `main.ts`, `review.test.ts`, `driver-skill.test.ts`, and the rest. "s/day" is from the lower model over 28 h to the higher over 23.764 h. All elapsed figures are estimates.

- With the inventory, the package cache and a task per file together would skip an estimated 3200 to 3398 of 15372.049 `sf` seconds (20.8 to 22.1%), and 5861 to 6059 of 18398.597 over all packages (31.9 to 32.9%). This adds estimated elapsed seconds to computed sums of package durations.
- The inventory rows gain more than the baseline rows because the files that read outside inputs run alone when only those change. The five `sf` hits that step 2 removes are such landings.
- These estimates hold for a mechanism that passes the missed files to one `node --test` call. One task per file in a tool, run one at a time as step 3 proposes, would give up the concurrency above. I did not model its cost, or try any tool.
- A split also needs a proof record per file or group, on top of step 3's per package.

## Seconds per day

Recorded: 72 landings, the first at 2026-12-26T04:11:39Z and the last at 2026-12-27T03:57:29Z. That is 23.764 h inside the 28 h window: 72.7 landings a day over the span, 61.7 over the window. A day's figure is `seconds skipped × 24 / hours`.

| keys | scope | s skipped (computed) | per landing | s/day, × 24 / 28 | s/day, × 24 / 23.764 |
|---|---|---|---|---|---|
| baseline | `@sf/sf` | 2798.003 | 38.9 | 2398 | 2826 |
| baseline | all packages | 5522.844 | 76.7 | 4734 | 5578 |
| inventory | `@sf/sf` | 2150.115 | 29.9 | 1843 | 2171 |
| inventory | all packages | 4811.115 | 66.8 | 4124 | 4859 |

- The two columns differ only by the denominator. That is not a confidence interval.
- One window is one sample. The recorded suite grew from about 127 s at its start to about 300 s at its end, and landings per day depend on the work and on how features now land.
- These are sums of package durations. The packages run one after another, so they are near the test check's time, but end-to-end landing time also has the wait in line, the rebase, the install, the typecheck and the review. No end-to-end saving was measured.

## What cannot be estimated

- Which skips would have been safe: no historical commit's tests were run.
- How long a subset of files really takes, with less load.
- The time a cache adds: fingerprints, lookups, and a separate run for each package.
- A daily rate for later weeks.

## Not verified in step 4

- `--split` on the owner's database. The stand-in gave the owner's baseline figures (step 1's cross-check), with times cut to the second.
- The per-file inputs against a runtime trace. They come from a text match of `from`, `import` and `new URL`; a path built another way is missed. Type-only imports count, which can only remove hits.
- The mapping of names to files beyond the counts above. A name that fits one file in the sources is taken to be from it.
- That the recorded runs used 11 workers, other than by the fit of the schedule model.
- The script has no test files of its own. `sf check` (spiker attempt 5): `typecheck passed`, `test passed: no files to run`. Its typecheck does not cover `spikes/`.

No API credit was spent, no tool was installed, and nothing outside `spikes/task-cache/` changed.
