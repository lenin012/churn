# Merge integration coverage inventory

This inventory describes the registrations in parent revision `3221b24ff547b5a216c3faae5fbd6834ed797941` and their final dispositions. Paths and original line numbers identify that tree.

Outcomes: **Covered (removed)** means the case or variant was removed after its surviving proofs were checked. **Kept, needs a process or a tool** preserves a real boundary. **Kept, whole flow** preserves a distinct end-to-end sequence. **Gap (kept)** identifies behavior requiring a direct proof before pruning. The notation `L`, `N`, `O`, and `R` refers respectively to landing, lanes, orders, and retries rules in `packages/cli/test/rules/`; IDs are catalogue IDs. Uncatalogued means no specific catalogue ID has been established for that assertion.

The assessment found opportunities in all six suites, but no suite is presently eligible for wholesale removal. It also identified conditional unit proofs and several missing direct rules. The proposed decisions in ADRs 0048, 0084, 0085, and 0094 govern the gate: worker checks and merge proofs have different scopes, ordinary layered merges omit full checks except changed `runFiles` files, periodic full runs remain independent, and proofs identify the exact commit. This inventory proposes no change to those decisions.

## Registration and baseline

The historical baseline is commit `7932b5c70e394736ccee20d25c5f0f07dfa984a5`, release `7932b5c70e394736ccee20d25c5f0f07dfa984a5-3e28281f`, external historical input `~/.local/state/churn/releases/7932b5c70e394736ccee20d25c5f0f07dfa984a5-3e28281f/logs/integration.log`. All 83 parent registered titles match the baseline. The request's 976 seconds is unexplained; the five suites excluding conflict sum to 968.096 seconds. No current timing was collected. Provenance and the prior merge recommendation are in [the earlier assessment](prune-cli-integration-tests.md).

| Suite | Baseline registrations | Parent | After | Removed nested variants | Historical case-seconds | Estimated savings in summed case-seconds |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| merge | 11 | 11 | 6 | 0 | 102.655 | 43.920 |
| merge-2 | 13 | 13 | 12 | 0 | 175.102 | 14.372 |
| merge-3 | 20 | 20 | 20 | 0 | 267.913 | 0 |
| merge-candidate-checks | 15 | 15 | 15 | 0 | 205.543 | 0 |
| layered-merge | 13 | 13 | 9 | 1 | 216.884 | 66.634 |
| conflict | 11 | 11 | 11 | 0 | 92.278 | 0 |
| Total | 83 | 83 | 73 | 1 | 1,060.375 | 124.927 |

The planner's displayed suite figures sum to 1,060.375, not its reported 1,060.374: rounding each suite before adding loses precision. The unrounded historical total is reported as 1,060.374. The baseline and parent registrations match; retained cases exceed the planner's proposed counts because their audits found missing assertions or real boundaries. No suite was deleted. Only fully removed registrations earn savings; the untimed nested `foreman` variant earns zero because its registration survives. Separately registered variants have their own times. These are estimated savings in summed case-seconds, not measured wall time. Sum milliseconds before rounding:

| Suite | Removed titles in ledger order and their logged milliseconds |
| --- | --- |
| merge | moved target 9560.666750; target moves while checks run 12941.771542; uncommitted changes 6067.100500; unresolved conflict 7619.958292; policy manual 7730.617208 |
| merge-2 | without a declared check 14372.035250 |
| merge-3 | none |
| layered-merge | task or earlier failure 11832.563917; station proof 15017.354500; turned-on 19678.577292; one-level 20105.969834 |

The abbreviated titles above refer to the exact original titles in the rows below; the generated switch variants are separately registered titles.

## Ranked findings

1. Layered merge removes four registrations, saving an estimated 66.634 summed case-seconds; the untimed foreman variant is also removed. Real selection with no eligible changed file remains.
2. Merge removes five registrations, saving an estimated 43.920 summed case-seconds. Fresh owner cleanup remains through completion.
3. Merge-2 removes one registration, saving an estimated 14.372 summed case-seconds. Admission after landing, the protected roster state and persisted landed proofs remain.
4. Merge-3 retains both real restart cases. Candidate checks and conflict retain their registrations; their gaps and real boundaries need further direct evidence before pruning.
5. The lane combinations and missing-lane remedy below need direct coverage; the requests are not submitted.

