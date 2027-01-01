# Merge integration coverage inventory

This inventory describes parent revision `3221b24ff547b5a216c3faae5fbd6834ed797941`, before any cuts. Paths and line numbers below identify that tree. No case has been removed in this step. Every disposition is provisional: a later worker must verify both direct assertions and surviving real boundaries before deleting anything. In particular, the assessment's proposed cuts are leads, not proof that a cut is safe.

Outcomes: **Covered (removed)** means a later audit has verified and removed the case; none qualify yet. **Kept, needs a process or a tool** preserves a real boundary or an as-yet unaudited candidate for removal. **Kept, whole flow** preserves a distinct end-to-end sequence. **Gap (kept)** identifies behavior requiring a direct proof before pruning. The notation `L`, `N`, `O`, and `R` refers respectively to landing, lanes, orders, and retries rules in `packages/cli/test/rules/`; IDs are catalogue IDs. Uncatalogued means no specific catalogue ID has been established for that assertion.

The assessment found opportunities in all six suites, but no suite is presently eligible for wholesale removal. It also identified conditional unit proofs and several missing direct rules. The proposed decisions in ADRs 0048, 0084, 0085, and 0094 govern the gate: worker checks and merge proofs have different scopes, ordinary layered merges omit full checks except changed `runFiles` files, periodic full runs remain independent, and proofs identify the exact commit. This inventory proposes no change to those decisions.

## Registration and baseline

The historical baseline is commit `7932b5c70e394736ccee20d25c5f0f07dfa984a5`, release `7932b5c70e394736ccee20d25c5f0f07dfa984a5-3e28281f`, `logs/integration.log`. The planner matched all 83 parent registered titles and summed 1,060.374 case-seconds, not elapsed wall time. The request's 976 is unexplained; no current timing was collected. Final savings must count only fully removed registrations, with nested variants contributing no separately timed saving. Provenance and the prior merge recommendation are in [the earlier assessment](prune-cli-integration-tests.md).

| Suite | Parent registrations | Historical case-seconds |
| --- | ---: | ---: |
| merge | 11 | 102.655 |
| merge-2 | 13 | 175.102 |
| merge-3 | 20 | 267.913 |
| merge-candidate-checks | 15 | 205.543 |
| layered-merge | 13 | 216.884 |
| conflict | 11 | 92.278 |
| Total | 83 | 1,060.374 |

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
| churn merge finishes the removal for an order already marked merged | Covered (removed) | `packages/cli/test/rules/landing-01-15.test.ts`, “landing-03: an order has one merge at a time, and a dead one gives way to the next” includes leftover cleanup exclusion; `packages/cli/test/rules/landing-31-43.test.ts`, “landing-32 the branch of a landed order goes, and stays if it has a commit that did not land” checks removal requests. Real boundary: `packages/cli/test/integration/merge-3.test.ts`, “a killed merge of a merged order is started once more to remove the branch” (`buried`) asserts both real worktree and branch disappear after restart. |
| churn merge killed after the fast-forward ends merged when run again | Kept, needs a process or a tool | Real interruption after fast-forward, open record, retry and cleanup. |
| with policy manual the foreman is given no merge tool | Covered (removed) | `packages/cli/test/rules/orders-31-45.test.ts`, “orders-32 the foreman has a merge tool with the merge policy auto, and none with manual” asserts the exact three tools in model context and extension; `packages/cli/test/rules/landing-16-30.test.ts`, “landing-23 a finished order waits for the owner's merge with policy manual, and the foreman starts it with auto” asserts no merge starts and target stays. Tool boundary: `packages/cli/test/integration/tools.test.ts`, “merge exists only when the policy lets the foreman merge, and says why it refuses” asserts tool availability and refusals. |

## `packages/cli/test/integration/merge-2.test.ts`

