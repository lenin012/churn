# Lane integration coverage ledger

This ledger inventories the original registrations in `packages/cli/test/integration/`. Each row is one expanded title. `Gap` retains a case until equivalent process-free assertions are verified; a catalogue ID names the nearest rule, not necessarily complete coverage. `none` means the missing behavior has no exact catalogue ID. No cases have been removed in this step.

## Baseline and projection

| File | Historical cases / seconds | Original source cases / logged seconds | Conditional projected cases / logged seconds |
|---|---:|---:|---:|
| lane-intake | 18 / 103 | 20 / 107.8 | 5 / 40.9 |
| lane-execution | 7 / 117 | 7 / 117.1 | 6 / 95.4 |
| line-assembly-routing | 6 / 61 | 6 / 61.4 | 5 / 59.6 |
| line-assembly-home-review | 3 / 85 | 5 / 124.3 | 5 / 124.3 |
| Total | 34 / 366 | 38 / 410.6 | 21 / 320.3 |

Timing is from release `7932b5c`, `logs/integration.log` lines 653–680 and 823–833. All 38 titles match the original source. Case durations in milliseconds were summed before rounding to seconds; their sum is about 410.6 seconds. This is one run under parallel load on another commit, not a wall-time measurement. The proposed removal of 17 cases and 90.3 case seconds is conditional on proving equivalent coverage; it is not a result. Variant cuts have no separate timings, and the cost of making home approval independent is unknown.

## Ranked findings

1. **Intake duplication:** up to 15 cases are candidates for removal after tracing all assertions and adding process-free coverage for lane diagnostics, null lane persistence, affected orders and grounding refusals. The proposed reduction is 66.8 case seconds; the table below preserves unproven cases as gaps.
2. **Foreman view:** the 21.8-second execution case is a candidate once a direct prompt test covers every route, role, stage, edge and check line and existing rules and the retained flow cover task creation and refusals.
3. **Catalogue references:** update only the affected test references after confirming which assertions survive, especially orders-26, orders-47, lanes-01, lanes-02, lanes-24 and lanes-25. Keep citations that still support their rules.
4. **Structured lane routing:** the 1.7-second routing case is a candidate if the lane-definition branch and its null-lane result are proved by surviving rules assertions, including its synchronization behavior.
5. **Execution variants:** the start-refusal and shared-role checks cases may be narrowed after the specific variants have equivalent process-free assertions. Their case durations cannot establish variant savings.
6. **Follow-up, not submitted:** add process-free line-assembly routing and refusal tests and catalogue entries for feature, spike, product-scope and direct-work refusals, product-change refusal at both merge entry points, and ordinary behavior of a name-only lane. Preserve the CLI and Git boundaries until equivalent assertions exist.
7. **Follow-up, not submitted:** cover implicit-route execution's null task stage, omitted foreman parameter and worker-brief sections, and settlement after an unreviewed order's lane is removed. Reassess the integration cases after those assertions pass.

## lane-intake.test.ts

`packages/cli/test/unit/lane-intake-coverage.test.ts` directly covers the complete ordered lane-choice diagnostics, null request and order lanes for omitted and explicit null inputs, open and blocked affected-order selection, and both grounding refusals. The rows below remain gaps until their other evidence is verified.

| Exact expanded title | Verdict and evidence or gap |
|---|---|
| a clean owner draft waits, and accepting it uses the proposed lane | Gap: owner waiting and proposed-lane persistence, orders-26 and lanes-03; verify equivalent assertions together. |
| the owner's lane decides the route, and is on the request and every order | Gap: one-order feature lane persistence, lanes-03; orders-31 is adjacent. |
| an unknown lane, a missing one or a stale revision makes no order | Gap: unchanged records, lanes-01 and orders-47; direct `resolveLane` covers complete lane-choice diagnostics. |
| a repeated key with another lane prints the first result and changes nothing | Kept, needs a process or a tool: real CLI key and lane arguments, identical stdout, unchanged records and wake count; orders-02 covers identical replay. |
| order and a new start need a declared lane, and list the choices | Gap: verify lanes-01 alongside direct `resolveLane` missing and unknown diagnostics with complete list. |
| an adaptation of a home with lanes asks for none and has none | Gap: home-patch creation and null lane together, lanes-01; verify surviving patch side effect. |
| without lanes a clean owner draft is still handed in by itself | Gap: automatic Hand in, orders-26 and lanes-01; direct Hand in covers null request lane. |
| with lanes, Hand in makes one order of a lane definition, in no lane | Gap: replay behavior, lanes-01, lanes-24, orders-02 and orders-25; direct Hand in covers null lane on both records. |
| without lanes, Hand in makes one order of a lane definition, in no lane | Gap: lane-free branch and replay behavior, lanes-01, lanes-24, orders-02, orders-25 and orders-26; direct Hand in covers null lane on both records. |
| a lane definition takes no --lane, and adds no lane that was declared meanwhile | Gap: supplied lane and newly declared lane refusals, lanes-24; verify both surviving assertions. |
| a new order in a lane refuses its removal once, and the refreshed draft is handed in | Gap: stale removal, refreshed draft and retry, lanes-24; verify affected-order coverage including blocked orders. |
| a written lane loads, and waits for the owner's merge | Kept, whole flow: Hand in through owner merge with real Git, wt and hc; landing-41 and lanes-25. |
| an invalid lane fails the attempt with its diagnostic | Gap: nested diagnostic propagated from final attempt, lanes-25; verify `unit/write-lane-examples.test.ts` and rules evidence together. |
| with a home, the order gives a patch and leaves the approved home as it is | Kept, needs a process or a tool: real Git patch and untouched approved home; nearest landing-29. |
| an added lane that the owner did not name is asked about, and then previewed | Gap: refusal, answer and preview fields, lanes-23 and orders-28; verify `rules/draft.test.ts` and `unit/lane-authoring.test.ts`. |
| a lane definition is never handed in by itself, and an external one waits too | Gap: owner and external lane-definition waiting in both factory configurations, orders-26; verify each arm. |
| a removal lists the real open and blocked orders, not those of the model | Gap: removal outcome, lanes-23; direct `ordersInLane` covers open and blocked affected orders. |
| an unknown role and a check that is factory-wide already are refused | Gap: curator failure, lanes-23; direct `groundOrder` covers both refusals. |
| with a home, the curator is told the definition of the approved commit | Kept, needs a process or a tool: real Git read of the approved commit; nearest lanes-23. |
| an ordinary draft still needs a lane in a factory with lanes | Gap: grounding error propagation through the curator, lanes-01; verify surviving assertion. |