Rows are not registration counts: `void`, `buried`, `ordinary`, and the all-full safeguard each split one registration; `no-role`, `taken-name`, and each switch/level variant are separate registrations. Each row below names a case by its exact title or its uniquely named variant within the file heading. Gap rows identify the original proving case themselves.

## `packages/cli/test/integration/merge.test.ts`

| Original case | Outcome | Evidence or distinctive behavior |
| --- | --- | --- |
| a passed order lands as the branch's own commits, and the worktree and branch go | Kept, whole flow | Owner merge reuses worker proof, lands both exact commits, removes real branch and worktree, updates roster and refuses a repeat. |
| a moved target is rebased onto, and the new head is proved and lands | Covered (removed) | `packages/cli/test/rules/landing-01-15.test.ts`, “landing-04: the commit that lands is the rebased one that the checks ran on”: new head, check commit, landed commit and parent equal to old target. Real Git: `packages/wt/test/integration/wt.test.ts`, “rebase reports unchanged, then rebased”; `packages/cli/test/integration/merge-candidate-checks.test.ts`, “a target that moves under the gate is proved again from the start” asserts the real landed head and proof. |
| a target that moves while the checks run is rebased onto again | Covered (removed) | `packages/cli/test/rules/landing-01-15.test.ts`, “landing-05: a target that moves during the checks is rebased onto and proved again”: two rebases and checks on first and landed heads. Real boundary: `packages/cli/test/integration/merge-candidate-checks.test.ts`, “a target that moves under the gate is proved again from the start” checks both command sequences and landed proofs. |
| a check that fails after the rebase blocks the order, and the target stays | Gap (kept) | L08 does not assert failed proof identity and reason after a rebase; `packages/cli/test/integration/merge-candidate-checks.test.ts`, “the owner's merge runs every command of the candidate, whatever passed before” checks the failure reason and unchanged target without a rebase. Add a direct L08 proof of the rebased failure and its recorded failed proof before pruning this original. |
| a rebase conflict blocks the order with the files | Gap (kept) | L08; direct test lacks exact `conflict with main in clash` diagnostic and unchanged heads. |
| a worktree with uncommitted changes blocks the order | Covered (removed) | `packages/cli/test/rules/landing-01-15.test.ts`, “landing-07: a worktree that is dirty does not land, and nothing is done to it” asserts reason, unchanged target and head, no rebase or checks. Real boundary: `packages/cli/test/integration/owner-action.test.ts`, “a dirty worktree is to be fixed, by the command of whoever asked” checks the exact path diagnostic for both actors. |
| a branch whose head is an unresolved conflict is not merged | Covered (removed) | `packages/cli/test/rules/landing-01-15.test.ts`, “landing-07: a worktree that is unresolved does not land, and nothing is done to it” checks unchanged target and head, no rebase or checks. Real boundaries: `packages/cli/test/integration/owner-action.test.ts`, “an unresolved conflict is to be fixed” asserts the exact reason; `packages/wt/test/integration/wt.test.ts`, “leaveConflict puts the branch on the target as one unsigned commit that holds the markers” verifies the real conflict state. |
| churn merge refuses an order that is not ready | Gap (kept) | L01 covers task-state eligibility, and `packages/cli/test/rules/orders-16-30.test.ts`, “orders-23 a failed task that the owner retires stays failed, counts as settled and never runs again” asserts the failed-task text. `packages/cli/test/integration/merge-3.test.ts`, “the owner's merge is on the roster as the owner's, and a second one is refused” proves a real CLI refusal, but does not cover the absent, running, failed and no-task CLI sequence. Add direct assertions for the remaining refusal texts and a surviving CLI boundary before pruning. |
| churn merge finishes the removal for an order already marked merged | Kept, needs a process or a tool | A fresh owner CLI invocation completes real branch and worktree cleanup without reconciliation. |
| churn merge killed after the fast-forward ends merged when run again | Kept, needs a process or a tool | Real interruption after fast-forward, open record, retry and cleanup. |
| with policy manual the foreman is given no merge tool | Covered (removed) | `packages/cli/test/rules/orders-31-45.test.ts`, “orders-32 the foreman has a merge tool with the merge policy auto, and none with manual” asserts the exact three tools in model context and extension; `packages/cli/test/rules/landing-16-30.test.ts`, “landing-23 a finished order waits for the owner's merge with policy manual, and the foreman starts it with auto” asserts no merge starts and target stays. Tool boundary: `packages/cli/test/integration/tools.test.ts`, “merge exists only when the policy lets the foreman merge, and says why it refuses” asserts tool availability and refusals. |

