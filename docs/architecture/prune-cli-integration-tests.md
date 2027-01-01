# Integration test assessment and removal ledger

This change removes two repeated failure iterations and four complete lane landing cases, with a new process-free proof identity test. The ledger records the assertions that remain. Direct Churn rules belong in process-free tests; lifecycle, concurrency, terminal and real tool boundaries need their own evidence.

## Ranked opportunities

Estimates are conditional, not measured speedups. Case durations run concurrently and cannot be added as elapsed time. The 11-slot model assumes busy CLI slots; contention and the longest file can determine the finish instead ([spike](../../spikes/sf-tests/REPORT.md), “Longest-file floor”).

| Rank | Finding and coverage purpose | Expected wall gain, uncertainty, cost, verdict |
| --- | --- | --- |
| 1 | [wt integration](../../packages/wt/test/integration/wt.test.ts#L66): real `wt`/Git boundary, 46 serial cases, about 66 s. Packages run in turn ([runner](../../scripts/test-layers.mjs#L46)). | Four balanced isolated files could save about 45 s; balance and contention are unknown. Small test-only split; **follow-up**. |
| 2 | [merge](../../packages/cli/test/integration/merge.test.ts#L31), [merge-2](../../packages/cli/test/integration/merge-2.test.ts#L207), [merge-3](../../packages/cli/test/integration/merge-3.test.ts#L406), [merge-candidate-checks](../../packages/cli/test/integration/merge-candidate-checks.test.ts#L181), [layered-merge](../../packages/cli/test/integration/layered-merge.test.ts#L233), [lane-execution](../../packages/cli/test/integration/lane-execution.test.ts#L181) and [lane-owner-gate](../../packages/cli/test/integration/lane-owner-gate.test.ts#L187) mix rules with lifecycle and Git boundaries, about 1,200 aggregate case seconds. | About 9 wall seconds per 100 case seconds actually removed at 11 busy slots; removable share unknown. Medium mapping effort; **follow-up**. |
| 3 | [lane landing](../../packages/cli/test/integration/lane-landing.test.ts#L165): process-heavy repetition of lane rules; ledger below preserves real seams. | About 11–12 s projected, assuming 120–133 aggregate case seconds and busy slots. Small change including new proof tests; **fixed in this change**. |
| 4 | [real Pi](../../packages/cli/test/integration/owner-console-launch.test.ts#L657), cases at 657, 744, 838 and 917: launch, routing, direct edit and guards. | About 243 aggregate seconds, or 22 seconds of slot work; reachable gain unknown. Profiling needed; **follow-up**. |
| 5 | [cancellation round](../../packages/cli/test/integration/owner-console-launch.test.ts#L873): cancellation rule plus real Pi interaction. | About 2–3 s projected from an untimed portion; uncertainty is high. Retain pending process-free coverage; **follow-up**. |
| 6 | [fixture setup and teardown](../../packages/cli/test/env.ts#L105): repository setup and `lsof` for detached-process cleanup. | At most about 3 s from older fixture evidence; broad fixture risk and uncertain transfer. **follow-up**. |
| 7 | Fixed waits at [test-line:377](../../packages/cli/test/integration/test-line.test.ts#L377), [test-line:397](../../packages/cli/test/integration/test-line.test.ts#L397), [release-periodic-check-turn:399](../../packages/cli/test/integration/release-periodic-check-turn.test.ts#L399), and [check:182](../../packages/cli/test/integration/check.test.ts#L182), [211](../../packages/cli/test/integration/check.test.ts#L211), [700](../../packages/cli/test/integration/check.test.ts#L700): timeout and negative observations. | About 1–3 s projected, not measured. Medium effort; preserve negative observation windows. **follow-up**. |
| 8 | [stand-in launches](../../packages/cli/test/integration/owner-console-launch.test.ts#L180), also at 279, 296 and 321: repeated launch work. | About 0.2 s projected; equivalent coverage must be established. Small cleanup; **follow-up**. |
| 9 | [recordedRun](../../packages/cli/src/full-check.ts#L221) deletes passing logs. | No direct speed gain; durable evidence and retention require separate approval. **follow-up**. |
| 10 | Narrowing the full gate changes its proof under [0084](../adr/0084-layered-checks.md#L30), [0085](../adr/0085-periodic-full-checks-and-integration-repairs.md#L17), and [0094](../adr/0094-run-changed-full-check-files-before-landing.md#L16). | Gain unestimated; outside this order; **needs an ADR**. |

## Lane landing removal ledger

Case numbers below refer to the original lane-landing file; links identify surviving assertions in the current tree.

| Original case | Disposition and surviving evidence |
| --- | --- |
| :167, failing shared or lane check | Dropped `fixed` and `links` iterations; [the retained case](../../packages/cli/test/integration/lane-landing.test.ts#L165) asserts the failing `extra` merge, target move, exact check order, sibling exclusion, unchanged main and subsequent successful landing. [lanes-08](../../packages/cli/test/rules/lanes-01-13.test.ts#L310) covers the optional lane failure and gate; [lanes-09](../../packages/cli/test/rules/lanes-01-13.test.ts#L383) covers a failing shared check. Both lane checks take the same failure path. |
| :186, stale proof identity | Removed. The new [proof identity test](../../packages/cli/test/unit/landing-proof-identity.test.ts#L8) isolates candidate, home, null home, command, failure, worker versus merge scope and file versus whole proof, alongside a positive control. [landing-27](../../packages/cli/test/rules/landing-16-30.test.ts#L512) re-proves after home approval moves; [landing-05](../../packages/cli/test/rules/landing-01-15.test.ts#L529) re-proves after the target moves. The old case changes home and command together; the lane-owned `links` always reruns. [prove](../../packages/cli/src/merge.ts#L254) distinguishes lane-owned checks from reusable proof. |
| :208, no-home gate | Removed. The no-home arm of [lanes-06](../../packages/cli/test/rules/lanes-01-13.test.ts#L261) reads the target definition and runs shared and lane checks; [lanes-08](../../packages/cli/test/rules/lanes-01-13.test.ts#L310) blocks on `extra`, leaves main in place and then lands. `docsLane` declares optional additions and `laned` defaults to no home ([fixtures](../../packages/cli/test/rules/lanes-01-13-fixtures.ts#L69)). |
| :373 changed sibling and :396 removed sibling | Removed together: the latter depended on `smoke2` left by the former. [lanes-08](../../packages/cli/test/rules/lanes-01-13.test.ts#L327) asserts the owner-only reason, check order, changed command and target command for removed checks. Real Git declaration seams remain in [merge-candidate-checks](../../packages/cli/test/integration/merge-candidate-checks.test.ts#L169), at 169, 181 and 289, and [studio-layout-lane](../../packages/cli/test/integration/studio-layout-lane.test.ts#L245) checks a committed sibling command alongside the order's own checks. |
| :219, :237, :254 | Retain real concurrent lane merges sharing the test line, protected paths combined with a lane, and a one-order feature's lane gate, respectively. |
| :269, :304, :337, :358 | Retain missing-lane remedy text, queued-start preservation, qualified `docs:links` home approval, and Git commit versus dirty checkout, respectively. |

The unused `declare()` helper and `hotfix` factory option were removed; the hotfix lane and fixtures used by retained cases remain.

The Pi cancellation round remains: [direct-edit:155](../../packages/cli/test/integration/owner-console-direct-edit.test.ts#L155) checks menu order, return to read-only and unchanged files, but its fixture invokes real Git and is not process-free. [console route:229](../../packages/cli/test/integration/owner-console-launch.test.ts#L229) already calls `consoleRoute` directly (assessed at about 13 ms). Keep it and the real launch, credentials, guard and lifecycle proofs.

## Timing and comparison

The earlier assessment reports existing release integration logs at `~/.local/state/churn/releases/<id>/logs/integration.log`:

| Release ID | Sum of serial package runner elapsed times | Tests | Skips |
| --- | ---: | ---: | ---: |
| `025bf18a4d532492197dc92b01909236f8efd322-ced88616` | 915.3 s | 1,857 | 2 |
| `7932b5c70e394736ccee20d25c5f0f07dfa984a5-3e28281f` | 883.3 s | 1,870 | 2 |

The pre-landing baseline is `~/.local/state/churn/releases/7932b5c70e394736ccee20d25c5f0f07dfa984a5-3e28281f/logs/integration.log`, testing commit `7932b5c70e394736ccee20d25c5f0f07dfa984a5`: 1,870 tests, 2 skipped, 0 failed. The owner supplied the records: `~/.local/state/churn/releases/current.json` names that release and commit, selected by the owner's `churn update` at 2027-01-01T04:30:12.017Z. The owner verified that the commit is an ancestor of `main` and appears on its first-parent history 17 commits before `eb77c1c`. Its factory definition declares the full integration check as `node scripts/test-layers.mjs run integration`. These records establish the baseline's provenance; release selection alone can select an explicit revision ([resolveCommit](../../packages/cli/src/release-prepare.ts#L49)).

The 883,303 ms (883.3 s) baseline figure and the earlier 915.3 s figure are sums of package-reported durations, proxies rather than exact whole-check elapsed times. Exact check elapsed is unavailable in the supplied evidence.

Four complete removals account for about 91–96 logged case seconds across the two runs; two untimed iterations bring the estimate to 120–133 aggregate seconds. Dividing by roughly 11 busy CLI slots gives about 11–12 s, or 1.3%, and a target of about 871–872 s on the newer package-sum basis under comparable conditions. This excludes the console cut. Contention and critical path affect realized savings, and the historical proxies already differ by 32 s. Machine load was unmatched. The owner identified intervening default-branch landings that changed integration files: `aebf689`, `91d29ea` and `eb77c1c`; further landings may intervene. The [one-third aspiration](../cli-test-gate-performance.md#L183) is supplied, not a measured forecast.

The owner also supplied `~/.local/state/churn/projects/churn/full-checks/run.log`, which records every check passed for run `6ccad4f3-b22a-4eed-9902-c9ddb97f7431` on first-parent `main` commit `6c06001a6eef7c12853af407f068193268bf671d`. That commit's factory definition declares the same whole-layer integration command. Its expected `~/.local/state/churn/projects/churn/full-checks/6ccad4f3-b22a-4eed-9902-c9ddb97f7431/integration.log` is gone, so integration elapsed, test count and skips are unavailable. Passing logs are deleted by [recordedRun](../../packages/cli/src/full-check.ts#L246).

**After: pending.** Use the first qualifying default-branch whole run containing the landing, from its release integration log or `~/.local/state/churn/projects/churn/full-checks/<runId>/integration.log`. If its output is gone, identify the run and commit and mark the figures unavailable. Use existing runs only; no extra whole run, operator, or retention change is requested. Changed-file checks are separate landing proof, not this timing comparison.

## Ready-to-submit follow-ups

- **Not submitted — Split wt integration tests:** Split `packages/wt/test/integration/wt.test.ts` into roughly four files balanced by observed case durations. Preserve assertions and fixture isolation, remove inter-file ordering dependencies, and leave `scripts/test-layers.mjs` unchanged.
- **Not submitted — Map merge coverage:** Map each case in the seven suites named above to surviving process-free assertions or a unique tool boundary. Preserve crash, concurrency and real Git coverage. Identify gaps for protected paths in a lane, one-order features in a lane, and missing-lane remedy text before proposing removals.
- **Not submitted — Profile real Pi:** Use the local scripted server to measure startup, terminal input, floor reads, redraws and direct-edit rounds across the four cases. Preserve all guard assertions; assess cancellation for process-free rule coverage before proposing removal. Use no live or paid provider.
- **Not submitted — Review waits and fixtures:** Assess waits in `test-line`, `release-periodic-check-turn` and `check`, plus `test/env.ts` repository setup and teardown `lsof`. Preserve negative observation windows and detached-process cleanup.
- **Not submitted — Review console stand-ins:** Remove redundant starts at the four named anchors only where direct assertions preserve their behavior. Keep real launch boundaries and the existing direct route test.
- **Not submitted — Preserve whole-layer timing:** Propose durable check elapsed time, test count, skip count and per-file durations tied to the exact tested commit. Obtain separate approval for instrumentation or retention changes.
