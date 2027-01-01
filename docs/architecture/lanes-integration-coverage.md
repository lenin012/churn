# Lane integration coverage ledger

This ledger inventories the original registrations in `packages/cli/test/integration/`. Each row is one expanded title. `Gap` retains a case until equivalent process-free assertions are verified; a catalogue ID names the nearest rule, not necessarily complete coverage. `none` means the missing behavior has no exact catalogue ID.

## Baseline and projection

| File | Historical cases / seconds | Original source cases / logged seconds | Final cases / prior-run seconds |
|---|---:|---:|---:|
| lane-intake | 18 / 103 | 20 / 107.8 | 16 / approximately 90.2 |
| lane-execution | 7 / 117 | 7 / 117.1 | 7 / 117.1 |
| line-assembly-routing | 6 / 61 | 6 / 61.4 | 6 / 61.4 |
| line-assembly-home-review | 3 / 85 | 5 / 124.3 | 5 / 124.3 |
| s1 subtotal | 34 / 366 | 38 / 410.6 | 34 / approximately 393.0 |
| architecture-lane | 3 / 38 | 3 / 37.8 | 1 / 18.3 |
| integration-worker | 4 / 67 | 4 / 66.9 | 3 / 46.2 |
| lane-owner-gate | 16 / 122 | 16 / 121.7 | 3 / approximately 59.2 |
| lanes | 1 / 23 | 1 / 22.9 | 1 / 22.9 |
| studio-layout-lane | 8 / 111 | 8 / 110.7 | 7 / approximately 110.7 |
| s2 actual subtotal | 32 / 361 | 32 / 360.1 | 15 / approximately 257.4 |
| All nine actual | 66 / 727 | 70 / 770.7 | 49 / approximately 650.4 |

The assessment estimates approximately 59.2 seconds for owner-gate; the eight moved record cases have negligible estimated time. Restoring the two Studio cases adds approximately 23.4 and 10.6 case seconds to the previous estimates, giving approximately 257.4 for s2 and 650.4 for all nine. The retained evidence-removal case now also runs a planner; its added cost is unmeasured and not in these prior-run estimates. The rounded s2 rows sum to 257.3; totals are estimates and include rounding. The archive was unavailable in this checkout.

Against the logged original, the projected reduction is approximately 102.7 aggregate case seconds in s2 and 120.3 across both slices; the projected total is approximately 76.6 seconds below the historical baseline. The original exceeded that baseline by four cases and approximately 43.7 seconds, all in s1; the cause is unestablished. The 66 registrations after s1 have a different composition from the historical 66. These figures are from the archived parallel run of release `7932b5c` on another commit. They do not measure wall-clock savings or the cost of added unit and rules tests.

Four whole intake cases were removed, accounting for approximately 17.6 prior-run case seconds. The retained intake estimate adds the four restored cases' rounded 3.1, 5.2, 4.7 and 1.3 seconds to the earlier 75.9 seconds; the total adds those and the restored routing case's approximately 1.7 seconds to the earlier 377.0 seconds. Rounding prevents an exact reconciliation from these figures. The final count exceeds the original 21-case projection by thirteen because those cases lacked equivalent evidence. The changed integration files await their landing checks. The independent home-approval setup has an unknown cost.

Timing is from release `7932b5c`, `logs/integration.log` lines 653–680 and 823–833. All 38 titles match the original source. Case durations in milliseconds were summed before rounding to seconds; their sum is about 410.6 seconds. This is one run under parallel load on another commit, not a wall-time measurement. The proposed removal of 17 cases and 90.3 case seconds was conditional on proving equivalent coverage; it is not the result. Variant cuts have no separate timings, and the cost of making home approval independent is unknown. The historical 34-case count predates the 38 source registrations; the reason for the difference was not established.

## Ranked findings