## `packages/cli/test/integration/merge-2.test.ts`

| Original case | Outcome | Evidence or distinctive behavior |
| --- | --- | --- |
| with policy auto an order goes from churn order to merged with no other command | Kept, whole flow | Automatic standalone foreman merge from hand-in through landing and cleanup. |
| two orders of one repository merged at once both land, one after the other | Kept, needs a process or a tool | Concurrent real merges assert the second is admitted only after the first lands. |
| protectedChanges finds changed, deleted, and nested files | Kept, needs a process or a tool | Real Git matching of changed, deleted and nested paths. |
| the foreman's merge of a protected path blocks the order, and the owner's lands it | Kept, whole flow | A real protected-path refusal exposes mergeable true and merge null on the roster before the owner lands it. |
| a check that fails the merge goes to the foreman, whose worker is told the log | Gap (kept) | L08 and uncatalogued prompt/roster routing: failure event and timestamp, check name, worker brief and log, terminal ends, then blocked. |
| a conflict goes to the foreman with the files, and a foreman that does nothing leaves the order blocked | Gap (kept) | O34; conflict files and prompt, no-action block and null roster failure need direct proof. |
| with policy auto a conflict goes back to a worker, and the order ends merged | Kept, whole flow | Conflict event, repair brief, second worker and resolution commit over moved target, then landing. |
| an order whose tasks name no check is proved by every declared check | Kept, whole flow | The foreman lands with both declared checks' passing proof rows on the exact landed commit. |
| a check that failed for an order is required of it from then on | Gap (kept) | L15: `packages/cli/test/rules/landing-01-15.test.ts`, “landing-15: the foreman's merge runs a check that failed once too” seeds a prior failed proof, but does not prove the original case's two real failures and intervening repair. Add direct failure-to-retry coverage before cutting this original case. |
| without a declared check, an unchecked order is left for the owner to merge | Covered (removed) | `packages/cli/test/rules/landing-01-15.test.ts`, “landing-14: only the owner lands an order that no check can prove: a factory without checks” asserts refusal, unchanged target, owner action, no commands and owner landing. Real boundary: `packages/cli/test/integration/owner-action.test.ts`, “a block for want of any check is the owner's merge, with no path, and can be sent back” asserts the exact refusal and visible owner action. |
| an order with nothing to land is merged without a check — `void` | Gap (kept) | L25, uncatalogued foreman no-op with extra check: no commands, merged state and cleanup. |
| same registration — `void-bare` | Gap (kept) | L25, uncatalogued foreman no-op without declarations: no commands, merged state and cleanup. |
| same registration — `void-full` | Gap (kept) | L25: `packages/cli/test/rules/landing-16-30.test.ts`, “landing-25 an empty merge whose review was of an empty change runs no check at a full gate, and the named ones without it” asserts no commands, unchanged target and merged state, but does not establish real branch and worktree cleanup for the foreman's full-gate no-op. Add direct cleanup coverage for this original variant before cutting it. |
| the roster shows a foreman's merge as waiting, then checking, until it ends | Gap (kept) | Uncatalogued roster actor and waiting/checking sequence. |
| a foreman's merge that failed is no longer on the roster | Gap (kept) | Uncatalogued failed-merge roster cleanup: the merge helper in `packages/cli/test/rules/landing-01-15.test.ts` asserts backing row deletion, and `packages/cli/test/integration/lane-landing.test.ts`, “a lane that the current home lacks blocks both merges, and restoring it lets the order land” checks a missing-lane row and visible reason, but neither asserts the visible merge field after a failed check. Add a direct roster assertion for this original case before cutting it. |

## `packages/cli/test/integration/merge-3.test.ts`

