# Feature integration coverage

This ledger assesses the 34 pre-change cases in the six feature integration suites. Dispositions, removals, moves and counts below are planned; no integration proof is removed by this assessment. Paths below are relative to `packages/cli/test/`. A Covered row names its direct proof and any remaining process representative; planned unit cases must land before their integration counterparts are removed. Gaps retain their integration cases until the follow-up proofs land.

## Coverage ledger

### `integration/feature-branch.test.ts`

| Exact pre-change title | Disposition | Evidence or seam |
|---|---|---|
| an enrolled hand-in stores the feature once, with its slices and brief | Gap | `orders-25`/`orders-31`: prove stored mapping, brief and second Hand in idempotence; follow-up 1. |
| independent slices run together from one base on the feature branch | Kept—needs a process or tool | Two live workers and real feature ref creation. |
| a feature branch that does not hold its base starts no slice | Gap | Uncatalogued: prove astray-ref refusal, no start or ref movement; follow-up 2. |
| reviewed slices land on the feature branch, and a dependent builds on them | Kept—needs a process or tool | Real Git base and review diff across dependent slices, plus `wt` cleanup. |
| a conflicting slice is resolved against the feature branch, and lands only after a new review | Kept—needs a process or tool | Real concurrent slice conflict on the feature target and renewed review. |
| the foreman may not land a protected path on the feature branch, and the owner may | Gap | `landing-09`: prove exact paths, unchanged target on foreman refusal and owner success for a slice; follow-up 3. |
| a merge killed after the feature branch moves is recorded once by reconcile | Kept—needs a process or tool | Real post-ref-move kill and slice reconciliation. |
| a feature branch deleted after a slice landed is not made again | Gap | Uncatalogued: prove missing-ref refusal after a merged slice, no start or recreation; follow-up 2. |
| a factory without a verify stage enrolls no feature | Covered | `rules/orders-31-45.test.ts`, “orders-31 on a route with no verify stage, a feature is an order for each slice alone, with a spike or without”: two slice orders, zero stored feature slices and no landing row. `integration/feature-single-order.test.ts`, “a new feature is one work order with one plan, one implementer session, one review and one tester-fixer”, retains real Hand in. |

### `integration/feature-landing.test.ts`

| Exact pre-change title | Disposition | Evidence or seam |
|---|---|---|
| slices land on the feature branch, and the proved whole feature lands on main | Kept—whole flow | Sliced feature through landing with proofs on the exact landing commit. |
| two ready features and a diagnostic take turns, and the diagnostic proves nothing | Kept—needs a process or tool | Concurrent features and a diagnostic use the real test line. |
| a failed candidate leaves main, and its repair waits in line again and lands once proved | Kept—whole flow | Failed candidate, unchanged main, repair, renewed line turn and proved landing. |

### `integration/feature-landing-2.test.ts`

| Exact pre-change title | Disposition | Evidence or seam |
|---|---|---|
| the tester-fixer resolves a conflict with main, and the feature lands | Kept—needs a process or tool | Real landing-order conflict with main and repaired contents; the slice conflict has a different target and review route. |
| a check that keeps failing blocks the landing at the limit, and main stays | Covered | `rules/landing-01-15.test.ts`, “landing-08: a merge that a check stops is an event for the foreman, until the failures are used up”, proves unchanged main, two failures and block; `rules/retries-01-12.test.ts`, “retries-02: failed merges are taken up to the cap, which only the owner's input gives again”, proves the cap, and “retries-11: only the tester-fixer works on the order that lands a feature, whatever the event” and “retries-11: a merge that failed with the cause check gives a landing order another tester-fixer task” prove role and cause. `integration/owner-action.test.ts`, “a failed check with no repair left is to be fixed, and a reply allows more”, retains check/short-commit failure text; `integration/feature-landing.test.ts`, “a failed candidate leaves main, and its repair waits in line again and lands once proved”, retains real repair and retry. |
| a standalone order gets a tester-fixer only after a failure, and a review only after its change | Kept—whole flow | Keep `alone-unchanged`: approval survives a fix without a commit. For planned removal of `alone-clean` and `alone-changed`, `rules/retries-01-12.test.ts`, “retries-10: a tester-fixer joins a standalone order only for a check that the newest merge failed”, proves refusal/admission; `rules/landing-01-15.test.ts`, “landing-02: a standalone order needs a latest review that approves, and no commit after it”, proves freshness and landing. Real representatives in `integration/autopilot-lifecycle.test.ts`: “a visual criterion is named as unverified on the landed commit” and “an external request is answered, handed in, built, fixed and landed, and verified on that commit”. |