1. **Intake duplication:** up to 15 cases are candidates for removal after tracing all assertions and adding process-free coverage for lane diagnostics, null lane persistence, affected orders and grounding refusals. The proposed reduction is 66.8 case seconds; the table below preserves unproven cases as gaps.
2. **Foreman view:** the 21.8-second execution case is a candidate once a direct prompt test covers every route, role, stage, edge and check line and existing rules and the retained flow cover task creation and refusals.
3. **Catalogue references:** update only the affected test references after confirming which assertions survive, especially orders-26, orders-47, lanes-01, lanes-02, lanes-24 and lanes-25. Keep citations that still support their rules.
4. **Structured lane routing:** the 1.7-second routing case is a candidate if the lane-definition branch and its null-lane result are proved by surviving rules assertions, including its synchronization behavior.
5. **Execution variants:** the start-refusal and shared-role checks cases may be narrowed after the specific variants have equivalent process-free assertions. Their case durations cannot establish variant savings.
6. **Follow-up, not submitted:** add process-free line-assembly routing and refusal tests and catalogue entries for feature, spike, product-scope and direct-work refusals, product-change refusal at both merge entry points, and ordinary behavior of a name-only lane. Preserve the CLI and Git boundaries until equivalent assertions exist.
7. **Follow-up, not submitted:** cover implicit-route execution's null task stage, omitted foreman parameter and worker-brief sections, and settlement after an unreviewed order's lane is removed. Reassess the integration cases after those assertions pass.

### Slice s2 assessment

The s1 verdicts above and below remain in force. The s2 inventory records the current tree. Mixed cases retain every variant in this slice.

1. **Owner-gate duplicates:** five live cases were removed after direct owner-gate prompt and record coverage was added in `packages/cli/test/unit/lane-gate-coverage.test.ts`; rules and retained live flows provide the additional evidence identified in the inventory.
2. **Studio environments:** retain `a lane's own check sees its own order's evidence, at the station and at the landing` for two orders landing in one factory, and `an order without a lane sees neither variable` for the real shared check after rebase. Both prove lanes-10; the process-free station and landing rules cover related environments but not these boundaries. `evidence removed after a pass on the same commit fails the next run, and other passes are reused` also retains real process evidence.
3. **Integration worker at merge level:** the inventory maps line turn, selected files, station proof and whole-check landing to the surviving rules; real process waiting and a real layered merge remain.
4. **Architecture shared-check failure:** the inventory maps check selection, proof reuse, failure event, unchanged target and blocked state to surviving rules. The unchanged target excludes the order's report; real Studio failed landings remain.
5. **Process-free records and declarations:** eight owner-gate record cases and the two shipped blueprint declarations moved to `packages/cli/test/unit/lane-gate-coverage.test.ts`. Studio fixture route parity remains in its live flow.
6. **Catalogue and ledger:** the original titles reconcile to the surviving registrations and replacement assertions, and affected catalogue citations and counts reflect those assertions. The owner-gate link in `prune-cli-integration-tests.md` points to the retained rebase case; its Studio sibling-check link already points to the surviving case. The 32 s2 registrations became 15; approximately 102.7 aggregate case seconds saved is an estimate from a parallel run of release `7932b5c` on another commit, not measured wall time. The cost of replacement tests is unmeasured.

7. **Mixed variants — follow-up, not submitted:** map every evidence-file and extra-commit assertion in `packages/cli/test/integration/lane-owner-gate.test.ts`, `changed evidence, mockup or commits stop the landing, and a clean rebase does not`, to lanes-15; map reviewer and ordinary-implementer variants in `packages/cli/test/integration/integration-worker.test.ts`, `the role in another lane, an ordinary implementer and a reviewer keep their limits`, to orders-15/16. Trim only after equivalent proof, preserving real Git rebases and the other-named-lane variant.
8. **Remaining gaps — follow-up requests, not submitted:**
   - Add an orders-15 process-free case for role `integration` in a different named lane, proving the launch record, allowed checks, refused diagnostic and no test-line turn. The current proving integration case is `packages/cli/test/integration/integration-worker.test.ts`, `the role in another lane, an ordinary implementer and a reviewer keep their limits`.
   - Add a landing-23/lanes-16 process-free case for the manual stop after approval, asserting the `merge` owner action and current branch head in the reason. The proving integration case is `packages/cli/test/integration/lane-owner-gate.test.ts`, `under a manual policy an approval leaves the owner's merge, which names the commit`.
   - Add a process-free worker-brief case asserting the exact `Evidence directory:` line and order-specific path; decide whether it deserves its own catalogue entry. The nearest rule is lanes-10; the proving integration case is `packages/cli/test/integration/studio-layout-lane.test.ts`, `a stage's brief names the evidence directory`.