| Original case | Outcome | Evidence or distinctive behavior |
| --- | --- | --- |
| a foreman's merge that was killed while it waited is started again | Kept, needs a process or a tool | Real crash and concurrent reconciliation. |
| a foreman's merge that is started again still may not change a protected path | Kept, needs a process or a tool | A real reconciled foreman merge still refuses the protected path. |
| the owner's merge is on the roster as the owner's, and a second one is refused | Kept, needs a process or a tool | Live process, roster actor and second refusal. |
| an owner's merge that was killed while it waited is started again | Kept, needs a process or a tool | Concurrent reconciliations restart the killed owner merge; it lands and reports the owner as asker. |
| a killed merge keeps its row, and watching it starts nothing | Kept, needs a process or a tool | Dead process and passive watcher. |
| a killed merge whose pid another process has got is started again | Kept, needs a process or a tool | Real process identity and reused PID. |
| a merge that dies during its checks is started once more, and then blocks the order | Kept, needs a process or a tool | Two deaths during checks and exhausted restart. |
| a killed merge of a merged order is started once more to remove the branch — `buried` | Kept, needs a process or a tool | Real restart after landing removes branch and worktree. |
| same registration — `entombed` | Kept, needs a process or a tool | `packages/cli/test/rules/retries-13-23.test.ts`, “retries-13: the later death of a merge that has landed its order does not block it” proves the merged state after an exhausted restart, but not the real aftermath: this variant checks no process starts, the merge row disappears, and branch and worktree remain. The registration remains, so no registration is removed for either variant. |
| of two churn merge at once for one order, only one is accepted | Kept, needs a process or a tool | Concurrent processes and exclusive acceptance. |
| the foreman is refused a merge during the owner's merge | Kept, needs a process or a tool | Live foreman wake and owner merge overlap. |
| a reply during the owner's merge is warned of, and reported unread once it lands | Kept, needs a process or a tool | Real lock, warning and unread roster after landing. |
| a reply during the foreman's merge is warned of, and reported unread once it lands | Gap (kept) | Uncatalogued reply lock/roster behavior: warning during merge then unread after landing; compare actor and prompt suppression. |
| a reply during a merge that fails is read by the foreman | Kept, needs a process or a tool | Reply while locked, failed merge, lock release and foreman wake. |
| a reply that was read before the merge is not reported unread | Gap (kept) | Uncatalogued settled reply and roster behavior: read first, then merge, no unread marker. |
| a full gate takes no worker proof, keeps the target on a failed suite, and reuses its own passes | Gap (kept) | L13's “a check with runFiles makes a merge prove every check itself, whatever a worker passed” checks ordered commit identity and reuse, but does not directly assert the unchanged target on that failure; the original proves that combined aftermath with real commands. `packages/cli/test/integration/layered-merge.test.ts`, “a repeated merge of a commit runs only the files that it has no proof of” proves real file-proof reuse. |
| a full gate runs every declared check for an owner's order that names none | Gap (kept) | L13 exercises a worker naming a check, while L42 checks a layered gate. Neither directly proves this original's no-named-check full gate and ordered commands on the landed commit. |
| a full gate runs every declared check for a foreman's order that names none | Gap (kept) | L15's “the foreman's merge proves an order that names no check by every check” covers a non-full gate; L42 covers a layered gate. This original proves the full-gate foreman flow and ordered commands on the landed commit. |
| a full gate runs no check when nothing lands | Gap (kept) | `packages/cli/test/rules/landing-16-30.test.ts`, “landing-25 an empty merge whose review was of an empty change runs no check at a full gate, and the named ones without it” asserts no checks and landing at the initial commit. This original additionally proves the real no-op after the target moves, with the target unchanged and no commands. |
| the full checks of two orders of one repository do not interleave | Kept, needs a process or a tool | Real concurrent checks serialize. |
| a full suite that fails the merge reaches the foreman's repair brief | Kept, whole flow | Failed full suite routes its log and check identity into a repair worker's brief. |

## `packages/cli/test/integration/merge-candidate-checks.test.ts`