### `integration/feature-landing-3.test.ts`

| Exact pre-change title | Disposition | Evidence or seam |
|---|---|---|
| the foreman may not land a protected path of a feature, and the owner may | Gap | `landing-09`: prove exact protected paths, unchanged target on foreman refusal and owner success for a landing order; follow-up 3. |
| a reconcile after a killed merge lands the feature once, with no second handoff | Kept—needs a process or tool | Real landing-order merge kill and recovery without duplicate handoff. |
| the roster shows a feature's progress and its place in its own project's line | Gap | Uncatalogued, ADR 0054: prove feature records and project-scoped line place directly; follow-up 4. |

### `integration/feature-single-order.test.ts`

| Exact pre-change title | Disposition | Evidence or seam |
|---|---|---|
| a new feature is one work order with one plan, one implementer session, one review and one tester-fixer | Kept—whole flow | Real Hand in through landing, stored mapping, warm implementer, cold fixer and timing summary. |

### `integration/feature-whole-review.test.ts`

| Exact pre-change title | Disposition | Evidence or seam |
|---|---|---|
| one cold review of the whole change goes to a cold tester-fixer, and the full gate lands it | Kept—whole flow | Whole-change findings, cold fixer and exact-commit full gate. |
| findings that do not fit one task block the order for the owner | Covered | `rules/retries-01-12.test.ts`, “retries-04: the first review of a one-order feature whose findings do not fit one task blocks it at once”, proves the blocked reason, preserved findings, settled tasks and no model run. Planned `unit/feature-coverage.test.ts`, “an owner cannot merge a one-order feature after a too-large review”, must prove owner merge refusal before removal. |
| an approval goes to the tester-fixer too | Covered | `rules/retries-01-12.test.ts`, “retries-05: a review that reports approve of a one-order feature goes to one tester-fixer, and to no review” proves admission and idempotence; “retries-05: the tester-fixer of a one-order feature gets the report of a review that says approve” proves the brief. `rules/retries-13-23.test.ts`, “retries-15: in a one-order feature the implementer resumes, and the review and each tester-fixer are cold”, proves session behavior. The retained `integration/feature-single-order.test.ts` whole flow represents the handoff. |
| a protected path is asked of the owner once, at the final landing | Kept—whole flow | Initial protected stop, zero proofs before owner merge, one afterward and stored null `firstPass`. |
| a one-order feature sent back gets one more tester-fixer task and no second review | Kept—whole flow | Owner send-back, cold revision, no second review and owner merge. |
| a standalone merge killed after main moves is finished by reconcile, target unmoved | Kept—needs a process or tool | Real post-push kill preserves recorded home and first-pass evidence. |
| a standalone merge killed after main moves is finished by reconcile, target advanced | Covered | Recovery evidence and process representatives are specified below. |
| a one-order feature merge killed after main moves is finished by reconcile, target unmoved | Covered | Recovery evidence and process representatives are specified below. |
| a one-order feature merge killed after main moves is finished by reconcile, target advanced | Kept—needs a process or tool | Real post-push kill and target advancement; this row reproduced D-10. |
| a fast-forward that fails after main moved keeps its record for the next merge | Kept—needs a process or tool | A killed `wt` process and owner retry from the saved landing without rerunning checks. |
| a merge killed before main moves takes the guarded path again | Covered | `rules/landing-16-30.test.ts`, “landing-19 a merge killed before its fast-forward is an ordinary merge again”, proves the original target and rebase; `rules/landing-01-15.test.ts`, “landing-05: a target that moves during the checks is rebased onto and proved again” and “landing-05: a target that moves before the fast-forward is rebased onto and proved again”, prove renewed proofs. The next row retains the real pre-push kill. |
| a merge killed before main moves takes the guarded path again, also when the recorded target is gone | Kept—needs a process or tool | Real pre-push kill and guarded landing after the recorded target disappears. |
| a database from before the landing records keeps its orders and gains the table | Covered | Planned exact-title move to `unit/feature-coverage.test.ts` preserves the old-schema migration cutoff, orders and landing-table assertions. |
| a landing recorded before changed lines were counted has none | Covered | Planned exact-title move to `unit/feature-coverage.test.ts` preserves the old-schema setup and null `changedLines` and `firstPass` assertions. |
| a branch that main already holds, with no landing of its merge, is refused on review | Covered | `rules/landing-16-30.test.ts`, “landing-25 without a recorded landing, a branch that main already holds needs the approval of an empty change”, deletes the landing record and proves the order stays open with review failure. |