The ordinary landing includes the four changed integration files (`architecture-lane`, `integration-worker`, `lane-owner-gate`, and `studio-layout-lane`) under ADR 0094: the `integration` check is `full` and its `runFiles` pattern matches them. The changed `lanes-01-13.test.ts` belongs to the station-level `rules` check, which runs in full at an ordinary landing. These landing checks have not been run by this documentation step.

### s2 base inventory

The 32 registrations below are the original s2 base. Paths `I/`, `R/` and `U/` mean `packages/cli/test/integration/`, `packages/cli/test/rules/` and `packages/cli/test/unit/` respectively. The original totals reconcile as architecture 1 retained + 2 removed, integration worker 3 + 1, owner gate 3 + 13, lanes 1 + 0, and Studio 7 + 1. The Studio declaration was split: repository assertions moved to unit while fixture route parity remains in the live hand-in case.

#### architecture-lane.test.ts (3)

| Exact title | Assessment |
|---|---|
| this repository declares the architecture lane beside its own blueprint | Covered: moved whole to `U/lane-gate-coverage.test.ts`, `this repository declares the architecture lane beside its own blueprint`. |
| a handed in draft takes the lane's stages in turn and lands its report | Kept: live four-stage prompts, handoffs and landed report. |
| a failing factory-wide check stops the landing | Covered: selection and reuse in `R/lanes-01-13.test.ts`, `lanes-08 an order in a named lane passes every shared check and the lane's own, and no sibling's` and `lanes-09 a second merge of a commit reuses the passes of shared checks, and runs each of the lane's own again`; failure and unchanged target in `R/landing-01-15.test.ts`, `landing-08: a merge that a check stops is an event for the foreman, until the failures are used up`; settled blocking in `R/orders-31-45.test.ts`, `orders-34 an open order with nothing under way that has a failed merge as its newest event is blocked with the reason`. |

#### integration-worker.test.ts (4)

| Exact title | Assessment |
|---|---|
| the foreman of a handed in order gives the lane's build tasks to the integration worker | Kept: Hand in and return after changes requested. |
| its checks wait for the line, run only selected files, and prove only the typecheck | Kept: real check processes wait in the line. |
| the role in another lane, an ordinary implementer and a reviewer keep their limits | Gap: orders-15 other named lane; keep all variants pending the follow-ups above. |
| with `integration` at level merge it still waits, and the merge runs the whole check | Covered: line turn in `R/landing-16-30.test.ts` `landing-22 with layered checks, only a full check takes a turn, and an implementer's integration at any level`; selected files and station proof in `R/orders-01-15.test.ts` `orders-15: the integration worker gets the integration files instead, and its runs prove nothing`; whole-check landing in `R/orders-16-30.test.ts` `orders-19 passes of every file of a check prove those files, and the merge still runs the whole check` and `R/landing-01-15.test.ts` `landing-11: with layered checks the owner's merge runs all but the full checks, and their changed files` and `landing-11: with layered checks the foreman's merge runs all but the full checks, and their changed files`. Real waiting and `I/layered-merge.test.ts` `an ordinary merge runs all but the full checks, with the lane's additions` remain. |

#### lane-owner-gate.test.ts (16)