| Original case | Outcome | Evidence or distinctive behavior |
| --- | --- | --- |
| with policy auto an order goes from churn order to merged with no other command | Kept, whole flow | Automatic standalone foreman merge from hand-in through landing and cleanup. |
| two orders of one repository merged at once both land, one after the other | Covered (removed) | `packages/cli/test/rules/landing-16-30.test.ts`, “landing-20 a merge into the default branch waits for its turn, and has it while its checks run” asserts waiting, unchanged target and exclusive turn; “landing-21 each project has a line of its own, with one turn at a time” asserts the second waits for release. Real boundary: `packages/cli/test/integration/merge-3.test.ts`, “the full checks of two orders of one repository do not interleave” holds the first suite, sees only one admitted, then asserts both merged and both suites in order ending at main. |
| protectedChanges finds changed, deleted, and nested files | Kept, needs a process or a tool | Real Git matching of changed, deleted and nested paths. |
| the foreman's merge of a protected path blocks the order, and the owner's lands it | Covered (removed) | `packages/cli/test/rules/landing-01-15.test.ts`, “landing-09: only the owner's merge lands a change that edits a protected path” asserts refusal, unchanged target, no checks, owner action and subsequent owner landing. Real boundary: `packages/cli/test/integration/lane-landing.test.ts`, “a protected path still needs the owner's merge” asserts the visible reason and owner landing; this suite's “protectedChanges finds changed, deleted, and nested files” exercises real Git matching. |
| a check that fails the merge goes to the foreman, whose worker is told the log | Gap (kept) | L08 and uncatalogued prompt/roster routing: failure event and timestamp, check name, worker brief and log, terminal ends, then blocked. |
| a conflict goes to the foreman with the files, and a foreman that does nothing leaves the order blocked | Gap (kept) | O34; conflict files and prompt, no-action block and null roster failure need direct proof. |
| with policy auto a conflict goes back to a worker, and the order ends merged | Kept, whole flow | Conflict event, repair brief, second worker and resolution commit over moved target, then landing. |
| an order whose tasks name no check is proved by every declared check | Covered (removed) | `packages/cli/test/rules/landing-01-15.test.ts`, “landing-15: the foreman's merge proves an order that names no check by every check” asserts declaration order and exact landing commit. Real boundary: `packages/cli/test/integration/merge-3.test.ts`, “a full gate runs every declared check for a foreman's order that names none” asserts actual commands and merged target. |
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
| a foreman's merge that is started again still may not change a protected path | Covered (removed) | `packages/cli/test/rules/retries-13-23.test.ts`, “retries-13: a dead merge goes behind all that wait, however often it only waited, and once after its turn came” preserves the original asker on restart. `packages/cli/test/rules/landing-01-15.test.ts`, “landing-09: only the owner's merge lands a change that …” blocks the foreman with the protected-path reason and no checks, then lets the owner land. Real restart: this suite's “a foreman's merge that was killed while it waited is started again”; real protected-path refusal: `packages/cli/test/integration/lane-landing.test.ts`, “a protected path still needs the owner's merge”. |
| the owner's merge is on the roster as the owner's, and a second one is refused | Kept, needs a process or a tool | Live process, roster actor and second refusal. |
| an owner's merge that was killed while it waited is started again | Covered (removed) | `packages/cli/test/rules/retries-13-23.test.ts`, “retries-13: a dead merge goes behind all that wait, however often it only waited, and once after its turn came” checks both askers survive restart and the order stays open. This suite's “a foreman's merge that was killed while it waited is started again” exercises the same real `killTwice`: concurrent reconciles start one replacement per death, preserve the roster and eventually land after three waits. |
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
| unchanged declarations run the target's checks | Kept, needs a process or a tool | Candidate L13; verify target command provenance and no handoff. |
| a slice's changed checks are proved when the whole feature lands on main | Kept, whole flow | Slice change is proved at whole-feature landing on main. |
| a lane edit with no-role lands for no one | Gap (kept) | Uncatalogued invalid lane merge refusal: both foreman and owner blocked, target unchanged, no commands. |
| a lane edit with taken-name lands for no one | Kept, needs a process or a tool | Candidate N04 diagnostic; both foreman and owner blocked, target unchanged, no commands. |
| a check at a merge sees only the variables that it names | Kept, needs a process or a tool | Candidate O49; preserve subprocess and candidate `inheritEnv` boundary. |
| a title alone makes no order a lane edit | Kept, needs a process or a tool | Candidate L41; title without lane-edit draft lands. |
| the foreman leaves a lane edit to the owner, whose merge runs the checks and lands it | Kept, whole flow | Actual lane edit, foreman handoff, owner gate and landing; remains last. |

## `packages/cli/test/integration/layered-merge.test.ts`