For both Covered post-push variants, `rules/landing-16-30.test.ts`, “landing-19 a merge killed after its fast-forward records the commit that landed, however far the target went on”, proves recovery of the original commit after advancement without rebase or checks. `landedBefore` in `packages/cli/src/merge.ts` shares that path between order kinds. The retained standalone/unmoved and one-order feature/advanced rows preserve real kills, both target conditions, metrics, home, outbox, check reuse and cleanup. See D-10 in `docs/rules-catalogue.md`.

## Follow-up requests, ready to submit

These are request text only; none has been submitted. Keep the integration proofs until the relevant direct proofs land.

1. **Stored feature mapping:** Extend `handedFeature` in `rules/orders-31-45.test.ts` for `orders-25` and `orders-31`. Prove the `churn-feature/<slug>-<first eight request-id characters>` target, slice IDs, landing order title, goal, task brief and checks, persisted brief including `settled`, and that a second Hand in changes nothing.
2. **Feature-start guards:** Add direct rules proofs for an astray feature ref: refusal that it does not hold its base commit, no start and no ref movement. After a slice merges, delete the feature ref and prove the missing-after-a-slice-landed refusal, no start and no ref recreation. These guards are uncatalogued.
3. **Sliced feature protection:** Extend `landing-09` using the existing rules seams for both a slice and a landing order. Assert the exact protected paths, foreman refusal with unchanged target, and successful owner landing in each case.
4. **Project-scoped feature roster:** Under ADR 0054 prove a slice shows its landed commit only after merge, the feature entry shows the newest task and landed commit, projects without features omit `features`, and `linePlace` counts only the feature's project. Use a rules seam for line placement because `joinLine` can invoke `ps`.

## Planned counts and timing

The ledger has 10 Covered, 11 Kept—needs a process or tool, 7 Kept—whole flow and 6 Gap rows. The after counts assume the planned removals and moves, while retaining every gap.

| Integration suite | Before | Planned after | Baseline case-s | Planned removed case-s |
|---|---:|---:|---:|---:|
| feature-branch | 9 | 8 | 114.440 | 0.521 |
| feature-landing | 3 | 3 | 93.582 | 0 |
| feature-landing-2 | 3 | 2 | 116.765 | 29.710 |
| feature-landing-3 | 3 | 3 | 84.661 | 0 |
| feature-single-order | 1 | 1 | 22.968 | 0 |
| feature-whole-review | 15 | 7 | 265.711 | 107.974 |
| **Total** | **34** | **24** | **698.127** | **138.205** |

Whole-review removal sums to 11.691 + 17.578 + 19.710 + 21.337 + 22.770 + 0.091 + 0.072 + 14.725 = 107.974 case-seconds; 698.127 − 138.205 = **559.922 projected remaining case-seconds**. The baseline is release `7932b5c…-3e28281f`, integration log lines 577–610. Titles match that baseline per the assessment, but later source changes limit the estimate. These are supplied case timings without equal-share proration; they exclude the untimed standalone subflow trim and added unit cost. Aggregate case time is not elapsed time.