| Exact title | Assessment |
|---|---|
| a review that approves shows the owner each pair and the reply, and nothing merges | Covered: evidence paths, coded replies, roster, Needs you and prompt in `U/lane-gate-coverage.test.ts` `an open owner gate shows the exact reply reason in the roster and Needs you`; blocked order and no model in `R/lanes-01-13.test.ts` `lanes-12 a review that opens the owner gate blocks the order with each pair and the exact replies, and asks no model`; merge refusal in `U/lane-gate-coverage.test.ts` `both merge actors wait for the affirmative answer` and `R/lanes-14-25.test.ts` `lanes-14 neither the owner nor the foreman merges after a gate without an answer`. |
| a revision reaches the implementer with the directions, and the old code is refused | Covered: answered-gate event and directions in `U/lane-gate-coverage.test.ts` `an answered owner gate prompts for the build stage and gives the revision directions`; initial build lacks directions and revising worker receives them in `R/lanes-14-25.test.ts` `lanes-17 the directions of a revision are in the brief of the worker who revises, and not in the reviewer's`; old reply refusal in `R/lanes-01-13.test.ts` `lanes-13 any other reply is refused, tells the exact ones, and changes nothing` and `lanes-13 once a gate is answered, no code of the order is taken again`. |
| an approval lands the order only after every check passes | Covered: `R/lanes-14-25.test.ts` `lanes-16 an approved change lands only after every declared check has passed on it`; automatic merge in `R/landing-16-30.test.ts` `landing-23 a finished landing order, or an approval at the owner gate, starts the merge only with policy auto`; failure and unchanged target in `R/landing-01-15.test.ts` `landing-08: a merge that a check stops is an event for the foreman, until the failures are used up` and `landing-08: a check blocks an order that has no foreman`. Real Studio failure and retry remain. |
| under a manual policy an approval leaves the owner's merge, which names the commit | Gap: manual stop action and current branch head, landing-23/lanes-16. |
| changed evidence, mockup or commits stop the landing, and a clean rebase does not | Kept: real Git rebases; all mixed variants remain. |
| a hold set after the approval defers the merge | Kept: hold, release and automatic merge after approval. |
| a lane without an owner gate lands as before | Covered: no gate code and foreman routing in `R/lanes-01-13.test.ts` `lanes-12 a review that opens no owner gate goes to the foreman`; checks in `lanes-08 an order in a named lane passes every shared check and the lane's own, and no sibling's`; merge policy in `R/landing-16-30.test.ts` `landing-23 a finished order waits for the owner's merge with policy manual, and the foreman starts it with auto`. The real two-lane flow remains. |
| a feature draft in the gated lane becomes separate orders | Covered: `R/lanes-14-25.test.ts` `lanes-18 in a gated lane each slice of a feature is an order of its own, on no feature branch`, including all three feature-table zero counts. |
| both merge actors wait for the affirmative answer | Covered: moved whole to `U/lane-gate-coverage.test.ts`, `both merge actors wait for the affirmative answer`. |
| anything but a valid reply is refused and writes nothing | Covered: moved whole to `U/lane-gate-coverage.test.ts`, `anything but a valid reply is refused and writes nothing`. |
| a revision's answer is no request for another reading, and does not permit a merge | Covered: moved whole to `U/lane-gate-coverage.test.ts`, `a revision's answer is no request for another reading, and does not permit a merge`. |
| no other way of going on permits a merge | Covered: moved whole to `U/lane-gate-coverage.test.ts`, `no other way of going on permits a merge`. |
| a later attempt or review voids the approval | Covered: moved whole to `U/lane-gate-coverage.test.ts`, `a later attempt or review voids the approval`. |
| one order's code does nothing for another, and an order without a gate is as before | Covered: moved whole to `U/lane-gate-coverage.test.ts`, `one order's code does nothing for another, and an order without a gate is as before`. |
| the digest covers the manifest, each screenshot and each mockup, all inside their roots | Covered: moved whole to `U/lane-gate-coverage.test.ts`, `the digest covers the manifest, each screenshot and each mockup, all inside their roots`. |
| the gate is read from the review stage, and its reason tells the exact reply | Covered: moved whole to `U/lane-gate-coverage.test.ts`, `the gate is read from the review stage, and its reason tells the exact reply`. |

#### lanes.test.ts (1)

| Exact title | Assessment |
|---|---|
| a request of each lane waits for the owner, and lands by its lane's route and gate | Kept: required two-lane request-to-landing whole flow. |

#### studio-layout-lane.test.ts (8)