## lane-execution.test.ts

| Exact expanded title | Verdict and evidence or gap |
|---|---|
| each lane's foreman sees only its own stages, roles and checks | Gap: complete prompt formatting and task/refusal mapping, lanes-05 and orders-39; direct `eventPrompt` assertion pending. |
| a start takes only the lane's roles, and a new one needs a lane | Gap: unknown role refusal and no attempt, none; nearest lanes-05. Variants: lane mismatch maps provisionally to lanes-02; missing and unknown lanes to lanes-01 plus direct `resolveLane` assertions. |
| a direct start gives a shared role the checks of the order's lane | Kept, needs a process or a tool: real CLI start, task row and launch artifact, lanes-02, lanes-04 and orders-41. Variant: narrowing to one lane needs direct `laneDefinition` assertions for both lanes' checks and commands. |
| a queued start and its retry keep the lane and the pinned home | Kept, whole flow: busy worker, queue, retry and changed approved home; orders-10, orders-41 and lanes-06. |
| stages that share a role give their workers their own pinned instructions and checks | Kept, whole flow: pinned stage instructions, checks, refusal, inputs, outputs and earlier reports; lanes-05, lanes-06 and orders-39. |
| an order without a lane has no stage | Gap: null stage, absent foreman parameter and worker-brief section, none; nearest lanes-05. |
| an unreviewed order whose lane was removed does not stand still | Gap: completion and settlement after lane removal, none; orders-34 and lanes-07 cover adjacent behavior. |

## line-assembly-routing.test.ts

| Exact expanded title | Verdict and evidence or gap |
|---|---|
| a change of .factory/ stops after its review for the owner, whose merge proves the definition | Kept, whole flow: review to owner merge and proof on the landed definition; none. |
| a change of the product is refused, also at the owner's merge | Gap: product-change refusal at both merge entry points, none. |
| a feature, a spike, product scope and direct work make no order | Gap: intake and real CLI direct-work refusals, none. |
| a structured lane definition is still handed in without a lane | Gap: lane-definition branch and null-lane order, lanes-01 and lanes-24; verify surviving assertions and blocked wait. |
| with a home, Hand in makes a reviewed patch, which is offered after its review | Kept, whole flow: Hand in through reviewed home-patch offer; none. |
| a lane that only has the name takes work as any other | Gap: ordinary routing and work for a name-only lane, none; a predicate alone does not prove the flow. |

## line-assembly-home-review.test.ts

| Exact expanded title | Verdict and evidence or gap |
|---|---|
| only the approval of the newest patch offers it, and findings lead to a fix | Kept, whole flow: patch, review, fix, second review and offer; none. |
| a copy that changed before the review stops it, and nothing is offered | Kept, needs a process or a tool: real Git tree comparison at review start; none. |
| a copy that changed during the review stops it, and nothing is offered | Kept, needs a process or a tool: real Git tree comparison at review completion; none. |
| a change outside .factory/ fails the implementer and names the path | Kept, needs a process or a tool: actual patch and out-of-scope implementer diagnostic; none. |
| home approve applies exactly the reviewed tree, and no other or stale patch | Kept, needs a process or a tool: real Git reviewed-tree approval, tampering refusal and stale patch, landing-31. Currently depends on the first case's reviewed patch; independent setup is pending. |