| Original case | Outcome | Evidence or distinctive behavior |
| --- | --- | --- |
| the foreman leaves a change of checks to the owner, though .factory is not protected | Kept, needs a process or a tool | Real candidate diff and handoff; supplies next case's order. |
| the owner's merge runs every command of the candidate, whatever passed before | Kept, needs a process or a tool | Real command execution, failure, log and reason. |
| a failing runFiles command blocks, and it runs on the first eligible file | Gap (kept) | L10 lacks direct `runFiles` selection and failure proof. |
| a runFiles with no file to run blocks before any command | Gap (kept) | L10, uncatalogued no eligible file refusal. |
| an invalid candidate is named, and runs nothing | Gap (kept) | L10, uncatalogued invalid candidate refusal and no commands. |
| a target that moves under the gate is proved again from the start | Kept, needs a process or a tool | Real target movement and repeated candidate gate. |
| a removed check still runs as the target declares it | Kept, needs a process or a tool | Real declaration diff and target command. |
| a reorder runs every check again in the new order | Gap (kept) | L10; pure reorder detection needs a direct proof alongside execution order. |
| unchanged declarations run the target's checks | Gap (kept) | L13, uncatalogued unchanged-declaration provenance: `packages/cli/test/rules/landing-01-15.test.ts`, “landing-13: a check with workerDefault: false makes a merge prove every check itself, whatever a worker passed” runs checks on the head but does not distinguish target commands or assert absence of the owner-only handoff. This original asserts both. |
| a slice's changed checks are proved when the whole feature lands on main | Kept, whole flow | Slice change is proved at whole-feature landing on main. |
| a lane edit with no-role lands for no one | Gap (kept) | Uncatalogued invalid lane merge refusal: both foreman and owner blocked, target unchanged, no commands. |
| a lane edit with a lane check with a factory-wide name lands for no one | Gap (kept) | lanes-04, uncatalogued merge refusal: `packages/cli/test/rules/lanes-01-13.test.ts`, “lanes-04 a definition whose lane has a check with the name of a shared one is refused” proves the diagnostic; this original additionally proves both actors block, the target stays and no command runs. The surviving no-role case exercises the shared refusal path with a different invalid definition, not this diagnostic's integration. |
| a check at a merge sees only the variables that it names | Gap (kept) | orders-49, uncatalogued candidate `inheritEnv`: `packages/cli/test/rules/orders-46-59.test.ts`, “orders-49 the same check at a merge, which no worker asked for, gets the names that it declares” observes the merge environment, and `packages/cli/test/integration/check.test.ts`, “a check sees a variable only when it names it itself” exercises subprocess filtering. Neither proves the candidate command's own `inheritEnv` at a real merge; this original does. |
| a title alone makes no order a lane edit | Gap (kept) | landing-41, uncatalogued title-only distinction: `packages/cli/test/rules/landing-31-43.test.ts`, “landing-41 the draft that was handed in makes it such an order, and not the change” lands a lane change without a draft, but does not set a misleading title. This original does. |
| the foreman leaves a lane edit to the owner, whose merge runs the checks and lands it | Kept, whole flow | Actual lane edit, foreman handoff, owner gate and landing; remains last. |

## `packages/cli/test/integration/layered-merge.test.ts`

