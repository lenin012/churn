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
| a moved target is rebased onto, and the new head is proved and lands | Kept, needs a process or a tool | Candidate: L04 and real Git rebase; compare head and parent. |
| a target that moves while the checks run is rebased onto again | Kept, needs a process or a tool | Candidate: L05; compare two proofs and real target move. |
| a check that fails after the rebase blocks the order, and the target stays | Kept, needs a process or a tool | Candidate L08; real failed check after rebase and exact failed proof must survive. |
| a rebase conflict blocks the order with the files | Gap (kept) | L08; direct test lacks exact `conflict with main in clash` diagnostic and unchanged heads. |
| a worktree with uncommitted changes blocks the order | Kept, needs a process or a tool | Candidate L07 and real dirty worktree. |
| a branch whose head is an unresolved conflict is not merged | Kept, needs a process or a tool | Candidate L07 and real unresolved Git state. |
| churn merge refuses an order that is not ready | Kept, needs a process or a tool | Candidate L01; absent, running, failed and no-task refusals. |
| churn merge finishes the removal for an order already marked merged | Kept, needs a process or a tool | Candidate L03/L32; real branch and worktree cleanup. |
| churn merge killed after the fast-forward ends merged when run again | Kept, needs a process or a tool | Real interruption after fast-forward, open record, retry and cleanup. |
| with policy manual the foreman is given no merge tool | Kept, needs a process or a tool | Candidate O32/L23; exact tool set and no merge. |

## `packages/cli/test/integration/merge-2.test.ts`

| Original case | Outcome | Evidence or distinctive behavior |
| --- | --- | --- |
| with policy auto an order goes from churn order to merged with no other command | Kept, whole flow | Automatic standalone foreman merge from hand-in through landing and cleanup. |
| two orders of one repository merged at once both land, one after the other | Kept, needs a process or a tool | Candidate L20/L21; real ordering, both results and final target. |
| protectedChanges finds changed, deleted, and nested files | Kept, needs a process or a tool | Real Git matching of changed, deleted and nested paths. |
| the foreman's merge of a protected path blocks the order, and the owner's lands it | Kept, needs a process or a tool | Candidate L09; foreman refusal then owner landing and actor order. |
| a check that fails the merge goes to the foreman, whose worker is told the log | Gap (kept) | L08 and uncatalogued prompt/roster routing: failure event and timestamp, check name, worker brief and log, terminal ends, then blocked. |
| a conflict goes to the foreman with the files, and a foreman that does nothing leaves the order blocked | Gap (kept) | O34; conflict files and prompt, no-action block and null roster failure need direct proof. |
| with policy auto a conflict goes back to a worker, and the order ends merged | Kept, whole flow | Conflict event, repair brief, second worker and resolution commit over moved target, then landing. |
| an order whose tasks name no check is proved by every declared check | Kept, needs a process or a tool | Candidate L15; all declared checks in order. |
| a check that failed for an order is required of it from then on | Kept, needs a process or a tool | Candidate L15; failure followed by required check and retry. |
| without a declared check, an unchecked order is left for the owner to merge | Kept, needs a process or a tool | Candidate L14; foreman refusal and owner outcome. |
| an order with nothing to land is merged without a check — `void` | Gap (kept) | L25, uncatalogued foreman no-op with extra check: no commands, merged state and cleanup. |
| same registration — `void-bare` | Gap (kept) | L25, uncatalogued foreman no-op without declarations: no commands, merged state and cleanup. |
| same registration — `void-full` | Kept, needs a process or a tool | Candidate L25; verify unchanged target, no commands, state and cleanup. |
| the roster shows a foreman's merge as waiting, then checking, until it ends | Gap (kept) | Uncatalogued roster actor and waiting/checking sequence. |
| a foreman's merge that failed is no longer on the roster | Kept, needs a process or a tool | Candidate merge-row cleanup; verify visible roster as well as database row. |

## `packages/cli/test/integration/merge-3.test.ts`

| Original case | Outcome | Evidence or distinctive behavior |
| --- | --- | --- |
| a foreman's merge that was killed while it waited is started again | Kept, needs a process or a tool | Real crash and concurrent reconciliation. |
| a foreman's merge that is started again still may not change a protected path | Kept, needs a process or a tool | Candidate R13/L09; preserve actor on restart and refusal. |
| the owner's merge is on the roster as the owner's, and a second one is refused | Kept, needs a process or a tool | Live process, roster actor and second refusal. |
| an owner's merge that was killed while it waited is started again | Kept, needs a process or a tool | Candidate R13; compare real restart and actor. |
| a killed merge keeps its row, and watching it starts nothing | Kept, needs a process or a tool | Dead process and passive watcher. |
| a killed merge whose pid another process has got is started again | Kept, needs a process or a tool | Real process identity and reused PID. |
| a merge that dies during its checks is started once more, and then blocks the order | Kept, needs a process or a tool | Two deaths during checks and exhausted restart. |
| a killed merge of a merged order is started once more to remove the branch — `buried` | Kept, needs a process or a tool | Real restart after landing removes branch and worktree. |
| same registration — `entombed` | Kept, needs a process or a tool | Candidate R13; verify exhausted restart starts nothing and retains branch and worktree. |
| of two churn merge at once for one order, only one is accepted | Kept, needs a process or a tool | Concurrent processes and exclusive acceptance. |
| the foreman is refused a merge during the owner's merge | Kept, needs a process or a tool | Live foreman wake and owner merge overlap. |
| a reply during the owner's merge is warned of, and reported unread once it lands | Kept, needs a process or a tool | Real lock, warning and unread roster after landing. |
| a reply during the foreman's merge is warned of, and reported unread once it lands | Gap (kept) | Uncatalogued reply lock/roster behavior: warning during merge then unread after landing; compare actor and prompt suppression. |
| a reply during a merge that fails is read by the foreman | Kept, needs a process or a tool | Reply while locked, failed merge, lock release and foreman wake. |
| a reply that was read before the merge is not reported unread | Gap (kept) | Uncatalogued settled reply and roster behavior: read first, then merge, no unread marker. |
| a full gate takes no worker proof, keeps the target on a failed suite, and reuses its own passes | Kept, needs a process or a tool | Candidate L13; worker proofs rejected, failure leaves target, retry reuses merge passes. |
| a full gate runs every declared check for an owner's order that names none | Kept, needs a process or a tool | Candidate L13/L42; exact order and commit. |
| a full gate runs every declared check for a foreman's order that names none | Kept, needs a process or a tool | Candidate L15/L42; exact actor and gate. |
| a full gate runs no check when nothing lands | Kept, needs a process or a tool | Candidate L25; no-op and target identity. |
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