| Original case | Outcome | Evidence or distinctive behavior |
| --- | --- | --- |
| a landed enabled order is not reported as lacking a full check | Gap (kept) | Uncatalogued landed-order delegated report and file-check identity. |
| an ordinary merge runs all but the full checks, with the lane's additions — `ordinary` | Kept, whole flow | Owner lands reviewed lane order with exact non-full checks and lane additions. |
| same registration — `foreman` | Kept, needs a process or a tool | Candidate L11 for foreman and lane additions. |
| a task or an earlier failure does not bring a full check back | Kept, needs a process or a tool | Candidate L11/L15; recorded failure and task name precede merge excluding full check. |
| a station proof of one file does not replace the whole check | Kept, needs a process or a tool | Candidate O19 and proof identity; seeded station file proof then whole check. |
| without the switch every check runs | Gap (kept) | L15, uncatalogued ordinary merge with full level and switch off. |
| a changed file of a full check runs before landing, and a failing one stops it | Kept, needs a process or a tool | Real Git selection and `runFiles`: failure and unchanged target, fix and retry, per-file proofs. |
| a changed file that the command cannot take literally stops the merge before any check | Gap (kept) | L11/ADR 0094, uncatalogued literal filename refusal at merge. |
| a repeated merge of a commit runs only the files that it has no proof of | Gap (kept) | L11/ADR 0094: first failure, remove one proof, retry runs only missing file and lands. |
| an ordinary merge with no changed file of a full check runs nothing more | Kept, needs a process or a tool | Candidate N08; real unchanged file selection. |
| with every check full, a merge needs a changed file to prove it — `unproved` | Kept, needs a process or a tool | Candidate L14: no selected file, blocked, no commands. |
| same registration — `proved` | Kept, needs a process or a tool | Candidate L14: one changed file runs and lands; refusal alone is insufficient. |
| a change of the switch or of a level needs the owner's merge of every check: turned-on | Kept, needs a process or a tool | Candidate L12: foreman blocked, owner fails integration, target unchanged, all checks run. |
| a change of the switch or of a level needs the owner's merge of every check: turned-off | Kept, needs a process or a tool | Real gate loosening: foreman blocked, owner fails integration, target unchanged, all checks run. |
| a change of the switch or of a level needs the owner's merge of every check: one-level | Kept, needs a process or a tool | Candidate L12: foreman blocked, owner fails integration, target unchanged, all checks run. |

## `packages/cli/test/integration/conflict.test.ts`

| Original case | Outcome | Evidence or distinctive behavior |
| --- | --- | --- |
| a second attempt starts on the target that moved, and its base is the rebased head | Kept, needs a process or a tool | Real moved base and recorded rebased head. |
| a role without checks is not rebased | Kept, needs a process or a tool | Candidate R16; no moves. |
| a conflict reaches the brief, and the worker's resolution is the one commit over the target | Kept, whole flow | Real conflict, worker brief and single resolution commit over target. |
| a worker resolves a change against a deletion by deleting with `churn rm` | Kept, needs a process or a tool | Real change-against-deletion and tool. |
| a worker that leaves the markers fails, and the event names the file | Kept, needs a process or a tool | Candidate O12 and real wt marker rejection; compare exact event error. |
| after no report on a conflict the next brief has the section again, and the edits stay | Kept, needs a process or a tool | Candidate R16; no report, retry, repeated section and preserved edits. |
| a dirty worktree with a moved target still starts, and is not rebased | Kept, needs a process or a tool | Candidate R16; real dirty worktree. |
| a worker deletes a tracked file and an untracked one with `churn rm` | Kept, needs a process or a tool | Candidate O22; compare tracked and untracked deletion boundaries. |
| the lines of a file that `churn rm` deletes count as changed | Gap (kept) | O22, uncatalogued deleted-line accounting. |
| `churn rm` deletes one file inside the worktree, and refuses everything else | Gap (kept) | O22, uncatalogued root, external dangling link and `..` after linked folder refusals. |
| a rebase past its time limit leaves the attempt not started, and no rebase open | Kept, needs a process or a tool | Real timeout and cleanup; driver coverage alone is insufficient. |

## Out-of-scope lane cases and follow-ups

These original proofs remain in `packages/cli/test/integration/lane-landing.test.ts` and are not counted above:

- Line 200, “a protected path still needs the owner's merge”: uncatalogued lane combination of landing-09.
- Line 217, “a one-order feature uses its lane's gate”: uncatalogued combination of landing-18 and lanes-08.
- Line 232, “a lane that the current home lacks blocks both merges, and restoring it lets the order land”: uncatalogued lanes-07 remedy wording surfaced in the roster, plus both real merge refusals and recovery after restoration.

**Not submitted — protected paths in lanes:** Add direct rules coverage for a lane order changing a protected path: foreman refusal, unchanged target and checks, owner's gate and successful landing. Retain the real merge boundary.

**Not submitted — one-order feature lane gate:** Add direct rules coverage that a one-order feature uses its own lane's additions and gate, including failure and successful retry, without sibling checks. Retain the whole-flow case.

**Not submitted — remaining gaps:** Add direct assertions for every Gap row above, including exact diagnostics, actor and roster states, retry sequences, candidate selection, proof identity, changed-line accounting and path refusals. Prove lanes-07's conditional remedy text with and without listed lanes, retaining the roster and real recovery case. Audit real boundaries separately before pruning.

The earlier assessment links to `merge.test.ts#L31`, `merge-2.test.ts#L207`, and `merge-3.test.ts#L406`; if later cuts remove those cases, the links will outlive the cases they cite. That assessment is outside this step.