| Original case | Outcome | Evidence or distinctive behavior |
| --- | --- | --- |
| a landed enabled order is not reported as lacking a full check | Gap (kept) | Uncatalogued landed-order delegated report and file-check identity. |
| an ordinary merge runs all but the full checks, with the lane's additions — `ordinary` | Kept, whole flow | Owner lands reviewed lane order with exact non-full checks and lane additions. |
| same registration — `foreman` | Covered (removed) | `packages/cli/test/rules/lanes-01-13.test.ts`, “lanes-08 layered checks leave out level full, but for the files of runFiles that the landing changes” lands via foreman with the shared unit and lane links checks and omits full checks when no file matches. Real boundary: this suite's “an ordinary merge runs all but the full checks, with the lane's additions” retains the owner and exact commands. This nested variant has no individual logged time. |
| a task or an earlier failure does not bring a full check back | Covered (removed) | `packages/cli/test/rules/lanes-01-13.test.ts`, “lanes-08 layered checks leave out level full, but for the files of runFiles that the landing changes” names whole in the task and still omits it; `packages/cli/test/rules/landing-01-15.test.ts`, “landing-15: the foreman's merge leaves out a full check that failed” seeds a prior failure and asserts exact checks on the landed commit. Real commands and lane additions remain in this suite's “an ordinary merge runs all but the full checks, with the lane's additions”. |
| a station proof of one file does not replace the whole check | Covered (removed) | `packages/cli/test/rules/orders-16-30.test.ts`, “orders-19 passes of every file of a check prove those files, and the merge still runs the whole check” asserts station file proofs, no whole proof, and a whole merge check; `packages/cli/test/unit/landing-proof-identity.test.ts`, “merge proof reuse requires the candidate, home, command and whole passing merge proof” rejects a file proof for the whole. Real commands remain in this suite's “an ordinary merge runs all but the full checks, with the lane's additions”. |
| without the switch every check runs | Gap (kept) | L15, uncatalogued ordinary merge with full level and switch off. |
| a changed file of a full check runs before landing, and a failing one stops it | Kept, needs a process or a tool | Real Git selection and `runFiles`: failure and unchanged target, fix and retry, per-file proofs. |
| a changed file that the command cannot take literally stops the merge before any check | Gap (kept) | L11/ADR 0094, uncatalogued literal filename refusal at merge. |
| a repeated merge of a commit runs only the files that it has no proof of | Gap (kept) | L11/ADR 0094: first failure, remove one proof, retry runs only missing file and lands. |
| an ordinary merge with no changed file of a full check runs nothing more | Kept, needs a process or a tool | Real Git has an eligible file, but none changed; the foreman lands without invoking runFiles. |
| with every check full, a merge needs a changed file to prove it — `unproved` | Gap (kept) | landing-14: `packages/cli/test/rules/landing-01-15.test.ts`, “landing-14: only the owner lands an order that no check can prove: layered checks that are all full, with no changed file” proves refusal and owner gate; this original retains the real all-full setup paired with its proved branch. |
| same registration — `proved` | Gap (kept) | landing-14: `packages/cli/test/rules/landing-01-15.test.ts`, “landing-14: a changed file of a full check is proof enough for the foreman” asserts one selected file and landing, but the real full-check case in this suite runs two files alongside non-full checks. This original proves real invocation of exactly one selected file when every check is full. |
| a change of the switch or of a level needs the owner's merge of every check: turned-on | Covered (removed) | `packages/cli/test/rules/landing-01-15.test.ts`, “landing-12: a change that turns the switch on lands only by the owner's merge, with the full checks too” asserts foreman refusal and no commands, owner failure with target unchanged, every declared check on retry and landing. Real declaration gate and failure/retry survive in this suite's corresponding `turned-off` case. |
| a change of the switch or of a level needs the owner's merge of every check: turned-off | Kept, needs a process or a tool | Real gate loosening: foreman blocked, owner fails integration, target unchanged, all checks run. |
| a change of the switch or of a level needs the owner's merge of every check: one-level | Covered (removed) | `packages/cli/test/rules/landing-01-15.test.ts`, “landing-12: a change that moves a check to another level lands only by the owner's merge, with the full checks too” asserts the unit declaration reason, foreman refusal, no commands, owner failure with unchanged target, every check on retry and landing. Real declaration gate and failure/retry survive in this suite's corresponding `turned-off` case. |

## `packages/cli/test/integration/conflict.test.ts`

| Original case | Outcome | Evidence or distinctive behavior |
| --- | --- | --- |
| a second attempt starts on the target that moved, and its base is the rebased head | Kept, needs a process or a tool | Real moved base and recorded rebased head. |
| a role without checks is not rebased | Gap (kept) | retries-16, uncatalogued recorded base: `packages/cli/test/rules/retries-13-23.test.ts`, “retries-16: a task that proves nothing is not rebased” asserts no moves, but does not assert the attempt's recorded base. This original proves the recorded base and real branch head stay at the old commit after main moves. |
| a conflict reaches the brief, and the worker's resolution is the one commit over the target | Kept, whole flow | Real conflict, worker brief and single resolution commit over target. |
| a worker resolves a change against a deletion by deleting with `churn rm` | Kept, needs a process or a tool | Real change-against-deletion and tool. |
| a worker that leaves the markers fails, and the event names the file | Gap (kept) | orders-12, uncatalogued exact marker error in the event: `packages/cli/test/rules/orders-01-15.test.ts`, “orders-12: an attempt whose work cannot be committed does not pass, whatever it reported” asserts failure; `packages/wt/test/integration/wt.test.ts`, “commit refuses a marker that is left, and names the file” asserts the exact driver error and unchanged head; `packages/cli/test/integration/proofs.test.ts`, “a commit that git refuses fails the task and says why” asserts a different Git error reaches the event. This original proves the exact marker error reaches the event and the head remains at the recorded base. |
| after no report on a conflict the next brief has the section again, and the edits stay | Gap (kept) | retries-16, uncatalogued no-report retry and surviving edits: `packages/cli/test/rules/retries-13-23.test.ts`, “retries-16: a conflict of the rebase stays in the worktree, for this worker and the next” asserts both briefs list conflict files and no second rebase after a failed report. `packages/wt/test/integration/wt.test.ts`, “leaveConflict puts the branch on the target as one unsigned commit that holds the markers” proves real conflict creation. This original additionally proves a no-report retry preserves the recorded base and local edit after the target moves. |
| a dirty worktree with a moved target still starts, and is not rebased | Gap (kept) | retries-16, uncatalogued recorded base and preserved edit: `packages/cli/test/rules/retries-13-23.test.ts`, “retries-16: a dirty worktree, or one that holds a conflict, is not rebased” asserts no moves and launch. This original proves the recorded base stays at the old head and the real local edit survives a moved target. |
| a worker deletes a tracked file and an untracked one with `churn rm` | Gap (kept) | orders-22, uncatalogued worker command and real Git deletion: `packages/cli/test/rules/orders-16-30.test.ts`, “orders-22 `churn rm` deletes the one file that it names, tracked or not, and a link without its target” directly deletes both kinds. This suite's “a worker resolves a change against a deletion by deleting with `churn rm`” proves a real tracked conflict deletion, but not the untracked worker command. This original proves both through the worker and their absence from the resulting Git tree. |
| the lines of a file that `churn rm` deletes count as changed | Gap (kept) | O22, uncatalogued deleted-line accounting. |
| `churn rm` deletes one file inside the worktree, and refuses everything else | Gap (kept) | O22, uncatalogued root, external dangling link and `..` after linked folder refusals. |
| a rebase past its time limit leaves the attempt not started, and no rebase open | Kept, needs a process or a tool | Real timeout and cleanup; driver coverage alone is insufficient. |