| Exact title | Assessment |
|---|---|
| a lane's own check sees its own order's evidence, at the station and at the landing | Gap: lanes-10; this proving integration case lands two distinct orders in one factory and observes each exact evidence path and plan state in real checks. `R/lanes-01-13.test.ts` `lanes-10 at a landing only the lane's own checks see the order's evidence directory and plan` uses separate fixtures and does not prove the same-factory boundary. |
| an order without a lane sees neither variable | Gap: lanes-10; this proving integration case advances main after station and observes both inherited variables stripped from the real shared check at the rebased landing. `R/lanes-01-13.test.ts` `lanes-10 no check of an order in no lane sees them` does not exercise that rebase. |
| evidence removed after a pass on the same commit fails the next run, and other passes are reused | Kept: real process reads evidence outside the commit and both variables, including the exact populated planner result path at station and landing. |
| a stage's brief names the evidence directory | Gap: exact brief line and order-specific path; nearest lanes-10. |
| a sibling lane's changed check sees neither variable | Kept: committed sibling check change and real execution. |
| this repository declares its lanes beside its own blueprint | Covered: repository assertions moved to `U/lane-gate-coverage.test.ts`, `this repository declares its lanes beside its own blueprint`; fixture route parity remains in `I/studio-layout-lane.test.ts`, `the lane runs from a hand-in to the owner's look, and lands only what the owner approved`. |
| an attempt after a failed landing needs a new review and a new look | Kept: failed landing, uncommitted fix, fresh review and gate. |
| the lane runs from a hand-in to the owner's look, and lands only what the owner approved | Kept: Hand in, revision, stale-code refusal with current replies on CLI stderr and proofs on the landed commit. |

## lane-intake.test.ts

`packages/cli/test/unit/lane-intake-coverage.test.ts` directly covers the complete ordered lane-choice diagnostics, null request and order lanes for omitted and explicit null inputs, open and blocked affected-order selection, and both grounding refusals. Each retained gap below identifies the missing equivalence.

| Exact expanded title | Verdict and evidence or gap |
|---|---|
| a clean owner draft waits, and accepting it uses the proposed lane | Covered: orders-26 tests owner drafts waiting with lanes; lanes-03 checks proposed lane on request and orders. |
| the owner's lane decides the route, and is on the request and every order | Gap: one-order feature lane persistence, lanes-03; orders-31 is adjacent. |
| an unknown lane, a missing one or a stale revision makes no order | Covered: lanes-01 tests missing and unknown lane refusals and unchanged rows; orders-47 tests stale revision and unchanged records; `unit/lane-intake-coverage.test.ts` checks complete diagnostics. |
| a repeated key with another lane prints the first result and changes nothing | Kept, needs a process or a tool: real CLI key and lane arguments, identical stdout, unchanged records and wake count; orders-02 covers identical replay. |
| order and a new start need a declared lane, and list the choices | Gap: omitted and unknown lane arguments through both CLI entry points and their diagnostics, lanes-01; process-free resolver and rules tests do not prove CLI argument forwarding. |
| an adaptation of a home with lanes asks for none and has none | Covered: lanes-01 queries the actual `home_patches` row alongside the null order lane. |
| without lanes a clean owner draft is still handed in by itself | Covered: orders-26 tests automatic owner Hand in and its wake; lanes-01 and `unit/lane-intake-coverage.test.ts` cover null order and request lanes. |
| with lanes, Hand in makes one order of a lane definition, in no lane | Gap: lane-definition-specific keyed and unkeyed replay with declared lanes; nearest lanes-01, lanes-24, orders-02 and orders-25; the record unit test covers null lanes. |
| without lanes, Hand in makes one order of a lane definition, in no lane | Gap: lane-definition Hand in and replay without declared lanes; nearest lanes-01, lanes-24, orders-02, orders-25 and orders-26; the record unit test covers null lanes. |
| a lane definition takes no --lane, and adds no lane that was declared meanwhile | Gap: the CLI must reject a structured lane-definition Hand in with `--lane docs` without creating an order; lanes-24 checks the direct hand-in refusal but not CLI argument handling. The case also retains the newly declared lane refusal. |
| a new order in a lane refuses its removal once, and the refreshed draft is handed in | Gap: blocked late order through refusal, refreshed draft and retry, lanes-24; the rules test uses an open late order. |
| a written lane loads, and waits for the owner's merge | Kept, whole flow: Hand in through owner merge with real Git, wt and hc; landing-41 and lanes-25. |
| an invalid lane fails the attempt with its diagnostic | Gap: nested diagnostic propagated from final attempt, lanes-25; `unit/write-lane-examples.test.ts` checks nested loader paths but lanes-25 exercises a different invalid definition. |
| with a home, the order gives a patch and leaves the approved home as it is | Kept, needs a process or a tool: real Git patch and untouched approved home; nearest landing-29. |
| an added lane that the owner did not name is asked about, and then previewed | Gap: lane-name answer followed by a drafted lane preview in the same curator flow; nearest lanes-23 and orders-28, with answer grounding in `rules/draft.test.ts` and preview fields in `unit/lane-authoring.test.ts`. |
| a lane definition is never handed in by itself, and an external one waits too | Gap: owner lane-definition run waiting with and without lanes and external lane-definition waiting; nearest orders-26 tests the automatic guard but not all three curator-run variants. |
| a removal lists the real open and blocked orders, not those of the model | Gap: curator passes a real blocked order into the stored draft and removal outcome in place of invented rows, lanes-23; separate selection and preview tests do not prove that handoff. |
| an unknown role and a check that is factory-wide already are refused | Gap: both grounding diagnostics propagated to the failed request reason; nearest lanes-23; `unit/lane-intake-coverage.test.ts` checks each grounding refusal. |
| with a home, the curator is told the definition of the approved commit | Kept, needs a process or a tool: real Git read of the approved commit; nearest lanes-23. |
| an ordinary draft still needs a lane in a factory with lanes | Gap: missing-lane grounding diagnostic propagated to the failed request reason, lanes-01 checks grounding but not that failure path. |