## Out-of-scope lane cases and follow-ups

Step 7 direct proofs in `packages/cli/test/unit/merge-coverage.test.ts` add exact missing-lane action and remedy for listed and absent lanes, pure declaration reorder detection, open versus merged roster replies with unsettled and previously settled input, and check/conflict prompt text with exact open roster cause and timestamp and blocked suppression. The lane roster remedy and recovery remain proved by `packages/cli/test/integration/lane-landing.test.ts`, “a lane that the current home lacks blocks both merges, and restoring it lets the order land”.

The candidate “a reorder runs every check again in the new order” remains: landing-10 runs changed declarations on the landing commit but does not directly prove execution of a pure reorder; “a removed check still runs as the target declares it” supplies a real candidate selection boundary. The uncatalogued reply cases remain: “a reply during the foreman's merge is warned of, and reported unread once it lands” proves real foreman warning and prompt suppression, and “a reply that was read before the merge is not reported unread” proves the foreman actually read the reply before landing. The owner reply and failed reply cases retain their distinct lock boundaries.

The merge-2 cases remain: “a check that fails the merge goes to the foreman, whose worker is told the log” uniquely exercises the real terminal lifecycle and its repair brief's log contents; “a conflict goes to the foreman with the files, and a foreman that does nothing leaves the order blocked” proves the real idle-foreman outcome (orders-34). The auto conflict repair and “a full suite that fails the merge reaches the foreman's repair brief” retain other real routing boundaries; neither proves every assertion of those cases.

These original proofs remain in `packages/cli/test/integration/lane-landing.test.ts` and are not counted above:

- Line 200, “a protected path still needs the owner's merge”: uncatalogued lane combination of landing-09.
- Line 217, “a one-order feature uses its lane's gate”: uncatalogued combination of landing-18 and lanes-08.
- Line 232, “a lane that the current home lacks blocks both merges, and restoring it lets the order land”: uncatalogued lanes-07 remedy wording surfaced in the roster, plus both real merge refusals and recovery after restoration.

**Not submitted — protected paths in lanes:** Add direct rules coverage for a lane order changing a protected path: foreman refusal, unchanged target and checks, owner's gate and successful landing. Retain the real merge boundary.

**Not submitted — one-order feature lane gate:** Add direct rules coverage that a one-order feature uses its own lane's additions and gate, including failure and successful retry, without sibling checks. Retain the whole-flow case.

**Not submitted — remaining gaps:** Add direct assertions for every Gap row above, including exact diagnostics, actor and roster states, retry sequences, candidate selection, proof identity, changed-line accounting and path refusals. The conditional lanes-07 remedy now has a direct unit proof; retain the roster and real recovery case. Audit real boundaries separately before pruning.

The earlier assessment links to `merge.test.ts#L31`, `merge-2.test.ts#L207`, and `merge-3.test.ts#L406`; line numbers moved and the first case was removed. That assessment is outside this step.