## lane-execution.test.ts

| Exact expanded title | Verdict and evidence or gap |
|---|---|
| each lane's foreman sees only its own stages, roles and checks | Gap: `unit/lane-intake-coverage.test.ts` covers complete prompt formatting; lanes-05 checks both lane contexts and one lane's foreign-role refusal and persisted stage checks, while orders-39 checks accepted entry and later tasks. Neither establishes both lanes' exact refusal and accepted task/check rows with equal strength; 317 corroborates a different shared-role flow. |
| a start takes only the lane's roles, and a new one needs a lane | Gap: unknown role refusal and no attempt, none; nearest lanes-05. Removed variants: lanes-02 checks mismatch and unchanged rows; lanes-01 checks missing and unknown lane refusals and unchanged rows, with complete diagnostics in `unit/lane-intake-coverage.test.ts`. |
| a direct start gives a shared role the checks of the order's lane | Kept, needs a process or a tool: real CLI docs and hotfix starts persist each helper task's checks and launch commands, lanes-02, lanes-04 and orders-41. Both variants remain. |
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
| a structured lane definition is still handed in without a lane | Gap: successful structured lane-definition Hand in with the shipped line-assembly lane present, nearest lanes-01 and lanes-24; neither tests that configuration. |
| with a home, Hand in makes a reviewed patch, which is offered after its review | Kept, whole flow: Hand in through reviewed home-patch offer; none. |
| a lane that only has the name takes work as any other | Gap: ordinary routing and work for a name-only lane, none; a predicate alone does not prove the flow. |

## line-assembly-home-review.test.ts

| Exact expanded title | Verdict and evidence or gap |
|---|---|
| only the approval of the newest patch offers it, and findings lead to a fix | Kept, whole flow: patch, review, fix, second review and offer; none. |
| a copy that changed before the review stops it, and nothing is offered | Kept, needs a process or a tool: real Git tree comparison at review start; none. |
| a copy that changed during the review stops it, and nothing is offered | Kept, needs a process or a tool: real Git tree comparison at review completion; none. |
| a change outside .factory/ fails the implementer and names the path | Kept, needs a process or a tool: actual patch and out-of-scope implementer diagnostic; none. |
| home approve applies exactly the reviewed tree, and no other or stale patch | Kept, needs a process or a tool: real Git reviewed-tree approval, tampering refusal and stale patch, landing-31. Two orders create distinct patches on the same approved base independently of the first case. |
