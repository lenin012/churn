# Rules catalogue

This is the inventory of the rules that Churn promises: what an ADR or the code says must always hold, such as when an order may land. Each entry has a stable ID, the rule, the ADR that states it, the code that enforces it, and every test file whose assertions cover it. `gap` means that no test file covers it. The vocabulary is that of [the ADR index](adr/README.md).

Last audited at commit `f2df10769e368662e00da1f87d6937243ef50fff` of `main`. Every `path:line` below is that of this commit. The database code is cited by declaration, without line numbers, because at that commit it was all in `packages/cli/src/db.ts`.

## What the ordinary gate proves

`.factory/factory.yaml` gives the `unit` and `rules` checks the level `station` and the `integration` check the level `full`. [ADR 0084](adr/0084-layered-checks.md) leaves the checks of level `full` out of an ordinary merge, and [ADR 0094](adr/0094-run-changed-full-check-files-before-landing.md) (proposed) runs only their changed files there (`packages/cli/src/merge.ts:141-242`). So:

- A rule covered by a file in a `test/unit/` or `test/rules/` folder is proved again at every ordinary merge.
- A rule covered only by files in a `test/integration/` folder is **not** proved again by an ordinary merge, which runs only the integration files that the landing adds or changes. A change can break an unchanged one and still land. Every one is proved when every declared check runs: at the owner's merge of a change to a check, a level or the switch, and when `churn update` prepares a release. The periodic full run after every N landings ([ADR 0085](adr/0085-periodic-full-checks-and-integration-repairs.md), proposed) also runs it, but finds a break only after the change has landed. `churn full-check` runs it on one commit when asked. Neither run is proof for a merge; with layered checks on, both store a result that can change the status of the default branch (landing-24, landing-38).
- A rule with a gap is proved by neither.

In the counts, an entry with both kinds of coverage counts as covered by unit or rules tests.

## Orders and tasks

### orders-01
A database with a newer schema than the program knows, or one that is not Churn's, is refused and left as it is.
- ADR: `docs/adr/0055-blocked-orders-name-the-owner-action.md` (superseded by 0091) names the refusal of a newer schema; none states the rest.
- Code: `packages/cli/src/db/connection.ts` (`openDb`)
- Tests: `packages/cli/test/integration/curate.test.ts`, `packages/cli/test/integration/onboard.test.ts`, `packages/cli/test/integration/proofs.test.ts`

### orders-02
A command repeated with the same key takes effect once and gives its first answer; a refused command keeps no key, and an empty key is refused.
- ADR: `docs/adr/0044-a-key-makes-a-command-run-once.md`
- Code: `packages/cli/src/db/outbox.ts` (`once`), `packages/cli/src/main.ts:239`
- Tests: `packages/cli/test/unit/owner-revision.test.ts`, `packages/cli/test/unit/lane-gate-coverage.test.ts`, `packages/cli/test/integration/curate-hand-in.test.ts`, `packages/cli/test/integration/curate-requests.test.ts`, `packages/cli/test/integration/curate-replay.test.ts`, `packages/cli/test/integration/curate.test.ts`, `packages/cli/test/integration/lane-intake.test.ts`, `packages/cli/test/integration/owner-action.test.ts`, `packages/cli/test/integration/profile-actions.test.ts`, `packages/cli/test/integration/owner-console-intake.test.ts`
- Defect: see [D-04](#defects).

### orders-03
A state change and its outward event are written in one transaction, and the event holds only ids, states, the repository and the lane.
- ADR: `docs/adr/0043-the-outbox-holds-outward-events.md`
- Code: `packages/cli/src/db/outbox.ts` (`addOutbox`, `addAttemptOutbox`)
- Tests: `packages/cli/test/integration/outbox.test.ts`, `packages/cli/test/unit/lane-records.test.ts`, `packages/cli/test/integration/lanes.test.ts`

### orders-04
One event starts at most one attempt; one that was stopped or was put back before its launch does not count.
- ADR: `docs/adr/0027-intake-wakes-and-the-foremans-three-tools.md`
- Code: `packages/cli/src/db/attempt-claims.ts` (`claimAttempt`), `packages/cli/src/db/queue.ts` (`claimTask`)
- Tests: `packages/cli/test/integration/tools.test.ts`, `packages/cli/test/integration/proofs.test.ts`, `packages/cli/test/integration/wake.test.ts`, `packages/cli/test/integration/release.test.ts`

### orders-05
A slug is unique among all orders of a project's database, whatever their repository; a new order whose slug is taken gets the slug with a number.
- ADR: `docs/adr/0027-intake-wakes-and-the-foremans-three-tools.md`, `docs/adr/0035-one-long-lived-driver-per-project.md`; none states the number.
- Code: `packages/cli/src/db/orders.ts` (`insertOrder`)
- Tests: `packages/cli/test/integration/wake.test.ts`

### orders-06
A cancelled order takes no more work: no input, start or task, and its events settle without the foreman.
- ADR: `docs/adr/0093-the-owner-confirms-feature-cancellation.md`; none states that its events settle.
- Code: `packages/cli/src/db/attempt-claims.ts` (`refuseCancelled`), `packages/cli/src/db/attempt-claims.ts` (`claimAttempt`), `packages/cli/src/db/owner-gates.ts` (`addInput`), `packages/cli/src/db/tasks.ts` (`addTask`), `packages/cli/src/db/queue.ts` (`claimTask`), `packages/cli/src/wake.ts:387-394`
- Tests: `packages/cli/test/integration/cancel.test.ts`, `packages/cli/test/integration/wake.test.ts`, `packages/cli/test/integration/tools.test.ts`, `packages/cli/test/integration/curate-hand-in.test.ts`

### orders-07
The tasks of one work order run one at a time.
- ADR: `docs/adr/0025-no-daemon-tables-events-herdr-app.md`, `docs/adr/0027-intake-wakes-and-the-foremans-three-tools.md`
- Code: `packages/cli/src/db/queue.ts` (`claimTask`) for a start that the foreman asked for; a direct `churn start` has no such check, `packages/cli/src/db/attempt-claims.ts` (`claimAttempt`)
- Tests: `packages/cli/test/integration/tools.test.ts`
- Defect: see [D-01](#defects).

### orders-08
A start that the foreman asks for, or that was queued, takes only a waiting or failed task that is not retired and whose role the factory still has.
- ADR: `docs/adr/0027-intake-wakes-and-the-foremans-three-tools.md`, `docs/adr/0058-retired-failures-count-as-settled.md`; none states the part about the role.
- Code: `packages/cli/src/db/queue.ts` (`claimTask`)
- Tests: `packages/cli/test/integration/tools.test.ts`, `packages/cli/test/integration/retire-task.test.ts`, `packages/cli/test/integration/queue.test.ts`

### orders-09
When `limits.workers` tasks run, a start that the foreman asks for queues; an order has at most one queued start.
- ADR: `docs/adr/0031-a-work-order-waits-for-a-free-worker.md`
- Code: `packages/cli/src/db/migrations.ts` (`queued_starts`), `packages/cli/src/db/queue.ts` (`claimTask`)
- Tests: `packages/cli/test/integration/tools.test.ts`, `packages/cli/test/integration/queue.test.ts`, `packages/cli/test/integration/allowance-admission.test.ts`
- Defect: see [D-02](#defects).

### orders-10
Queued starts that nothing else holds back fill free places in the order in which they queued, when an attempt ends and at a wake.
- ADR: `docs/adr/0031-a-work-order-waits-for-a-free-worker.md`
- Code: `packages/cli/src/db/queue.ts` (`queuedCandidates`), `packages/cli/src/attempt.ts:574`, `packages/cli/src/wake.ts:367`
- Tests: `packages/cli/test/integration/queue.test.ts`, `packages/cli/test/integration/tools.test.ts`, `packages/cli/test/integration/allowance-admission.test.ts`

### orders-11
The foreman, curator, lead and driver are never started as workers.
- ADR: `docs/adr/0027-intake-wakes-and-the-foremans-three-tools.md`, `docs/adr/0032-the-curator-turns-a-request-into-work-orders.md`, `docs/adr/0037-a-lead-orders-the-queue.md`, `docs/adr/0047-the-project-driver-runs-in-hc.md`
- Code: `packages/cli/src/start.ts:228-233`
- Tests: `packages/cli/test/integration/wake.test.ts`

### orders-12
An attempt that is not a review passes its task only if the worker reported `done` and every proof of its role passed.
- ADR: `docs/adr/0007-checks-gates-transitions.md`, `docs/adr/0033-a-worker-runs-checks-and-a-pass-is-proof.md`
- Code: `packages/cli/src/attempt.ts:527-562`
- Tests: `packages/cli/test/integration/proofs.test.ts`, `packages/cli/test/integration/wake.test.ts`

### orders-13
An attempt that goes over its minutes or its changed lines, or gives no report, gets no commit and no proof run, and fails its task unless it never began a turn or the allowance ended it.
- ADR: `docs/adr/0026-the-foreman-is-pi-run-per-event.md` for the minutes, `docs/adr/0045-a-worker-deletes-a-file-with-sf-rm.md` for the changed lines; none states the whole rule.
- Code: `packages/cli/src/attempt.ts:474-475`, `packages/cli/src/attempt.ts:527-562`
- Tests: `packages/cli/test/integration/proofs.test.ts`, `packages/cli/test/integration/sf.test.ts`, `packages/cli/test/integration/review.test.ts`

### orders-14
An implementer step of a one-order feature stops above 1,200 changed lines.
- ADR: `docs/adr/0063-one-plan-and-warm-implementers-for-a-feature.md`
- Code: `packages/cli/src/start.ts:96-97`, `packages/cli/src/start.ts:478-481`
- Tests: `packages/cli/test/integration/feature-single-order.test.ts`

### orders-15
An implementer proves only the typecheck; with layered checks it also proves the unit files that its change adds or edits or that it names, except that the integration worker, the role `integration` in the lane `integration`, gets `integration` files instead and its runs of them prove nothing, and that another implementer in a named lane whose task has `integration` with `runFiles` may run files of it that its order adds or changes, which proves nothing either; a task that names checks but no typecheck does not start.
- ADR: `docs/adr/0051-an-implementer-runs-only-the-typecheck.md`, `docs/adr/0084-layered-checks.md`, `docs/adr/0085-periodic-full-checks-and-integration-repairs.md` for the integration worker, `docs/adr/0094-run-changed-full-check-files-before-landing.md` for the other implementer
- Code: `packages/cli/src/start.ts:356-373`, `packages/cli/src/start.ts:494-496`, `packages/cli/src/check.ts:20-34`, `packages/cli/src/attempt.ts:366-370`
- Tests: `packages/cli/test/integration/check.test.ts`, `packages/cli/test/integration/layered-station.test.ts`, `packages/cli/test/integration/integration-worker.test.ts`, `packages/agents/test/integration/claude-code.test.ts`

### orders-16
A reviewer runs no check.
- ADR: `docs/adr/0049-a-review-approves-each-change.md`, `docs/adr/0051-an-implementer-runs-only-the-typecheck.md`
- Code: `packages/cli/src/start.ts:351-352`
- Tests: `packages/cli/test/integration/check.test.ts`, `packages/cli/test/integration/layered-station.test.ts`, `packages/cli/test/integration/integration-worker.test.ts`, `packages/cli/test/integration/review.test.ts`, `packages/agents/test/integration/claude-code.test.ts`

### orders-17
A tester-fixer needs a typecheck, except in an order for a patch of a project home, and proves only it at the station.
- ADR: `docs/adr/0053-a-tester-fixer-finishes-a-feature.md`; none states the need for a typecheck.
- Code: `packages/cli/src/start.ts:374-376`, `packages/cli/src/attempt.ts:368-369`
- Tests: `packages/cli/test/integration/check.test.ts`; the refusal without a typecheck has no test.

### orders-18
A pass is proof only for the exact tree and command; a failure is run again, and a check that changes files leaves no pass.
- ADR: `docs/adr/0033-a-worker-runs-checks-and-a-pass-is-proof.md`
- Code: `packages/cli/src/checks.ts:211-263`, `packages/cli/src/db/proofs.ts` (`recordPass`, `findPass`)
- Tests: `packages/cli/test/integration/check.test.ts`, `packages/cli/test/integration/proofs.test.ts`, `packages/cli/test/integration/project-home-approval.test.ts`

### orders-19
A pass of picked or named files is never proof of the whole check.
- ADR: `docs/adr/0048-named-tests-at-the-station-full-checks-at-merge.md`
- Code: `packages/cli/src/db/proofs.ts` (`fileProof`)
- Tests: `packages/cli/test/integration/check.test.ts`, `packages/cli/test/rules/orders-16-30.test.ts` (orders-19)

### orders-20
A worker names only test files that match its check and exist in its worktree; picked files are those the branch or worktree adds or changes.
- ADR: `docs/adr/0048-named-tests-at-the-station-full-checks-at-merge.md`
- Code: `packages/cli/src/checks.ts:86-99`, `packages/cli/src/checks.ts:135-148`
- Tests: `packages/cli/test/integration/check.test.ts`, `packages/cli/test/integration/layered-station.test.ts`, `packages/cli/test/integration/integration-worker.test.ts`

### orders-21
Inside an attempt, `churn check` and `churn rm` are the only commands that a worker may run.
- ADR: `docs/adr/0033-a-worker-runs-checks-and-a-pass-is-proof.md`, `docs/adr/0045-a-worker-deletes-a-file-with-sf-rm.md`
- Code: `packages/cli/src/main.ts:235-238`
- Tests: `packages/cli/test/integration/sf.test.ts`, `packages/cli/test/integration/check.test.ts`, `packages/cli/test/integration/retire-task.test.ts`, `packages/cli/test/integration/cancel.test.ts`, `packages/cli/test/integration/release.test.ts`, `packages/cli/test/integration/layered-full-check.test.ts`, `packages/cli/test/integration/conflict.test.ts`, `packages/cli/test/integration/release-update.test.ts`, `packages/agents/test/integration/claude-code.test.ts`, `packages/cli/test/integration/owner-console-autopilot.test.ts`, `packages/cli/test/integration/project-home-approval.test.ts`

### orders-22
`churn rm` deletes one file inside the worker's own worktree and nothing else.
- ADR: `docs/adr/0045-a-worker-deletes-a-file-with-sf-rm.md`
- Code: `packages/cli/src/rm.ts:7-33`
- Tests: `packages/cli/test/integration/conflict.test.ts`

### orders-23
Only the owner retires a failed task, and a retired task counts as settled.
- ADR: `docs/adr/0058-retired-failures-count-as-settled.md`
- Code: `packages/cli/src/db/owner-stops.ts` (`retireTask`)
- Tests: `packages/cli/test/integration/retire-task.test.ts`

### orders-24
Cancelling an order stops its attempt and removes its queued start, and a merged order cannot be cancelled.
- ADR: `docs/adr/0093-the-owner-confirms-feature-cancellation.md`, `docs/adr/0056-owner-holds-and-uncounted-stops.md`
- Code: `packages/cli/src/db/owner-stops.ts` (`cancelTargets`, `cancelOrder`)
- Tests: `packages/cli/test/integration/cancel.test.ts`, `packages/cli/test/integration/hold-roster.test.ts`, `packages/cli/test/integration/allowance-rejection.test.ts`

### orders-25
A request keeps the origin it was created with, and only a drafted request can be handed in, once.
- ADR: `docs/adr/0046-external-requests-wait-for-hand-in.md`, `docs/adr/0032-the-curator-turns-a-request-into-work-orders.md`
- Code: `packages/cli/src/db/requests.ts` (`createRequest`), `packages/cli/src/db/features.ts` (`handIn`)
- Tests: `packages/cli/test/unit/adr-numbers.test.ts` (only once), `packages/cli/test/integration/curate.test.ts`, `packages/cli/test/integration/curate-hand-in.test.ts`, `packages/cli/test/integration/supervision-recovery.test.ts`, `packages/cli/test/integration/feature-branch.test.ts`, `packages/cli/test/integration/move.test.ts`, `packages/cli/test/integration/delegated-intake.test.ts`, `packages/cli/test/integration/owner-console-intake.test.ts`

### orders-26
A clean draft of the owner's own request is handed in by itself; an external request, a feature, a draft with an assumption, as each taken default is, a draft that rests on a delegated answer, a draft with a lane and a draft with a lane definition wait for the owner's Hand in.
- ADR: `docs/adr/0032-the-curator-turns-a-request-into-work-orders.md`, `docs/adr/0046-external-requests-wait-for-hand-in.md`, `docs/adr/0081-one-factory-can-declare-lanes.md`, `docs/adr/0087-author-lane-definitions-through-intake.md`, `docs/adr/0097-opt-in-to-curator-defaults.md` for a taken default; none states the part about a delegated answer.
- Code: `packages/cli/src/curate.ts:298-308`, `packages/cli/src/curate.ts:514-515`
- Tests: `packages/cli/test/integration/curate-requests.test.ts` (a taken default), `packages/cli/test/integration/curate.test.ts`, `packages/cli/test/integration/curate-hand-in.test.ts`, `packages/cli/test/integration/lane-intake.test.ts`, `packages/cli/test/integration/architecture-lane.test.ts`, `packages/cli/test/integration/lanes.test.ts`, `packages/cli/test/integration/curate-replay.test.ts`, `packages/cli/test/integration/state.test.ts`, `packages/cli/test/integration/full-check-repair-draft.test.ts`; the part about a delegated answer has no test.

### orders-27
One curator run works on a request at a time; a killed run fails the request, and a late result is ignored.
- ADR: `docs/adr/0032-the-curator-turns-a-request-into-work-orders.md`, `docs/adr/0044-a-key-makes-a-command-run-once.md`; none states the part about a late result.
- Code: `packages/cli/src/curate.ts:66-75`, `packages/cli/src/curate.ts:235-239`, `packages/cli/src/db/requests.ts` (`finishRequest`), `packages/cli/src/db/requests.ts` (`failRequest`)
- Tests: `packages/cli/test/integration/curate-requests.test.ts`, `packages/cli/test/integration/curate.test.ts`, `packages/cli/test/integration/outbox.test.ts`, `packages/cli/test/integration/owner-console-intake.test.ts`, `packages/cli/test/integration/state.test.ts`

### orders-28
A draft that adds a public name, or leaves another decision to the owner, must ask before it can be handed in.
- ADR: `docs/adr/0032-the-curator-turns-a-request-into-work-orders.md`
- Code: `packages/cli/src/draft.ts:462-494`
- Tests: `packages/cli/test/rules/draft.test.ts`, `packages/cli/test/integration/curate-requests.test.ts`, `packages/cli/test/integration/curator.test.ts`

### orders-29
A draft may cite only paths and quotes that exist and ADRs that are not superseded.
- ADR: `docs/adr/0032-the-curator-turns-a-request-into-work-orders.md`
- Code: `packages/cli/src/draft.ts:500-547`
- Tests: `packages/cli/test/rules/draft.test.ts`

### orders-30
Every outcome of a draft has an acceptance check, an order names at most 10 files, and a slice depends only on earlier slices.
- ADR: `docs/adr/0032-the-curator-turns-a-request-into-work-orders.md`; none states the acceptance check for every outcome.
- Code: `packages/cli/src/draft.ts:569-582`, `packages/cli/src/draft.ts:614-638`
- Tests: `packages/cli/test/rules/draft.test.ts`

### orders-31
On a route with a review and a verify stage and no owner gate, a new feature without a spike becomes one order and one with a spike becomes an order for each slice and a landing order; on any other route it becomes an order for each slice alone.
- ADR: `docs/adr/0083-owner-gates-for-reviewed-changes.md`, `docs/adr/0063-one-plan-and-warm-implementers-for-a-feature.md`, `docs/adr/0052-slices-land-on-a-feature-branch.md`, `docs/adr/0053-a-tester-fixer-finishes-a-feature.md`
- Code: `packages/cli/src/curate.ts:418-425`, `packages/cli/src/curate.ts:447-477`, `packages/cli/src/curate.ts:552-566`
- Tests: `packages/cli/test/rules/orders-31-45.test.ts`, `packages/cli/test/rules/lanes-14-25.test.ts`, `packages/cli/test/integration/feature-single-order.test.ts`, `packages/cli/test/integration/feature-branch.test.ts`, `packages/cli/test/integration/feature-landing.test.ts`, `packages/cli/test/integration/project-home-pins.test.ts`, `packages/cli/test/integration/lane-intake.test.ts`, `packages/cli/test/integration/curate-hand-in.test.ts`

### orders-32
The foreman has a merge tool only in a factory whose merge policy is `auto`.
- ADR: `docs/adr/0027-intake-wakes-and-the-foremans-three-tools.md`, `docs/adr/0028-a-merge-lands-the-proved-commit.md`
- Code: `packages/cli/src/foreman.ts:166-171`, `packages/cli/src/pi.ts:42`
- Tests: `packages/cli/test/integration/tools.test.ts`, `packages/cli/test/integration/merge-2.test.ts`, `packages/cli/test/rules/orders-31-45.test.ts` (orders-32)

### orders-33
An event with a recorded decision is never asked again; a foreman's run that fails blocks the order, and its event is asked again only after the owner's reply; until then a wake keeps the order's events unsettled.
- ADR: `docs/adr/0027-intake-wakes-and-the-foremans-three-tools.md`; none states that a wake keeps the events.
- Code: `packages/cli/src/db/events.ts` (`wasDecided`), `packages/cli/src/db/attempts.ts` (`failRun`), `packages/cli/src/wake.ts:353-368`
- Tests: `packages/cli/test/integration/wake.test.ts`, `packages/cli/test/integration/tools.test.ts`, `packages/cli/test/integration/outbox.test.ts`, `packages/cli/test/integration/foreman-stand-in.test.ts`, `packages/cli/test/integration/state.test.ts`, `packages/cli/test/integration/review.test.ts`, `packages/cli/test/integration/lead-rerun.test.ts`

### orders-34
An open order that is not held and for which nothing runs, waits or is decided becomes blocked with a reason, unless it has a task, its tasks are all settled, its newest event is not a failed merge, it lacks no approval that it needs and no revision of the owner's is open.
- ADR: `docs/adr/0027-intake-wakes-and-the-foremans-three-tools.md`, `docs/adr/0091-send-back-an-order-waiting-for-the-owners-merge.md`
- Code: `packages/cli/src/db/merges.ts` (`blockIfIdle`)
- Tests: `packages/cli/test/unit/owner-revision.test.ts`, `packages/cli/test/integration/wake.test.ts`, `packages/cli/test/integration/tools.test.ts`, `packages/cli/test/integration/review.test.ts`, `packages/cli/test/integration/outbox.test.ts`, `packages/cli/test/integration/merge-2.test.ts`, `packages/cli/test/integration/retire-task.test.ts`, `packages/cli/test/integration/release.test.ts`, `packages/cli/test/integration/lane-execution.test.ts`, `packages/cli/test/integration/lead-rerun.test.ts`, `packages/cli/test/integration/studio-layout-lane.test.ts`

### orders-35
The owner's input reopens a blocked order, unless the input is no valid answer at its owner gate, or the order waits for the owner's merge and the input is blank or that merge has not ended.
- ADR: `docs/adr/0027-intake-wakes-and-the-foremans-three-tools.md`, `docs/adr/0083-owner-gates-for-reviewed-changes.md`, `docs/adr/0091-send-back-an-order-waiting-for-the-owners-merge.md`
- Code: `packages/cli/src/db/owner-gates.ts` (`addInput`), `packages/cli/src/db/owner-gates.ts` (`answerOwnerGate`), `packages/cli/src/db/owner-gates.ts` (`reopenWithInput`)
- Tests: `packages/cli/test/unit/lane-records.test.ts`, `packages/cli/test/unit/owner-revision.test.ts`, `packages/cli/test/unit/lane-gate-coverage.test.ts`, `packages/cli/test/integration/wake.test.ts`, `packages/cli/test/integration/outbox.test.ts`, `packages/cli/test/integration/state.test.ts`, `packages/cli/test/integration/review.test.ts`, `packages/cli/test/integration/curate-hand-in.test.ts`, `packages/cli/test/integration/feature-branch.test.ts`, `packages/cli/test/integration/owner-action.test.ts`

### orders-36
An attempt that ended as lost, not started or stopped keeps that result when its wrapper reports late.
- ADR: `docs/adr/0056-owner-holds-and-uncounted-stops.md` and `docs/adr/0060-allowance-ended-attempts-are-not-charged.md` for a stopped one; none states the others.
- Code: `packages/cli/src/db/attempts.ts` (`isDropped`), `packages/cli/src/db/attempts.ts` (`recordResult`)
- Tests: `packages/cli/test/rules/owner-holds.test.ts` (a stopped one), `packages/cli/test/integration/outbox.test.ts`, `packages/cli/test/integration/owner-stop.test.ts`, `packages/cli/test/integration/proofs.test.ts`, `packages/cli/test/integration/allowance-rejection.test.ts`

### orders-37
An attempt whose agent never began a turn ends as not started, is not charged, and blocks its order for the owner, unless the allowance put it back in the queue before its launch.
- ADR: none states it.
- Code: `packages/cli/src/db/attempts.ts` (`settleNotStarted`, `settleUnbegun`)
- Tests: `packages/cli/test/integration/sf.test.ts`, `packages/cli/test/integration/proofs.test.ts`, `packages/cli/test/integration/outbox.test.ts`, `packages/cli/test/integration/wake.test.ts`, `packages/cli/test/integration/queue.test.ts`

### orders-38
A check may not run `churn full-check`.
- ADR: none states it.
- Code: `packages/cli/src/main.ts:270-272`
- Tests: `packages/cli/test/integration/layered-full-check.test.ts`

### orders-39
The foreman adds a task only for a role that may have one, and the first task of a lane's order at the lane's entry stage.
- ADR: `docs/adr/0027-intake-wakes-and-the-foremans-three-tools.md`; none states the part about the entry stage.
- Code: `packages/cli/src/foreman.ts:98-119`
- Tests: `packages/cli/test/integration/tools.test.ts`, `packages/cli/test/integration/lane-execution.test.ts`

### orders-40
A run of pi that passes its time limit is killed; the foreman's limit is 3 minutes.
- ADR: `docs/adr/0032-the-curator-turns-a-request-into-work-orders.md` for the curator; none states the foreman's limit.
- Code: `packages/cli/src/pi.ts:20`, `packages/cli/src/pi.ts:361-363`, `packages/cli/src/pi.ts:402`
- Tests: `packages/cli/test/integration/profile-pi.test.ts`, `packages/cli/test/integration/curator.test.ts`, `packages/cli/test/integration/delegated-spend.test.ts`

### orders-41
An order keeps the approved home commit that it was made under, and its starts, retries and named checks use that commit.
- ADR: `docs/adr/0069-project-homes-pin-declarations.md`
- Code: `packages/cli/src/db/orders.ts` (`insertOrder`), `packages/cli/src/start.ts:574-576`, `packages/cli/src/wake.ts:206`
- Tests: `packages/cli/test/integration/project-home-pins.test.ts`, `packages/cli/test/integration/project-home-landing.test.ts`, `packages/cli/test/integration/lane-execution.test.ts`

### orders-42
On an installation with a side, a command acts only on a registered repository that names an account allowed in its tree, except that a reconcile still settles a dead attempt; a refusal writes nothing.
- ADR: `docs/adr/0068-admit-repositories-by-installation-side.md`
- Code: `packages/cli/src/admission.ts:65-107`, `packages/cli/src/admission.ts:185-194`, `packages/cli/src/admission.ts:233-249`
- Tests: `packages/definition/test/unit/user-config.test.ts` (the account's tree), `packages/cli/test/integration/profile-admission.test.ts`, `packages/cli/test/integration/profile-actions.test.ts`, `packages/cli/test/integration/profile-worker.test.ts`, `packages/cli/test/integration/project-home-landing.test.ts`, `packages/cli/test/integration/profile-visibility.test.ts`, `packages/cli/test/integration/driver.test.ts`, `packages/cli/test/integration/driver-floor.test.ts`, `packages/cli/test/integration/project-home-visibility.test.ts`, `packages/cli/test/integration/owner-console-launch.test.ts`, `packages/cli/test/integration/onboard.test.ts`, `packages/cli/test/integration/onboard-preflight.test.ts`

### orders-43
Under a grant, a draft is handed in only if it is an external request's, fits the grant's criteria, paths and room, touches no protected path, rests on no taken default and is no lane definition; with lanes a grant hands in nothing.
- ADR: `docs/adr/0078-delegated-factory-authority.md`, `docs/adr/0046-external-requests-wait-for-hand-in.md`, `docs/adr/0081-one-factory-can-declare-lanes.md`, `docs/adr/0087-author-lane-definitions-through-intake.md`, `docs/adr/0097-opt-in-to-curator-defaults.md`
- Code: `packages/cli/src/delegated-hand-in.ts:93-152`, `packages/cli/src/delegated-hand-in.ts:175-221`
- Tests: `packages/cli/test/integration/delegated-hand-in.test.ts`, `packages/cli/test/integration/autopilot-lifecycle.test.ts`, `packages/cli/test/integration/full-check-repair-draft.test.ts`

### orders-44
A paused, revoked or expired grant permits no new work, also when the clock goes back after an expiry was seen.
- ADR: `docs/adr/0078-delegated-factory-authority.md`; none states the part about the clock.
- Code: `packages/cli/src/delegation.ts:97-102`, `packages/cli/src/delegation.ts:299-319`
- Tests: `packages/cli/test/integration/delegation.test.ts`, `packages/cli/test/integration/delegated-spend.test.ts`, `packages/cli/test/integration/autopilot-lifecycle.test.ts`, `packages/cli/test/integration/supervision-recovery.test.ts`, `packages/cli/test/integration/owner-console-autopilot.test.ts`, `packages/cli/test/integration/delegated-hand-in.test.ts`

### orders-45
A repository's records move only while it has no open order, running task, merge, turn in the test line, live full run or curator run.
- ADR: none states it.
- Code: `packages/cli/src/db/repository-records.ts` (`moveRefusal`, `runningRefusal`)
- Tests: `packages/cli/test/integration/move.test.ts`; the refusal for a live full run has no test.

### orders-46
An automatic wake gives an order that was never handed to the foreman no foreman; it only starts a queued task.
- ADR: `docs/adr/0056-owner-holds-and-uncounted-stops.md`
- Code: `packages/cli/src/wake.ts:384-387`
- Tests: `packages/cli/test/integration/release.test.ts`, `packages/cli/test/integration/queue.test.ts`, `packages/cli/test/integration/proofs.test.ts`, `packages/cli/test/integration/retire-task.test.ts`

### orders-47
An answer or a hand-in with `--repo` or `--if-current` writes nothing when the request is of another repository or changed since it was read.
- ADR: `docs/adr/0075-a-pi-owner-console-is-a-client.md`
- Code: `packages/cli/src/curate.ts:118-129`
- Tests: `packages/cli/test/integration/curate-replay.test.ts`, `packages/cli/test/integration/owner-console-intake.test.ts`, `packages/cli/test/integration/driver-floor.test.ts`

### orders-48
The tools of a foreman run whose wake has ended do nothing.
- ADR: none states it.
- Code: `packages/cli/src/foreman.ts:71-77`
- Tests: `packages/cli/test/integration/tools.test.ts`

### orders-49
A declared check inherits only the baseline, the names in its `inheritEnv` and those that the runtime itself set, never the factory's marks; one that a worker asks for also lacks the agent's secrets and what the account drops.
- ADR: `docs/adr/0095-limit-check-environments-and-order-worktree-hooks.md` (proposed); `docs/adr/0022-launch-sets-the-login-and-marks-the-worker.md` says the opposite about the worker's mark.
- Code: `packages/cli/src/checks.ts:265-287`, `packages/cli/src/checks.ts:318-340`, `packages/cli/src/attempt.ts:124-125`, `packages/agents/src/launch.ts:120-135`
- Tests: `packages/cli/test/unit/check-environment.test.ts`, `packages/cli/test/integration/proofs.test.ts`, `packages/cli/test/integration/check.test.ts`, `packages/agents/test/integration/launch.test.ts`
- Since the audit: outside a work installation, a check that a worker asks for also lacks inherited `OPENAI_*` and `CODEX_*` variables, even when its `inheritEnv` names one ([ADR 0118](adr/0118-stage-codex-worker-rollout.md), proposed).
- Defect: see [D-08](#defects).

### orders-50
A running attempt whose wrapper is gone, and whose agent had begun, ends as lost: unless the allowance ended it, it fails its task, is charged and gives the foreman one event.
- ADR: `docs/adr/0060-allowance-ended-attempts-are-not-charged.md`, `docs/adr/0031-a-work-order-waits-for-a-free-worker.md`
- Code: `packages/cli/src/db/attempts.ts` (`settleLost`)
- Tests: `packages/cli/test/integration/proofs.test.ts`, `packages/cli/test/integration/outbox.test.ts`, `packages/cli/test/integration/queue.test.ts`, `packages/cli/test/integration/allowance-rejection-reconcile.test.ts`

### orders-51
Every prompt of the foreman says how its order was handed in, only from what was recorded: by the owner, by itself as a clean draft, by a grant, or made by the owner with no Hand in; what was not recorded is said to be unknown and is never inferred.
- ADR: `docs/adr/0088-record-hand-in-provenance.md`
- Code: `packages/cli/src/prompt.ts:7-23`, `packages/cli/src/prompt.ts:59`, `packages/cli/src/db/orders.ts` (`orderHistory`), `packages/cli/src/curate.ts:519-525`, `packages/cli/src/delegated-hand-in.ts:186-187`
- Tests: `packages/cli/test/integration/curate.test.ts`, `packages/cli/test/integration/delegated-hand-in.test.ts`, `packages/cli/test/integration/onboard.test.ts`

### orders-52
Only the owner discards a request, and only one that was not handed in: it then takes no answer, no Hand in and no late result, its record stays, and its curator is stopped only if the recorded start time shows that it is still the same process.
- ADR: `docs/adr/0092-the-owner-can-discard-an-unhanded-request.md`
- Code: `packages/cli/src/db/requests.ts` (`discardRequest`), `packages/cli/src/curate.ts:611-627`, `packages/cli/src/main.ts:339-343`
- Tests: `packages/cli/test/integration/curate-requests.test.ts`, `packages/cli/test/integration/delegated-report.test.ts`

### orders-53
A feature is cancelled only as a whole and only with `--yes`, through any order of it that is not merged or cancelled: without it the command lists the orders and changes nothing, with it every unfinished one is cancelled in one transaction, and a merge of any of them that has not ended refuses it all.
- ADR: `docs/adr/0093-the-owner-confirms-feature-cancellation.md`
- Code: `packages/cli/src/order.ts:175-205`, `packages/cli/src/db/owner-stops.ts` (`cancelTargets`, `cancelOrder`), `packages/cli/src/main.ts:294-295`
- Tests: `packages/cli/test/integration/cancel.test.ts`

### orders-54
Only for a request made with `--assume-defaults` does Churn take a default of the curator, and only one of a known kind that the factory does not leave to the owner and with no new public name; each one taken is an assumption of the draft until the owner's later words change it.
- ADR: `docs/adr/0097-opt-in-to-curator-defaults.md`
- Code: `packages/cli/src/curator-defaults.ts:20-43`, `packages/cli/src/curator-defaults.ts:66-93`, `packages/cli/src/curate.ts:217-227`, `packages/cli/src/curate.ts:264-283`, `packages/cli/src/main.ts:240-242`
- Tests: `packages/cli/test/unit/curator-defaults.test.ts`, `packages/cli/test/unit/request-defaults.test.ts`, `packages/cli/test/integration/curate-requests.test.ts`, `packages/cli/test/integration/curate.test.ts`

### orders-55
In a factory that declares ADR numbering, Hand in reserves for each ADR that a draft says it needs the next number above the highest on the default branch and the highest ever reserved for the factory, except that a landing order, a direct order and the order of a lane definition get none; no number is given twice, whatever becomes of its order.
- ADR: `docs/adr/0098-reserve-adr-numbers-at-hand-in.md`
- Code: `packages/cli/src/db/features.ts` (`handIn`), `packages/cli/src/adr-numbers.ts:9-44`, `packages/cli/src/curate.ts:398-404`, `packages/cli/src/curate.ts:520-525`, `packages/cli/src/curate.ts:541-542`, `packages/cli/src/start.ts:447-448`
- Tests: `packages/cli/test/unit/adr-numbers.test.ts`, `packages/cli/test/integration/adr-numbers.test.ts`, `packages/cli/test/integration/curate-hand-in.test.ts`; that the order of a lane definition gets none has no test.

### orders-56
An agent for which hc shows a terminal without a status is ended once its transcript has rested on a final report, unchanged, for 60 seconds; the attempt keeps that report and records why it ended.
- ADR: `docs/adr/0090-end-reported-attempts-without-hc-status.md`
- Code: `packages/cli/src/attempt.ts:38-41`, `packages/cli/src/attempt.ts:166-184`, `packages/cli/src/attempt.ts:212-240`, `packages/cli/src/db/attempts.ts` (`recordResult`), `packages/agents/src/direction.ts:150-162`
- Tests: `packages/agents/test/unit/direction.test.ts` (that a transcript rests on a final message), `packages/cli/test/integration/sf.test.ts`

### orders-57
Churn's own Git calls on an order's worktree run no Git hook and no file-system monitor; only the owner's setup of a new worktree keeps them.
- ADR: `docs/adr/0095-limit-check-environments-and-order-worktree-hooks.md`
- Code: `packages/cli/src/order-git.ts:3-21`, `packages/wt/src/index.ts:14-37`, `packages/wt/src/index.ts:45-55`, `packages/wt/src/index.ts:153-162`
- Tests: `packages/cli/test/integration/proofs.test.ts`, `packages/wt/test/integration/wt.test.ts`

### orders-58
A role whose unlisted commands are refused and that has a `git --no-pager` rule is refused every plain `git <command>` and every redirect of a Git command's output.
- ADR: none states it.
- Code: `packages/agents/src/claude-code.ts:59-66`, `packages/agents/src/claude-code.ts:103`
- Tests: `packages/agents/test/integration/claude-code.test.ts`

### orders-59
`churn report` only reads: it changes no record, covers one repository, and shows `not recorded` for a value that the records cannot prove.
- ADR: `docs/adr/0096-count-recorded-review-finding-kinds.md` calls it read-only; none states the rest.
- Code: `packages/cli/src/report.ts:268-324`, `packages/cli/src/db/reporting.ts` (`reportRecords`)
- Tests: `packages/cli/test/unit/report-records.test.ts` (one repository), `packages/cli/test/integration/report.test.ts`

**Counts:** 59 entries. Covered by unit or rules tests: 18. Covered only by integration tests: 41. Gaps: 0.

## Holds and waits

### holds-01
An order that the owner holds starts no attempt and does not merge until the hold ends; a direct start is refused and the foreman's queues.
- ADR: `docs/adr/0056-owner-holds-and-uncounted-stops.md`
- Code: `packages/cli/src/db/attempt-claims.ts` (`claimAttempt`), `packages/cli/src/db/merges.ts` (`mergeRefusal`), `packages/cli/src/db/queue.ts` (`claimTask`)
- Tests: `packages/cli/test/rules/owner-holds.test.ts`, `packages/cli/test/integration/release.test.ts`, `packages/cli/test/integration/lane-owner-gate.test.ts`, `packages/cli/test/integration/hold-roster.test.ts`

### holds-02
A hold is refused for a merged or cancelled order, for one whose merge has not ended, and until itself, a cancelled order, an order of another project or a cycle.
- ADR: `docs/adr/0056-owner-holds-and-uncounted-stops.md`
- Code: `packages/cli/src/db/owner-stops.ts` (`holdOrder`), `packages/cli/src/db/lead.ts` (`assertNoCycle`)
- Tests: `packages/cli/test/rules/owner-holds.test.ts`, `packages/cli/test/integration/release.test.ts`, `packages/cli/test/integration/cancel.test.ts`

### holds-03
A hold stops the order's running attempt, and the stop is not charged and gives the foreman no event.
- ADR: `docs/adr/0056-owner-holds-and-uncounted-stops.md`
- Code: `packages/cli/src/db/attempts.ts` (`isCharged`), `packages/cli/src/db/attempts.ts` (`markStopped`, `settleStopped`), `packages/cli/src/db/owner-stops.ts` (`holdOrder`)
- Tests: `packages/cli/test/rules/owner-holds.test.ts`, `packages/cli/test/integration/owner-stop.test.ts`, `packages/cli/test/integration/release.test.ts`, `packages/cli/test/integration/cancel.test.ts`, `packages/cli/test/integration/hold-roster.test.ts`, `packages/cli/test/integration/allowance-rejection.test.ts`

### holds-04
A stopped attempt's task stays running, and the order starts nothing, until the attempt's processes are gone.
- ADR: `docs/adr/0056-owner-holds-and-uncounted-stops.md`
- Code: `packages/cli/src/db/attempt-claims.ts` (`claimAttempt`), `packages/cli/src/db/attempts.ts` (`settleStopped`), `packages/cli/src/db/queue.ts` (`claimTask`), `packages/cli/src/reconcile.ts:104-131`
- Tests: `packages/cli/test/rules/owner-holds.test.ts`, `packages/cli/test/integration/owner-stop.test.ts`, `packages/cli/test/integration/release.test.ts`

### holds-05
A hold until another order ends when that order merges, and stays when that order is cancelled.
- ADR: `docs/adr/0056-owner-holds-and-uncounted-stops.md`, `docs/adr/0093-the-owner-confirms-feature-cancellation.md`
- Code: `packages/cli/src/db/owner-stops.ts` (`isEffective`, `isHeld`), `packages/cli/src/db/merges.ts` (`setMerged`)
- Tests: `packages/cli/test/rules/owner-holds.test.ts`, `packages/cli/test/integration/release.test.ts`, `packages/cli/test/integration/hold-roster.test.ts`, `packages/cli/test/integration/cancel.test.ts`

### holds-06
When a hold ends, each task that it stopped is queued again once, one at a time, unless it was started or retired some other way.
- ADR: `docs/adr/0056-owner-holds-and-uncounted-stops.md`
- Code: `packages/cli/src/db/owner-stops.ts` (`queueResume`, `dropResume`)
- Tests: `packages/cli/test/rules/owner-holds.test.ts`, `packages/cli/test/integration/release.test.ts`, `packages/cli/test/integration/retire-task.test.ts`

### holds-07
`churn release` ends the owner's hold and the lead's waits, and keeps the lead from making the order wait again; required waits and a block stay.
- ADR: `docs/adr/0037-a-lead-orders-the-queue.md`, `docs/adr/0056-owner-holds-and-uncounted-stops.md`
- Code: `packages/cli/src/db/owner-stops.ts` (`releaseOrder`), `packages/cli/src/db/lead.ts` (`setLeadWaits`)
- Tests: `packages/cli/test/rules/owner-holds.test.ts`, `packages/cli/test/integration/release.test.ts`, `packages/cli/test/integration/state.test.ts`, `packages/cli/test/integration/lead-store.test.ts`, `packages/cli/test/integration/hold-roster.test.ts`

### holds-08
A held order keeps its events for later, and does not become blocked for being idle.
- ADR: `docs/adr/0056-owner-holds-and-uncounted-stops.md`
- Code: `packages/cli/src/db/merges.ts` (`settleUnlessHeld`), `packages/cli/src/wake.ts:353-368`
- Tests: `packages/cli/test/rules/owner-holds.test.ts`, `packages/cli/test/integration/release.test.ts`

### holds-09
An order starts only when every order that it depends on has merged; a blocked or cancelled one still holds it.
- ADR: `docs/adr/0032-the-curator-turns-a-request-into-work-orders.md`, `docs/adr/0093-the-owner-confirms-feature-cancellation.md`
- Code: `packages/cli/src/db/orders.ts` (`waitsFor`, `isWaiting`), `packages/cli/src/db/queue.ts` (`claimTask`); a direct `churn start` has no such check, `packages/cli/src/db/attempt-claims.ts` (`claimAttempt`)
- Tests: `packages/cli/test/rules/order-waits.test.ts` (the scheduled start only), `packages/cli/test/integration/waits.test.ts`, `packages/cli/test/integration/lead-store.test.ts`, `packages/cli/test/integration/cancel.test.ts`, `packages/cli/test/integration/allowance-admission.test.ts`, `packages/cli/test/integration/allowance-rejection.test.ts`, `packages/cli/test/integration/release.test.ts`, `packages/cli/test/integration/lead-rerun.test.ts`, `packages/cli/test/integration/lead-hand-in.test.ts`, `packages/cli/test/integration/feature-branch.test.ts`, `packages/cli/test/integration/curate-hand-in.test.ts`, `packages/cli/test/integration/queue.test.ts`
- Defect: see [D-03](#defects).

### holds-10
An order starts once after the last merge that it waited for, also when the wake for it was lost.
- ADR: `docs/adr/0032-the-curator-turns-a-request-into-work-orders.md`
- Code: `packages/cli/src/db/lead.ts` (`releasedOrders`), `packages/cli/src/db/queue.ts` (`queuedCandidates`)
- Tests: `packages/cli/test/rules/order-waits.test.ts`, `packages/cli/test/integration/waits.test.ts`, `packages/cli/test/integration/release.test.ts`, `packages/cli/test/integration/lead-store.test.ts`, `packages/cli/test/integration/lead-rerun.test.ts`, `packages/cli/test/integration/feature-branch.test.ts`

### holds-11
Each lead run replaces the lead's earlier waits; it leaves alone the waits between slices and an order that the owner released, and may not make a started order wait or make a cycle.
- ADR: `docs/adr/0037-a-lead-orders-the-queue.md`
- Code: `packages/cli/src/db/lead.ts` (`dropLeadWaits`, `setLeadWaits`, `assertNoCycle`)
- Tests: `packages/cli/test/rules/order-waits.test.ts`, `packages/cli/test/integration/lead-store.test.ts`, `packages/cli/test/integration/lead-run.test.ts`, `packages/cli/test/integration/release.test.ts`, `packages/cli/test/integration/lead-hand-in.test.ts`

### holds-12
A lead's wait of an outside order on a slice becomes a wait on the order that lands the feature.
- ADR: `docs/adr/0053-a-tester-fixer-finishes-a-feature.md`
- Code: `packages/cli/src/db/lead.ts` (`setLeadWaits`)
- Tests: `packages/cli/test/rules/order-waits.test.ts`, `packages/cli/test/integration/lead-store.test.ts`

### holds-13
In a factory with a lead a new order waits for the lead's run, which asks no model when there are fewer than two unfinished orders.
- ADR: `docs/adr/0038-a-new-order-waits-for-the-leads-run.md`, `docs/adr/0037-a-lead-orders-the-queue.md`
- Code: `packages/cli/src/db/lead.ts` (`heldForLead`, `claimLeadRun`, `endLeadRun`), `packages/cli/src/order.ts:58-62`, `packages/cli/src/lead-pi.ts:19-35`
- Tests: `packages/cli/test/rules/order-waits.test.ts`, `packages/cli/test/integration/lead-hand-in.test.ts`, `packages/cli/test/integration/lead-store.test.ts`, `packages/cli/test/integration/release.test.ts`, `packages/cli/test/integration/lead-run.test.ts`

### holds-14
A repository has one lead run at a time, and a run that fails or dies drops the lead's waits and lets the orders start.
- ADR: `docs/adr/0037-a-lead-orders-the-queue.md`, `docs/adr/0038-a-new-order-waits-for-the-leads-run.md`
- Code: `packages/cli/src/lead-run.ts:35-57`, `packages/cli/src/db/lead.ts` (`claimLeadRun`, `endLeadRun`), `packages/cli/src/reconcile.ts:36-38`
- Tests: `packages/cli/test/rules/order-waits.test.ts`, `packages/cli/test/integration/lead-hand-in.test.ts`, `packages/cli/test/integration/lead-store.test.ts`, `packages/cli/test/integration/lead-rerun.test.ts`, `packages/cli/test/integration/state.test.ts`

### holds-15
Cancelling an order removes the lead's waits on it and wakes the orders that nothing else holds.
- ADR: `docs/adr/0093-the-owner-confirms-feature-cancellation.md`
- Code: `packages/cli/src/db/owner-stops.ts` (`cancelOrder`)
- Tests: `packages/cli/test/rules/order-waits.test.ts`, `packages/cli/test/integration/cancel.test.ts`

**Counts:** 15 entries. Covered by unit or rules tests: 15. Covered only by integration tests: 0. Gaps: 0.

## Retries and review limits

### retries-01
A task has at most `limits.attempts` charged attempts; one that did not start, was stopped or was ended by the allowance is not charged.
- ADR: `docs/adr/0027-intake-wakes-and-the-foremans-three-tools.md`, `docs/adr/0056-owner-holds-and-uncounted-stops.md`, `docs/adr/0060-allowance-ended-attempts-are-not-charged.md`
- Code: `packages/cli/src/db/attempts.ts` (`isCharged`), `packages/cli/src/db/queue.ts` (`claimTask`)
- Tests: `packages/cli/test/rules/owner-holds.test.ts`, `packages/cli/test/integration/tools.test.ts`, `packages/cli/test/integration/wake.test.ts`, `packages/cli/test/integration/owner-stop.test.ts`, `packages/cli/test/integration/allowance-admission.test.ts`, `packages/cli/test/integration/allowance-rejection.test.ts`, `packages/cli/test/integration/release.test.ts`, `packages/cli/test/integration/cancel.test.ts`

### retries-02
An order may have `limits.attempts` failed merges since the owner's last input; the next one blocks it.
- ADR: `docs/adr/0030-merges-wait-in-line-and-a-failed-merge-is-an-event.md`
- Code: `packages/cli/src/db/merges.ts` (`recordMergeFailure`), `packages/cli/src/merge.ts:659-665`
- Tests: `packages/cli/test/integration/tools.test.ts`, `packages/cli/test/integration/outbox.test.ts`, `packages/cli/test/integration/feature-landing-2.test.ts`, `packages/cli/test/integration/owner-action.test.ts`, `packages/cli/test/integration/delegated-blockers.test.ts`

### retries-03
The third review that asks for changes since the owner's last input blocks the order with its findings.
- ADR: `docs/adr/0049-a-review-approves-each-change.md`
- Code: `packages/cli/src/db/attempts.ts` (`reviewState`), `packages/cli/src/db/tasks.ts` (`blockRejected`)
- Tests: `packages/cli/test/unit/owner-revision.test.ts` (that the owner's input starts the count again), `packages/cli/test/integration/tools.test.ts`, `packages/cli/test/integration/review.test.ts`

### retries-04
A review of a one-order feature whose findings do not fit one task blocks the order at once.
- ADR: `docs/adr/0063-one-plan-and-warm-implementers-for-a-feature.md`
- Code: `packages/cli/src/db/tasks.ts` (`blockRejected`)
- Tests: `packages/cli/test/rules/retries-01-12.test.ts`, `packages/cli/test/unit/feature-coverage.test.ts`

### retries-05
A one-order feature has one review, whose report goes to one tester-fixer whether it approves or not, and nothing is reviewed again unless the owner's input asks for it; a change that the owner sends back from the merge stop gets one more tester-fixer task and no review.
- ADR: `docs/adr/0063-one-plan-and-warm-implementers-for-a-feature.md`, `docs/adr/0091-send-back-an-order-waiting-for-the-owners-merge.md` for a change that is sent back
- Code: `packages/cli/src/db/tasks.ts` (`addReviewedTask`), `packages/cli/src/db/merges.ts` (`unverified`), `packages/cli/src/db/tasks.ts` (`endingRefusal`)
- Tests: `packages/cli/test/unit/owner-revision.test.ts` (a change that is sent back), `packages/cli/test/integration/feature-whole-review.test.ts`, `packages/cli/test/integration/feature-single-order.test.ts`

### retries-06
A review completes only if the change it read is still there, committed and clean, when it ends, and it reported `approve`, `changes_requested` or `too_large`. A newly launched review must also report valid findings.
- ADR: `docs/adr/0049-a-review-approves-each-change.md` for the first two outcomes, `docs/adr/0063-one-plan-and-warm-implementers-for-a-feature.md` for findings too large for one task; none states that the change must still be there.
- Code: `packages/cli/src/review.ts:165-173`, `packages/cli/src/attempt.ts:520-526`
- Tests: `packages/cli/test/integration/review.test.ts`

### retries-07
An approval covers one change: it survives a clean rebase and is lost by any edit.
- ADR: `docs/adr/0023-an-approval-covers-one-change.md`, `docs/adr/0049-a-review-approves-each-change.md`
- Code: `packages/cli/src/review.ts:57-92`, `packages/cli/src/merge.ts:522-528`, `packages/cli/src/db/merges.ts` (`reviewRefusal`)
- Tests: `packages/cli/test/integration/review.test.ts`, `packages/cli/test/integration/tools.test.ts`, `packages/cli/test/integration/retire-task.test.ts`, `packages/cli/test/integration/feature-branch.test.ts`, `packages/cli/test/integration/feature-landing-2.test.ts`, `packages/cli/test/integration/lane-owner-gate.test.ts`, `packages/cli/test/integration/studio-layout-lane.test.ts`
- Defect: see [D-07](#defects).

### retries-08
A review needs every task to have passed or be retired, and is not repeated for a task that it already read unless the owner or a stale approval asks.
- ADR: `docs/adr/0058-retired-failures-count-as-settled.md`; none states that a review is not repeated.
- Code: `packages/cli/src/db/tasks.ts` (`addReviewedTask`)
- Tests: `packages/cli/test/unit/owner-revision.test.ts` (no review before the owner's revision is worked on), `packages/cli/test/unit/lane-gate-coverage.test.ts`, `packages/cli/test/integration/tools.test.ts`, `packages/cli/test/integration/review.test.ts`, `packages/cli/test/integration/retire-task.test.ts`

### retries-09
A review that asks for changes, or an owner who sends the change back, leads to at most one fix task for its event.
- ADR: none states it.
- Code: `packages/cli/src/db/tasks.ts` (`addReviewedTask`)
- Tests: `packages/cli/test/unit/owner-revision.test.ts` (a change that the owner sends back), `packages/cli/test/integration/tools.test.ts`, `packages/cli/test/integration/review.test.ts`

### retries-10
A tester-fixer joins a standalone order only to fix a check that the newest merge failed.
- ADR: `docs/adr/0053-a-tester-fixer-finishes-a-feature.md`
- Code: `packages/cli/src/db/tasks.ts` (`addReviewedTask`)
- Tests: `packages/cli/test/unit/owner-revision.test.ts` (not for a change that the owner sends back), `packages/cli/test/integration/tools.test.ts`, `packages/cli/test/integration/feature-landing-2.test.ts`

### retries-11
Only the tester-fixer works on the order that lands a feature, and it gets another task only after a failed merge or the owner's input.
- ADR: `docs/adr/0053-a-tester-fixer-finishes-a-feature.md`
- Code: `packages/cli/src/db/tasks.ts` (`addReviewedTask`)
- Tests: `packages/cli/test/unit/owner-revision.test.ts` (another task after the owner's input), `packages/cli/test/integration/tools.test.ts`, `packages/cli/test/integration/feature-landing-2.test.ts`

### retries-12
The findings of a review reach the worker that fixes them word for word.
- ADR: `docs/adr/0049-a-review-approves-each-change.md`, `docs/adr/0063-one-plan-and-warm-implementers-for-a-feature.md`; both send the findings back, and neither says word for word.
- Code: `packages/cli/src/db/queue.ts` (`unstartedAttempt`), `packages/cli/src/wake.ts:217-236`, `packages/cli/src/review.ts:110-118`
- Tests: `packages/cli/test/unit/review-sections.test.ts` (the review of a one-order feature), `packages/cli/test/integration/review.test.ts`, `packages/cli/test/integration/feature-whole-review.test.ts`

### retries-13
A merge whose process died is started again behind every merge that waits, any number of times while it only waited and once after its turn came, and any death after that blocks the order unless it has merged; with layered checks it keeps its priority over diagnostics.
- ADR: `docs/adr/0040-a-dead-merge-is-started-again.md`, `docs/adr/0099-bounded-merge-priority-in-the-test-line.md` for the priority
- Code: `packages/cli/src/db/merges.ts` (`restartMerge`)
- Tests: `packages/cli/test/integration/merge-3.test.ts`, `packages/cli/test/integration/feature-landing-3.test.ts`, `packages/cli/test/integration/test-line.test.ts`, `packages/cli/test/integration/owner-action.test.ts`

### retries-14
After a failed merge, the foreman may not merge again until a later event.
- ADR: `docs/adr/0030-merges-wait-in-line-and-a-failed-merge-is-an-event.md`
- Code: `packages/cli/src/db/merges.ts` (`mergeRefusal`)
- Tests: `packages/cli/test/integration/tools.test.ts`

### retries-15
An implementer step of a standalone order or a one-order feature resumes the session before it only if that step succeeded in the same worktree, account, harness and definition and its size and minutes allow, and the last request of that step held fewer than 120,000 tokens; every other attempt starts cold.
- ADR: `docs/adr/0063-one-plan-and-warm-implementers-for-a-feature.md`, `docs/adr/0152-cap-implementer-resume-context.md`
- Code: `packages/cli/src/session.ts` (`unfit`, `chooseSession`)
- Tests: `packages/cli/test/rules/retries-13-23.test.ts`, `packages/cli/test/integration/implementer-session.test.ts`, `packages/cli/test/integration/feature-whole-review.test.ts`, `packages/cli/test/integration/feature-single-order.test.ts`

### retries-16
A task that proves something starts on the current target, unless its worktree is dirty or already holds a conflict; a conflict stays in the worktree for the worker, and a file that still holds a marker is not committed.
- ADR: `docs/adr/0030-merges-wait-in-line-and-a-failed-merge-is-an-event.md`
- Code: `packages/cli/src/start.ts:392-403`, `packages/wt/src/index.ts:220-231`
- Tests: `packages/cli/test/integration/conflict.test.ts`, `packages/wt/test/integration/wt.test.ts`, `packages/cli/test/integration/feature-landing-2.test.ts`, `packages/cli/test/integration/feature-branch.test.ts`, `packages/cli/test/integration/merge-2.test.ts`

### retries-17
A review does not start on an unresolved conflict or on uncommitted changes.
- ADR: none states it.
- Code: `packages/cli/src/start.ts:394-397`
- Tests: `packages/cli/test/integration/review.test.ts`; the refusal on a conflict has no test.

### retries-18
A check that passes its time limit fails, and its whole process group is killed.
- ADR: `docs/adr/0033-a-worker-runs-checks-and-a-pass-is-proof.md`; none states that the group is killed.
- Code: `packages/cli/src/checks.ts:342`, `packages/cli/src/checks.ts:357-398`, `packages/cli/src/checks.ts:425`
- Tests: `packages/cli/test/integration/proofs.test.ts`, `packages/cli/test/integration/check.test.ts`, `packages/cli/test/integration/test-line.test.ts`, `packages/cli/test/integration/release-prepare.test.ts`

### retries-19
A retry under a grant counts against the grant's retries and does not start the count of failed merges again.
- ADR: none states it; `docs/adr/0078-delegated-factory-authority.md` only gives a grant limits.
- Code: `packages/cli/src/delegation.ts:322-326`, `packages/cli/src/db/orders.ts` (`isOwnerInput`)
- Tests: `packages/cli/test/integration/delegated-blockers.test.ts`, `packages/cli/test/integration/autopilot-lifecycle.test.ts`, `packages/cli/test/integration/supervision-recovery.test.ts`

### retries-20
A review after one that asked for changes, or while a change that the owner sent back is open, gets the previous report in full (through a file of the run folder when it has finding records) and the diff since the commit that it read, inline or through a patch file; when that commit is unknown or gone, the brief says so and guesses none. The review of a one-order feature gets neither. A repeat review gets the changed files list in place of the whole diff only when the previous report has finding records and its commit is still there; else, and for a home patch, it gets the whole diff.
- ADR: `docs/adr/0086-follow-up-reviews-check-findings-and-fixes.md`, `docs/adr/0091-send-back-an-order-waiting-for-the-owners-merge.md` for a change that is sent back, `docs/adr/0151-bound-review-and-tester-fixer-briefs.md`
- Code: `packages/cli/src/start.ts:430-437`, `packages/cli/src/review.ts:175-180`, `packages/cli/src/review.ts:193-227`
- Tests: `packages/cli/test/unit/review-sections.test.ts`, `packages/cli/test/integration/review.test.ts`, `packages/cli/test/integration/owner-action.test.ts`

### retries-21
What the owner wrote when they sent a change back from the merge stop reaches every later review word for word, and in a one-order feature the tester-fixer.
- ADR: `docs/adr/0091-send-back-an-order-waiting-for-the-owners-merge.md`
- Code: `packages/cli/src/db/owner-gates.ts` (`ownerRevisions`), `packages/cli/src/start.ts:418`, `packages/cli/src/start.ts:427-428`, `packages/cli/src/start.ts:438-439`, `packages/cli/src/review.ts:110-118`, `packages/cli/src/review.ts:182-191`
- Tests: `packages/cli/test/unit/review-sections.test.ts`, `packages/cli/test/unit/owner-revision.test.ts` (that the exact words are recorded), `packages/cli/test/integration/owner-action.test.ts`, `packages/cli/test/integration/feature-whole-review.test.ts`

### retries-22
Apart from the check of a new review's finding records, only `churn report` reads the kind of a finding: it counts each required finding of a known kind, from a review's finding records, or from the lines of its summary where it has none, in every review of the window that did not approve, and counts a review without one apart.
- ADR: `docs/adr/0096-count-recorded-review-finding-kinds.md`
- Code: `packages/cli/src/report.ts:19-25`, `packages/cli/src/report.ts:201-202`, `packages/cli/src/report.ts:254-255`, `packages/cli/src/db/reporting.ts` (`reportRecords`)
- Tests: `packages/cli/test/unit/report-records.test.ts`, `packages/cli/test/integration/report.test.ts`

### retries-23
A rebase that fails because of local changes that Git names is logged with what the worktree looked like, and is tried once more within the same time limit, only if no rebase was open before and the worktree is clean at the commit it had.
- ADR: none states it.
- Code: `packages/wt/src/index.ts:267-280`, `packages/wt/src/index.ts:341-386`
- Tests: `packages/wt/test/integration/wt.test.ts`

**Counts:** 23 entries. Covered by unit or rules tests: 12. Covered only by integration tests: 11. Gaps: 0.

## Landing

### landing-01
An order merges only when it is open, has a task, and every task has passed or is retired; the owner may also merge a blocked one.
- ADR: `docs/adr/0028-a-merge-lands-the-proved-commit.md`, `docs/adr/0030-merges-wait-in-line-and-a-failed-merge-is-an-event.md`, `docs/adr/0058-retired-failures-count-as-settled.md`
- Code: `packages/cli/src/db/merges.ts` (`mergeRefusal`)
- Tests: `packages/cli/test/integration/tools.test.ts`, `packages/cli/test/integration/merge.test.ts`, `packages/cli/test/integration/retire-task.test.ts`, `packages/cli/test/integration/release.test.ts`, `packages/cli/test/integration/lane-landing.test.ts`, `packages/cli/test/integration/owner-action.test.ts`, `packages/cli/test/rules/landing-01-15.test.ts` (landing-01)

### landing-02
In a factory with a review stage, a standalone order or a slice merges only if its latest review approves and no later task committed.
- ADR: `docs/adr/0049-a-review-approves-each-change.md`, `docs/adr/0053-a-tester-fixer-finishes-a-feature.md`
- Code: `packages/cli/src/db/merges.ts` (`reviewRefusal`), `packages/cli/src/merge.ts:522-528`
- Tests: `packages/cli/test/integration/tools.test.ts`, `packages/cli/test/integration/review.test.ts`, `packages/cli/test/integration/retire-task.test.ts`, `packages/cli/test/integration/feature-branch.test.ts`, `packages/cli/test/integration/release.test.ts`
- Defect: see [D-07](#defects).

### landing-03
An order has at most one merge under way.
- ADR: `docs/adr/0039-the-roster-shows-every-merge.md`
- Code: `packages/cli/src/db/merges.ts` (`mergeRefusal`), `packages/cli/src/db/merges.ts` (`addMerge`)
- Tests: `packages/cli/test/integration/tools.test.ts`, `packages/cli/test/integration/merge-3.test.ts`, `packages/cli/test/integration/merge-2.test.ts`

### landing-04
What lands is exactly the commit that was rebased and proved, by a fast-forward, and only if the worktree did not change during the checks.
- ADR: `docs/adr/0028-a-merge-lands-the-proved-commit.md`; none states the part about the worktree.
- Code: `packages/cli/src/merge.ts:458-575`
- Tests: `packages/cli/test/integration/merge.test.ts`, `packages/cli/test/integration/test-line.test.ts`, `packages/cli/test/integration/review.test.ts`, `packages/cli/test/integration/merge-candidate-checks.test.ts`, `packages/cli/test/integration/merge-2.test.ts`, `packages/cli/test/integration/merge-3.test.ts`, `packages/cli/test/integration/layered-merge.test.ts`, `packages/cli/test/integration/feature-landing.test.ts`, `packages/cli/test/integration/feature-whole-review.test.ts`, `packages/cli/test/integration/project-home-landing.test.ts`, `packages/wt/test/integration/wt.test.ts`; a worktree that changes during the checks has no test.

### landing-05
When the target moves during a merge, the merge rebases and proves again.
- ADR: `docs/adr/0028-a-merge-lands-the-proved-commit.md`
- Code: `packages/cli/src/merge.ts:458-473`, `packages/cli/src/merge.ts:541`, `packages/cli/src/merge.ts:571`
- Tests: `packages/cli/test/integration/merge.test.ts`, `packages/cli/test/integration/merge-candidate-checks.test.ts`, `packages/cli/test/integration/project-home-approval.test.ts`

### landing-06
A merge gives up after the target moved during four tries.
- ADR: `docs/adr/0028-a-merge-lands-the-proved-commit.md`
- Code: `packages/cli/src/merge.ts:38`, `packages/cli/src/merge.ts:458`, `packages/cli/src/merge.ts:577`
- Tests: gap

### landing-07
A worktree with uncommitted changes or an unresolved conflict does not land.
- ADR: `docs/adr/0030-merges-wait-in-line-and-a-failed-merge-is-an-event.md` for a conflict; none states the part about uncommitted changes.
- Code: `packages/cli/src/merge.ts:448-449`
- Tests: `packages/cli/test/rules/landing-01-15.test.ts` (landing-07), `packages/cli/test/integration/lead-rerun.test.ts`, `packages/cli/test/integration/owner-action.test.ts`

### landing-08
In an order that has a foreman, a merge that a conflict, a failed check or a needed review stops becomes an event with its cause, as long as failed merges are left; every other failure, and every one without a foreman, blocks the order.
- ADR: `docs/adr/0030-merges-wait-in-line-and-a-failed-merge-is-an-event.md`, `docs/adr/0049-a-review-approves-each-change.md`
- Code: `packages/cli/src/merge.ts:647-668`, `packages/cli/src/merge.ts:691-698`
- Tests: `packages/cli/test/rules/landing-01-15.test.ts` (landing-08), `packages/cli/test/integration/merge.test.ts`, `packages/cli/test/integration/merge-2.test.ts`, `packages/cli/test/integration/merge-3.test.ts`, `packages/cli/test/integration/feature-landing.test.ts`, `packages/cli/test/integration/feature-landing-2.test.ts`, `packages/cli/test/integration/tools.test.ts`, `packages/cli/test/integration/feature-branch.test.ts`, `packages/cli/test/integration/owner-action.test.ts`, `packages/cli/test/integration/lead-rerun.test.ts`, `packages/cli/test/integration/studio-layout-lane.test.ts`, `packages/cli/test/integration/merge-candidate-checks.test.ts`, `packages/cli/test/integration/periodic-full-check-run.test.ts`

### landing-09
Only the owner's merge lands a change to a protected path, by the patterns of the main checkout's definition or, with a project home, of its approved commit.
- ADR: `docs/adr/0030-merges-wait-in-line-and-a-failed-merge-is-an-event.md`, `docs/adr/0070-home-approval-and-landing-proofs.md`
- Code: `packages/cli/src/merge.ts:398-406`, `packages/cli/src/merge.ts:487-493`
- Tests: `packages/cli/test/integration/merge-2.test.ts`, `packages/cli/test/integration/merge-3.test.ts`, `packages/cli/test/rules/landing-01-15.test.ts` (landing-09), `packages/cli/test/integration/feature-branch.test.ts`, `packages/cli/test/integration/feature-landing-3.test.ts`, `packages/cli/test/integration/feature-whole-review.test.ts`, `packages/cli/test/integration/owner-action.test.ts`, `packages/cli/test/integration/lane-landing.test.ts`, `packages/cli/test/integration/delegated-hand-in.test.ts`, `packages/cli/test/integration/autopilot-lifecycle.test.ts`

### landing-10
Without a project home, only the owner's merge lands a change to the declared checks on the default branch, and every check then runs afresh, as the commit declares it, with the removed ones as the target declares them.
- ADR: `docs/adr/0062-prove-check-changes-from-the-landing-commit.md`
- Code: `packages/cli/src/merge.ts:318-369`, `packages/cli/src/merge.ts:504-518`, `packages/cli/src/checks.ts:162-179`
- Tests: `packages/cli/test/integration/merge-candidate-checks.test.ts`, `packages/cli/test/integration/layered-merge.test.ts`, `packages/cli/test/integration/lane-landing.test.ts`

### landing-11
With layered checks, an ordinary merge runs every declared check except those of level `full`, whatever a task names, and of a `full` check with `runFiles` only the files that the landing adds or changes, each with a proof of its own on the commit that lands.
- ADR: `docs/adr/0084-layered-checks.md`, `docs/adr/0094-run-changed-full-check-files-before-landing.md`
- Code: `packages/cli/src/merge.ts:171-242`, `packages/cli/src/checks.ts:101-106`
- Tests: `packages/cli/test/rules/landing-01-15.test.ts`, `packages/cli/test/integration/layered-merge.test.ts`

### landing-12
Without a project home, a change of the switch or of a check's level reaches the default branch only by the owner's merge, with every check run, those of level `full` too.
- ADR: `docs/adr/0084-layered-checks.md`
- Code: `packages/cli/src/checks.ts:162-179`, `packages/cli/src/merge.ts:504-518`
- Tests: `packages/cli/test/integration/layered-merge.test.ts`

### landing-13
Without layered checks, a merge into the default branch in a factory with worker-limited checks runs every declared check on the landing commit, and a worker's pass does not count.
- ADR: `docs/adr/0048-named-tests-at-the-station-full-checks-at-merge.md`
- Code: `packages/cli/src/merge.ts:174-213`, `packages/cli/src/db/proofs.ts` (`hasPassingProof`)
- Tests: `packages/cli/test/integration/merge-3.test.ts`, `packages/cli/test/integration/check.test.ts`, `packages/cli/test/integration/layered-merge.test.ts`, `packages/cli/test/integration/merge-candidate-checks.test.ts`

### landing-14
The foreman lands no order that no check can prove; only the owner may.
- ADR: `docs/adr/0041-an-unchecked-order-is-proved-by-every-check.md`
- Code: `packages/cli/src/merge.ts:187-192`
- Tests: `packages/cli/test/rules/landing-01-15.test.ts` (landing-14), `packages/cli/test/integration/layered-merge.test.ts`, `packages/cli/test/integration/owner-action.test.ts`

### landing-15
At the foreman's merge, an order whose tasks name no check is proved by every declared check, and a check that failed once stays required, except one of level `full` with layered checks or one of another lane.
- ADR: `docs/adr/0041-an-unchecked-order-is-proved-by-every-check.md`, `docs/adr/0084-layered-checks.md`; none states the part about another lane.
- Code: `packages/cli/src/merge.ts:187-201`
- Tests: `packages/cli/test/integration/merge-2.test.ts`, `packages/cli/test/integration/merge-3.test.ts`, `packages/cli/test/integration/layered-merge.test.ts`

### landing-16
Without a project home, a check that a task names and the factory no longer declares stops the merge; with one, it is dropped.
- ADR: `docs/adr/0048-named-tests-at-the-station-full-checks-at-merge.md`, `docs/adr/0070-home-approval-and-landing-proofs.md`
- Code: `packages/cli/src/merge.ts:168-170`, `packages/cli/src/merge.ts:234`, `packages/cli/src/merge.ts:349-350`
- Tests: gap

### landing-17
A slice lands on its feature's branch only with an approved review, and runs no check there.
- ADR: `docs/adr/0052-slices-land-on-a-feature-branch.md`
- Code: `packages/cli/src/merge.ts:408-426`, `packages/cli/src/merge.ts:522-539`
- Tests: `packages/cli/test/integration/feature-branch.test.ts`, `packages/cli/test/integration/feature-landing.test.ts`, `packages/cli/test/integration/merge-candidate-checks.test.ts`

### landing-18
The whole feature passes the full gate when it lands on the default branch.
- ADR: `docs/adr/0053-a-tester-fixer-finishes-a-feature.md`, `docs/adr/0063-one-plan-and-warm-implementers-for-a-feature.md`
- Code: `packages/cli/src/merge.ts:174-180`
- Tests: `packages/cli/test/integration/feature-landing.test.ts`, `packages/cli/test/integration/feature-landing-2.test.ts`, `packages/cli/test/integration/feature-landing-3.test.ts`, `packages/cli/test/integration/feature-whole-review.test.ts`, `packages/cli/test/integration/merge-candidate-checks.test.ts`, `packages/cli/test/integration/lane-landing.test.ts`

### landing-19
When a merge killed after its fast-forward runs again, it records the order as merged at the commit that landed: a slice from its own record while its branch and the feature branch allow, and an order that lands on the default branch from the record made just before the fast-forward, however far the target has advanced, if the order is not cancelled, the recorded attempt is still its newest, its branch is still at the recorded commit and the target still exists and holds that commit. That second recovery runs no rebase or check and asks for no approval, because it finishes a landing and authorizes none.
- ADR: `docs/adr/0052-slices-land-on-a-feature-branch.md:31` for a slice; `docs/adr/0089-record-default-branch-merge-recovery.md` (proposed) for the default branch; `docs/adr/0040-a-dead-merge-is-started-again.md:26` for finishing without the owner.
- Code: `packages/cli/src/merge.ts:450-456` and `packages/cli/src/merge.ts:553-554` for a slice; `packages/cli/src/merge.ts:555-559`, `packages/cli/src/merge.ts:580-593`, `packages/cli/src/merge.ts:632-633` and `packages/cli/src/db/metrics.ts` (`setDefaultLanding`, `defaultLanding`) for the default branch
- Tests: `packages/cli/test/rules/landing-16-30.test.ts` for recovery and the ordinary merge before fast-forward. `packages/cli/test/integration/feature-branch.test.ts` for a slice. `packages/cli/test/integration/feature-whole-review.test.ts` for the default branch: "a standalone merge killed after main moves is finished by reconcile, target unmoved", "a one-order feature merge killed after main moves is finished by reconcile, target advanced", "a fast-forward that fails after main moved keeps its record for the next merge", and "a merge killed before main moves takes the guarded path again, also when the recorded target is gone". Owner-gated orders, legacy landing orders and layered checks share this path but have no direct crash test.
- Defect: see [D-10](#defects).

### landing-20
Merges into the default branch take turns in the project's test line in the order in which they were asked, and a slice takes no turn. With layered checks a waiting merge goes ahead of the waiting diagnostics, but at most two merges are granted the turn ahead of the oldest one; without them the whole line keeps the order of asking.
- ADR: `docs/adr/0030-merges-wait-in-line-and-a-failed-merge-is-an-event.md`, `docs/adr/0050-each-project-has-one-test-line.md`, `docs/adr/0099-bounded-merge-priority-in-the-test-line.md` for the order between merges and diagnostics
- Code: `packages/cli/src/db/test-line.ts` (`grantOrder`, `grantTurn`, `joinLine`), `packages/cli/src/db/merges.ts` (`addMerge`), `packages/cli/src/merge.ts:617-626`, `packages/cli/src/test-line.ts:185-207`
- Tests: `packages/cli/test/integration/test-line.test.ts`, `packages/cli/test/rules/landing-16-30.test.ts` (landing-20), `packages/cli/test/integration/merge-2.test.ts`, `packages/cli/test/integration/merge-3.test.ts`, `packages/cli/test/integration/feature-branch.test.ts`, `packages/cli/test/integration/feature-landing.test.ts`, `packages/cli/test/integration/lane-landing.test.ts`, `packages/cli/test/integration/move.test.ts`, `packages/cli/test/integration/feature-landing-3.test.ts`

### landing-21
Each project has its own test line with one turn at a time, and a dead runner gives up its turn only when nothing of its check runs.
- ADR: `docs/adr/0050-each-project-has-one-test-line.md`
- Code: `packages/cli/src/test-line.ts:82-241`
- Tests: `packages/cli/test/integration/test-line.test.ts`

### landing-22
A tester-fixer's `churn check` takes a turn in the test line, except for the typecheck; with layered checks only a check of level `full` does, for any worker, and `integration` at any level for the integration worker and for another implementer that runs named files of it.
- ADR: `docs/adr/0053-a-tester-fixer-finishes-a-feature.md`, which replaces that part of 0050, `docs/adr/0084-layered-checks.md`, `docs/adr/0085-periodic-full-checks-and-integration-repairs.md` for the integration worker, and `docs/adr/0094-run-changed-full-check-files-before-landing.md` for the other implementer
- Code: `packages/cli/src/check.ts:47-70`, `packages/cli/src/start.ts:494-496`
- Tests: `packages/cli/test/integration/check.test.ts`, `packages/cli/test/integration/layered-station.test.ts`, `packages/cli/test/integration/integration-worker.test.ts`, `packages/cli/test/integration/feature-landing.test.ts`, `packages/cli/test/integration/feature-landing-3.test.ts`

### landing-23
With the merge policy `manual`, a finished order waits for the owner to merge it.
- ADR: `docs/adr/0028-a-merge-lands-the-proved-commit.md`
- Code: `packages/cli/src/wake.ts:84`, `packages/cli/src/wake.ts:414-436`
- Tests: `packages/cli/test/rules/landing-16-30.test.ts` (landing-23), `packages/cli/test/integration/tools.test.ts`

### landing-24
`churn full-check` runs every declared check on a copy of one commit, takes no turn and gives no proof for a merge; with layered checks off it records nothing, and with them on it claims the project's one full run, opts the project in and stores its result, which can change the status of the default branch and draft a repair.
- ADR: `docs/adr/0084-layered-checks.md`; with layered checks on, `docs/adr/0085-periodic-full-checks-and-integration-repairs.md` replaces its part that nothing is recorded.
- Code: `packages/cli/src/full-check.ts:127-234`, `packages/cli/src/periodic-full-checks.ts:200-216`
- Tests: `packages/cli/test/integration/layered-full-check.test.ts`, `packages/cli/test/integration/periodic-full-check-run.test.ts`, `packages/cli/test/integration/full-check-status.test.ts`

### landing-25
In a genuinely empty merge, one with no recorded landing to finish, an order whose rebased head is the target runs no check at a full gate, and ends as merged only if every approval of the exact change that it needs, by its review or at its owner gate, was of an empty change.
- ADR: `docs/adr/0041-an-unchecked-order-is-proved-by-every-check.md`, `docs/adr/0048-named-tests-at-the-station-full-checks-at-merge.md`, `docs/adr/0049-a-review-approves-each-change.md:26` for the approval; none states the case of an empty change. The order that lands a feature and a one-order feature need no review of the exact change.
- Code: `packages/cli/src/merge.ts:181`, `packages/cli/src/merge.ts:429-442`, `packages/cli/src/merge.ts:519-528`, `packages/cli/src/merge.ts:555-559`, `packages/cli/src/review.ts:57-63`
- Tests: `packages/cli/test/integration/merge-2.test.ts`, `packages/cli/test/integration/merge-3.test.ts`, `packages/cli/test/integration/periodic-full-check-run.test.ts`, all for an order that needs no review. `packages/cli/test/rules/landing-16-30.test.ts`, "landing-25 without a recorded landing, a branch that main already holds needs the approval of an empty change", covers a reviewed standalone order with no landing record. An empty merge at an owner gate has no test.
- Defect: see [D-10](#defects), for an order whose own commit had already landed.

### landing-26
When an order waits for the owner's merge, a reply is no approval: it sends the change back, and no merge passes until a later task has revised it and, where the order had a review and is neither a one-order feature nor a landing order, a later review has read it.
- ADR: `docs/adr/0091-send-back-an-order-waiting-for-the-owners-merge.md`
- Code: `packages/cli/src/db/owner-gates.ts` (`addInput`), `packages/cli/src/db/owner-gates.ts` (`openRevision`, `revisionRefusal`), `packages/cli/src/db/merges.ts` (`mergeRefusal`)
- Tests: `packages/cli/test/unit/owner-revision.test.ts`, `packages/cli/test/integration/owner-action.test.ts`, `packages/cli/test/integration/feature-whole-review.test.ts`

### landing-27
With a project home, a merge runs under the home's approved commit as it is at the landing; when the approval moves during the checks, the merge proves again under the new one.
- ADR: `docs/adr/0070-home-approval-and-landing-proofs.md`
- Code: `packages/cli/src/merge.ts:205-222`, `packages/cli/src/merge.ts:465-470`, `packages/cli/src/merge.ts:542-544`
- Tests: `packages/cli/test/integration/project-home-approval.test.ts`, `packages/cli/test/integration/lane-landing.test.ts`, `packages/cli/test/integration/project-home-landing.test.ts`

### landing-28
With a project home whose approved merge policy is manual, a merge that the foreman asked for earlier does not land.
- ADR: `docs/adr/0070-home-approval-and-landing-proofs.md`
- Code: `packages/cli/src/merge.ts:499-502`
- Tests: gap

### landing-29
An order that returns a patch of a project home lands nothing: it ends with the patch, and only the owner applies it.
- ADR: `docs/adr/0070-home-approval-and-landing-proofs.md`, `docs/adr/0073-interactive-approval-of-home-patches.md`
- Code: `packages/cli/src/db/merges.ts` (`mergeRefusal`), `packages/cli/src/db/home-patches.ts` (`completeHomePatch`)
- Tests: `packages/cli/test/integration/project-home-adaptation.test.ts`, `packages/cli/test/integration/project-home-approval.test.ts`

### landing-30
The foreman lands a delegated order only while its grant is live and every changed path is inside the grant; else only the owner merges it.
- ADR: `docs/adr/0078-delegated-factory-authority.md`
- Code: `packages/cli/src/delegated-hand-in.ts:41-59`, `packages/cli/src/merge.ts:494-498`, `packages/cli/src/merge.ts:545-549`
- Tests: `packages/cli/test/integration/delegated-hand-in.test.ts`

### landing-31
After the first, the owner approves a commit of a project home only by an interactive yes, or for an existing commit by `--yes` with its full SHA, only if nothing moved meanwhile, and with changed checks only after every check passes.
- ADR: `docs/adr/0070-home-approval-and-landing-proofs.md`, `docs/adr/0073-interactive-approval-of-home-patches.md`
- Code: `packages/cli/src/home.ts:332-334`, `packages/cli/src/home.ts:370`, `packages/cli/src/home.ts:480`, `packages/cli/src/home.ts:596-606`
- Tests: `packages/cli/test/integration/project-home-approval.test.ts`, `packages/cli/test/integration/lane-landing.test.ts`

### landing-32
After a landing, the branch is deleted only if all its commits landed.
- ADR: none states it.
- Code: `packages/cli/src/merge.ts:595-603`, `packages/cli/src/merge.ts:684-688`
- Tests: `packages/cli/test/integration/feature-branch.test.ts`, `packages/cli/test/integration/project-home-landing.test.ts`, `packages/cli/test/integration/onboard-landing.test.ts`, `packages/cli/test/integration/merge.test.ts`, `packages/cli/test/integration/merge-2.test.ts`, `packages/cli/test/integration/merge-3.test.ts`, `packages/cli/test/integration/project-home-approval.test.ts`, `packages/cli/test/integration/project-home-adaptation.test.ts`, `packages/wt/test/integration/wt.test.ts`; only the last covers a branch that is kept.

### landing-33
With layered checks on, only Churn's own landing that moves the default branch counts toward a full run, and once: a slice's landing, an order that lands nothing, a failed merge, an outside commit and a replay do not count, and one whose merge was killed counts if the branch holds its commit.
- ADR: `docs/adr/0085-periodic-full-checks-and-integration-repairs.md`; none states the case of a killed merge.
- Code: `packages/cli/src/merge.ts:561-569`, `packages/cli/src/merge.ts:675-683`, `packages/cli/src/periodic-full-checks.ts:24-42`, `packages/cli/src/db/runtime-waits.ts` (`addPendingLanding`, `pendingLandings`, `setLandingLanded`, `dropPendingLanding`), `packages/cli/src/db/merges.ts` (`setMerged`)
- Tests: `packages/cli/test/integration/periodic-full-check-run.test.ts`

### landing-34
Every `fullEveryMerges` counted landings, 10 unless the factory declares another positive integer, start one run of every declared check, those of the lanes too, on the tip of the default branch, and no landing waits for it.
- ADR: `docs/adr/0085-periodic-full-checks-and-integration-repairs.md`
- Code: `packages/cli/src/periodic-full-checks.ts:44-55`, `packages/cli/src/db/full-runs.ts` (`isFullRunDue`), `packages/cli/src/full-check.ts:251-285`, `packages/definition/src/load.ts:130-135`
- Tests: `packages/definition/test/unit/layered-check-definition.test.ts` (only the default of 10), `packages/definition/test/integration/periodic-full-check-definition.test.ts` (the number), `packages/cli/test/integration/periodic-full-check-run.test.ts` (the run)

### landing-35
A project has at most one full run at a time, a manual one included: a second `churn full-check` is refused, and landings meanwhile count toward the next periodic run.
- ADR: `docs/adr/0085-periodic-full-checks-and-integration-repairs.md`
- Code: `packages/cli/src/db/migrations.ts` (`full_check_running`), `packages/cli/src/db/full-runs.ts` (`isFullRunDue`), `packages/cli/src/db/full-runs.ts` (`claimRun`)
- Tests: `packages/cli/test/integration/periodic-full-check-run.test.ts`

### landing-36
A periodic run whose process died is started once more on the same commit, and after a second death it ends as interrupted and its landings stay spent; a dead manual run is not started again.
- ADR: `docs/adr/0085-periodic-full-checks-and-integration-repairs.md`; none states the part about a manual run.
- Code: `packages/cli/src/reconcile.ts:86-91`, `packages/cli/src/db/full-runs.ts` (`recoverRun`), `packages/cli/src/full-check.ts:264-265`
- Tests: `packages/cli/test/integration/periodic-full-check-run.test.ts`; a dead manual run has no test.

### landing-37
A full run gives no verdict when its checks changed the copy, or when none failed but a signal ended one or the shell could not start it, and it then changes no status and opens no failing period.
- ADR: `docs/adr/0085-periodic-full-checks-and-integration-repairs.md`
- Code: `packages/cli/src/full-check.ts:110-125`, `packages/cli/src/full-check.ts:172-178`, `packages/cli/src/periodic-full-checks.ts:200-203`
- Tests: `packages/cli/test/integration/periodic-full-check-run.test.ts`

### landing-38
The order of commits on the default branch, not of completion, decides its full-check status: a result for an ancestor of the newest judged commit or of the opt-in tip, or for a commit off the branch, changes nothing, the later result for the same commit wins, and a failure keeps the last pass.
- ADR: `docs/adr/0085-periodic-full-checks-and-integration-repairs.md`
- Code: `packages/cli/src/periodic-full-checks.ts:196-216`, `packages/cli/src/db/full-runs.ts` (`applyFullPass`, `applyFullFailure`)
- Tests: `packages/cli/test/integration/periodic-full-check-run.test.ts`, `packages/cli/test/integration/full-check-status.test.ts`

### landing-39
A project opts in at the tip of the default branch when Churn first sees the switch on, and turning the switch off forgets that tip, the count and the open failing period.
- ADR: `docs/adr/0085-periodic-full-checks-and-integration-repairs.md`
- Code: `packages/cli/src/periodic-full-checks.ts:33-48`, `packages/cli/src/db/full-runs.ts` (`optInFullChecks`, `optOutFullChecks`), `packages/cli/src/db/runtime-waits.ts` (`addPendingLanding`)
- Tests: `packages/cli/test/integration/periodic-full-check-run.test.ts`; that the open failing period is forgotten has no test.
- Defect: see [D-11](#defects).

### landing-40
Each failing period gets one repair draft, an external request in the lane `integration` that names the failing range, and it waits for the owner: no grant can hand it in.
- ADR: `docs/adr/0085-periodic-full-checks-and-integration-repairs.md`, `docs/adr/0081-one-factory-can-declare-lanes.md`
- Code: `packages/cli/src/periodic-full-checks.ts:154-215`, `packages/cli/src/db/full-runs.ts` (`applyFullFailure`, `setPeriodRequest`, `isRepairRequest`), `packages/cli/src/delegated-hand-in.ts:189-200`
- Tests: `packages/cli/test/integration/full-check-repair-draft.test.ts`

### landing-41
Without a project home, only the owner's merge lands the order of a lane definition, which the draft that was handed in for it says it is, even when no protected path changes.
- ADR: `docs/adr/0087-author-lane-definitions-through-intake.md`
- Code: `packages/cli/src/merge.ts:474-486`, `packages/cli/src/db/requests.ts` (`laneDefinitionOf`)
- Tests: `packages/cli/test/integration/merge-candidate-checks.test.ts`, `packages/cli/test/integration/lane-intake.test.ts`

### landing-42
In Churn's own repository, no change lands in which two ADRs have the same number, or an ADR and its index row do not match.
- ADR: none states the check; `docs/adr/0098-reserve-adr-numbers-at-hand-in.md` relies on it, and `docs/adr/README.md:7` says that numbers are never reused.
- Code: `packages/cli/test/unit/adr-index.test.ts:12-32`, which the `unit` check runs on the commit that lands; no runtime code enforces it.
- Tests: `packages/cli/test/unit/adr-index.test.ts`

### landing-43
Without a project home, the order of a lane definition lands only the edit that was handed in: the lane is added, changed or removed as proposed, and the factory-wide checks stay as they are, also for the owner's merge.
- ADR: `docs/adr/0087-author-lane-definitions-through-intake.md`
- Code: `packages/cli/src/merge.ts:371-396`, `packages/cli/src/merge.ts:474-480`
- Tests: `packages/cli/test/unit/lane-edit.test.ts`, `packages/cli/test/integration/merge-candidate-checks.test.ts`

**Counts:** 43 entries. Covered by unit or rules tests: 14. Covered only by integration tests: 26. Gaps: 3 (landing-06, landing-16, landing-28).

## Allowance

### allowance-01
The use of a window at `slowPercent` or above is slow and at `holdPercent` or above is hold, and hold wins over slow.
- ADR: `docs/adr/0059-admit-workers-by-subscription-allowance.md`
- Code: `packages/cli/src/allowance.ts:115-134`
- Tests: `packages/cli/test/integration/allowance.test.ts`, `packages/cli/test/integration/allowance-admission.test.ts`, `packages/cli/test/integration/dashboard-data.test.ts`, `packages/cli/test/integration/hold-roster.test.ts`

### allowance-02
`slowPercent` is 80 and `holdPercent` 95 unless the user config says otherwise, and `slowPercent` must be below `holdPercent`.
- ADR: `docs/adr/0059-admit-workers-by-subscription-allowance.md`
- Code: `packages/definition/src/user-config.ts:74-78`
- Tests: `packages/definition/test/unit/user-config.test.ts`

### allowance-03
A reading that is missing, failed, incomplete or older than 5 minutes is slow, never open, and stays hold while a recorded hold applies.
- ADR: `docs/adr/0059-admit-workers-by-subscription-allowance.md`
- Code: `packages/cli/src/allowance.ts:18`, `packages/cli/src/allowance.ts:104-107`, `packages/cli/src/allowance.ts:131-133`
- Tests: `packages/cli/test/integration/allowance.test.ts`, `packages/cli/test/integration/dashboard-data.test.ts`

### allowance-04
A window of one model counts only for workers on a model of that family.
- ADR: `docs/adr/0059-admit-workers-by-subscription-allowance.md`
- Code: `packages/cli/src/allowance.ts:122`, `packages/cli/src/allowance.ts:127`, `packages/cli/src/allowance.ts:254-257`
- Tests: `packages/cli/test/integration/allowance.test.ts`, `packages/cli/test/integration/allowance-admission.test.ts`, `packages/cli/test/integration/hold-roster.test.ts`, `packages/cli/test/integration/dashboard-data.test.ts`

### allowance-05
A hold ends only by a reading taken after it began and after its reset, with the use below the threshold; another reading may extend it but never shortens it.
- ADR: `docs/adr/0059-admit-workers-by-subscription-allowance.md`, `docs/adr/0060-allowance-ended-attempts-are-not-charged.md`; none states the part about another reading.
- Code: `packages/cli/src/allowance.ts:31-40`, `packages/cli/src/allowance.ts:109-112`, `packages/cli/src/allowance.ts:142-160`
- Tests: `packages/cli/test/integration/allowance.test.ts`, `packages/cli/test/integration/allowance-admission.test.ts`, `packages/cli/test/integration/allowance-rejection.test.ts`, `packages/cli/test/integration/hold-roster.test.ts`

### allowance-06
The provider is asked at most once a minute for an account, and callers at the same time share one answer.
- ADR: `docs/adr/0059-admit-workers-by-subscription-allowance.md`; none states the sharing.
- Code: `packages/cli/src/allowance.ts:20-23`, `packages/cli/src/allowance.ts:62-75`
- Tests: `packages/cli/test/integration/allowance.test.ts`

### allowance-07
The provider is asked only for an account that may run in the repository; for another, no secret is read and no file is written.
- ADR: `docs/adr/0059-admit-workers-by-subscription-allowance.md`; none states the part about secrets and files.
- Code: `packages/cli/src/allowance.ts:59-60`, `packages/agents/src/claude-usage.ts:30-31`
- Tests: `packages/cli/test/integration/allowance.test.ts`, `packages/agents/test/integration/claude-usage.test.ts`

### allowance-08
The stored allowance is private to the user, holds only known fields and keeps every concurrent write.
- ADR: `docs/adr/0059-admit-workers-by-subscription-allowance.md` for the fields; none states the rest.
- Code: `packages/cli/src/allowance.ts:162-252`
- Tests: `packages/cli/test/integration/allowance.test.ts`

### allowance-09
On hold no new worker that the held window applies to starts: the foreman's start queues without blocking its order, and a direct start is refused and leaves nothing.
- ADR: `docs/adr/0059-admit-workers-by-subscription-allowance.md`
- Code: `packages/cli/src/db/attempt-claims.ts` (`allowanceRefusal`), `packages/cli/src/db/attempt-claims.ts` (`claimAttempt`), `packages/cli/src/db/queue.ts` (`claimTask`), `packages/cli/src/start.ts:621-627`
- Tests: `packages/cli/test/integration/allowance-admission.test.ts`, `packages/cli/test/integration/delegated-spend.test.ts`, `packages/cli/test/integration/allowance-rejection-wrapper.test.ts`, `packages/cli/test/integration/allowance-rejection.test.ts`, `packages/cli/test/integration/allowance-rejection-reconcile.test.ts`

### allowance-10
A start whose own verdict is slow waits, or is refused if it is direct, while another task of its factory runs.
- ADR: `docs/adr/0059-admit-workers-by-subscription-allowance.md`
- Code: `packages/cli/src/db/attempt-claims.ts` (`allowanceRefusal`), `packages/cli/src/worker-allowance.ts:107-111`
- Tests: `packages/cli/test/integration/allowance-admission.test.ts`

### allowance-11
The allowance is checked again before a worker that a wake claimed is launched; one that it refuses goes back to its place in the queue, for the same event and at no charge.
- ADR: `docs/adr/0059-admit-workers-by-subscription-allowance.md`
- Code: `packages/cli/src/db/queue.ts` (`putBack`, `recheckClaim`), `packages/cli/src/wake.ts:250-260`
- Tests: `packages/cli/test/integration/allowance-admission.test.ts`

### allowance-12
Of the queued starts, the oldest that the allowance and the free workers allow starts first, so a newer one may pass one that is held.
- ADR: `docs/adr/0059-admit-workers-by-subscription-allowance.md`
- Code: `packages/cli/src/worker-allowance.ts:70-114`, `packages/cli/src/db/queue.ts` (`queuedCandidates`)
- Tests: `packages/cli/test/integration/allowance-admission.test.ts`, `packages/cli/test/integration/queue.test.ts`, `packages/cli/test/integration/tools.test.ts`

### allowance-13
A worker that does not run on Claude Code, and every worker of a work installation, is not gated, and nothing is asked for it.
- ADR: `docs/adr/0059-admit-workers-by-subscription-allowance.md`, `docs/adr/0071-work-installations-use-the-model-gateway.md`
- Code: `packages/cli/src/worker-allowance.ts:34-55`, `packages/cli/src/allowance.ts:61`
- Tests: `packages/cli/test/integration/allowance-admission.test.ts`, `packages/agents/test/integration/claude-usage.test.ts`, `packages/cli/test/integration/dashboard-data.test.ts`, `packages/cli/test/integration/hold-roster.test.ts`

### allowance-14
Only an unreported Claude Code attempt whose transcript ends in the provider's own rejection counts as ended by the allowance; any other ending is charged.
- ADR: `docs/adr/0060-allowance-ended-attempts-are-not-charged.md`
- Code: `packages/agents/src/direction.ts:18-29`, `packages/agents/src/direction.ts:81-89`, `packages/agents/src/direction.ts:140-141`, `packages/cli/src/rejection.ts:14-22`
- Tests: `packages/agents/test/unit/direction.test.ts`, `packages/cli/test/integration/allowance-rejection-wrapper.test.ts`, `packages/cli/test/integration/allowance-rejection-reconcile.test.ts`

### allowance-15
A confirmed rejection holds its window before the attempt is settled.
- ADR: `docs/adr/0060-allowance-ended-attempts-are-not-charged.md`
- Code: `packages/cli/src/rejection.ts:46-70`
- Tests: `packages/cli/test/integration/allowance-rejection-wrapper.test.ts`, `packages/cli/test/integration/allowance-rejection-reconcile.test.ts`

### allowance-16
An attempt that the allowance ended is not charged and asks no foreman: its task queues again, except for one that `churn start` launched.
- ADR: `docs/adr/0060-allowance-ended-attempts-are-not-charged.md`
- Code: `packages/cli/src/db/attempts.ts` (`isCharged`), `packages/cli/src/db/attempts.ts` (`settleRejected`)
- Tests: `packages/cli/test/integration/allowance-rejection.test.ts`, `packages/cli/test/integration/allowance-rejection-wrapper.test.ts`, `packages/cli/test/integration/allowance-rejection-reconcile.test.ts`

### allowance-17
The third time since the owner's last input that the allowance ends a task blocks its order.
- ADR: `docs/adr/0060-allowance-ended-attempts-are-not-charged.md`
- Code: `packages/cli/src/db/attempts.ts` (`ALLOWANCE_ENDINGS`), `packages/cli/src/db/attempts.ts` (`settleRejected`)
- Tests: `packages/cli/test/integration/allowance-rejection.test.ts`

### allowance-18
The next attempt finds the unfinished work of the one that the allowance ended, not rebased, and gets the event that started that one.
- ADR: `docs/adr/0060-allowance-ended-attempts-are-not-charged.md`
- Code: `packages/cli/src/db/attempts.ts` (`allowanceEndedBefore`), `packages/cli/src/db/events.ts` (`originEvent`), `packages/cli/src/start.ts:398`, `packages/cli/src/start.ts:411-412`, `packages/cli/src/wake.ts:209`
- Tests: `packages/cli/test/integration/allowance-rejection.test.ts`

### allowance-19
Under a grant with a spending ceiling, a launch reserves its worst cost first, and is refused when it has no price or does not fit.
- ADR: `docs/adr/0080-bound-delegated-spending.md`
- Code: `packages/cli/src/delegated-spend.ts:60-91`, `packages/cli/src/delegated-spend.ts:107-124`
- Tests: `packages/cli/test/integration/delegated-spend.test.ts`, `packages/cli/test/integration/autopilot-lifecycle.test.ts`, `packages/cli/test/integration/delegated-blockers.test.ts`, `packages/cli/test/integration/supervision-recovery.test.ts`

### allowance-20
A reservation is settled once, with known usage; unknown usage keeps all of it held.
- ADR: `docs/adr/0080-bound-delegated-spending.md`
- Code: `packages/cli/src/delegated-spend.ts:141-151`, `packages/cli/src/db/delegation.ts` (`settleReservation`)
- Tests: `packages/cli/test/integration/delegated-spend.test.ts`

**Counts:** 20 entries. Covered by unit or rules tests: 2. Covered only by integration tests: 18. Gaps: 0.

## Lanes

### lanes-01
In a factory with lanes, new work names a declared lane, except an order for a patch of the project home and the order of a lane definition, which name none; in one without, no lane may be named.
- ADR: `docs/adr/0081-one-factory-can-declare-lanes.md`, `docs/adr/0087-author-lane-definitions-through-intake.md`; none states the exception for a patch of the project home.
- Code: `packages/definition/src/lanes.ts:64-73`, `packages/cli/src/order.ts:42-43`, `packages/cli/src/draft.ts:445-455`
- Tests: `packages/cli/test/integration/curate.test.ts`, `packages/definition/test/integration/load.test.ts`, `packages/cli/test/integration/lane-intake.test.ts`, `packages/cli/test/integration/lane-execution.test.ts`, `packages/cli/test/integration/full-check-repair-draft.test.ts`

### lanes-02
An order keeps the lane it was made with, and a start that names another is refused.
- ADR: `docs/adr/0081-one-factory-can-declare-lanes.md`
- Code: `packages/cli/src/db/attempt-claims.ts` (`claimAttempt`), `packages/cli/src/start.ts:577-580`
- Tests: `packages/cli/test/unit/lane-records.test.ts`, `packages/cli/test/integration/lane-execution.test.ts`

### lanes-03
The owner's lane at the hand-in decides, else the one that the draft proposes, and all orders of the draft get it; a repair draft of failing full checks keeps the lane `integration`, and another lane is refused.
- ADR: `docs/adr/0081-one-factory-can-declare-lanes.md`, `docs/adr/0085-periodic-full-checks-and-integration-repairs.md` for a repair draft; none states that the owner's lane comes first.
- Code: `packages/cli/src/curate.ts:544-550`, `packages/cli/src/db/features.ts` (`handIn`)
- Tests: `packages/cli/test/unit/lane-records.test.ts`, `packages/cli/test/integration/lane-intake.test.ts`, `packages/cli/test/integration/delegated-hand-in.test.ts`, `packages/cli/test/integration/lanes.test.ts`, `packages/cli/test/integration/studio-layout-lane.test.ts`, `packages/cli/test/integration/full-check-repair-draft.test.ts`

### lanes-04
A lane has its own blueprint and the factory's checks plus its own; a lane's check may not take the name of a shared one.
- ADR: `docs/adr/0081-one-factory-can-declare-lanes.md`
- Code: `packages/definition/src/lanes.ts:14-56`
- Tests: `packages/definition/test/integration/load.test.ts`, `packages/cli/test/unit/rules-testing-lane.test.ts`, `packages/definition/test/unit/layered-check-definition.test.ts`, `packages/cli/test/unit/lane-gate-coverage.test.ts`

### lanes-05
A foreman sees only its lane's stages, roles and checks, and the worker of a task that the foreman adds gets the instructions of its own stage.
- ADR: `docs/adr/0081-one-factory-can-declare-lanes.md`; none states the part about the worker.
- Code: `packages/definition/src/lanes.ts:89-102`, `packages/cli/src/prompt.ts:85-109`, `packages/cli/src/wake.ts:163-193`
- Tests: `packages/cli/test/integration/lane-execution.test.ts`, `packages/cli/test/integration/architecture-lane.test.ts`, `packages/definition/test/integration/load.test.ts`

### lanes-06
An order in a lane works by the definition it is pinned to, and lands by its lane as the current definition declares it.
- ADR: `docs/adr/0081-one-factory-can-declare-lanes.md`
- Code: `packages/cli/src/wake.ts:206`, `packages/cli/src/project-home.ts:133-155`, `packages/cli/src/merge.ts:56-73`, `packages/cli/src/merge.ts:465-468`
- Tests: `packages/cli/test/integration/lane-execution.test.ts`, `packages/cli/test/integration/lane-landing.test.ts`
- Defect: see [D-09](#defects).

### lanes-07
An order whose lane was removed lands by no other route: its merge is blocked until the lane is back.
- ADR: `docs/adr/0081-one-factory-can-declare-lanes.md`
- Code: `packages/cli/src/merge.ts:56-85`
- Tests: `packages/cli/test/integration/lane-landing.test.ts`

### lanes-08
An order in a named lane passes the full gate into the default branch: every factory-wide check and the lane's own, and of another lane only a check that the order changes, except that layered checks leave out level `full` when no check changes, but for the files of a `full` check with `runFiles` that the landing adds or changes.
- ADR: `docs/adr/0081-one-factory-can-declare-lanes.md`, `docs/adr/0084-layered-checks.md`, `docs/adr/0094-run-changed-full-check-files-before-landing.md`; none states the part about another lane's check.
- Code: `packages/cli/src/merge.ts:171-201`, `packages/cli/src/merge.ts:244-249`, `packages/cli/src/merge.ts:300-316`
- Tests: `packages/cli/test/rules/lanes-01-13.test.ts`, `packages/cli/test/integration/lane-landing.test.ts`, `packages/cli/test/integration/lanes.test.ts`, `packages/cli/test/integration/layered-merge.test.ts`, `packages/cli/test/integration/studio-layout-lane.test.ts`

### lanes-09
A pass of a lane's own check is never reused, because it may read the order's evidence, which is outside the commit.
- ADR: `docs/adr/0083-owner-gates-for-reviewed-changes.md`
- Code: `packages/cli/src/merge.ts:202-213`, `packages/cli/src/checks.ts:234-238`
- Tests: `packages/cli/test/integration/studio-layout-lane.test.ts`

### lanes-10
Only a lane's own check sees the evidence directory and the plan of the order.
- ADR: none states it; `docs/adr/0083-owner-gates-for-reviewed-changes.md` says only that a lane's own check may read the evidence.
- Code: `packages/cli/src/checks.ts:23-40`, `packages/cli/src/checks.ts:319-340`
- Tests: `packages/cli/test/rules/lanes-01-13.test.ts`, `packages/cli/test/integration/studio-layout-lane.test.ts`

### lanes-11
An owner gate exists only in a named lane whose review stage has a gate that opens on `approve`; an answer whose edge leads to the merge stage is affirmative.
- ADR: `docs/adr/0083-owner-gates-for-reviewed-changes.md`
- Code: `packages/cli/src/owner-gate.ts:22-38`
- Tests: `packages/cli/test/unit/rules-testing-lane.test.ts`, `packages/cli/test/unit/lane-gate-coverage.test.ts`, `packages/cli/test/integration/studio-layout-lane.test.ts`

### lanes-12
A review that opens the owner gate blocks the order with each screenshot and mockup and the exact replies; the code decides this, and no model.
- ADR: `docs/adr/0083-owner-gates-for-reviewed-changes.md`
- Code: `packages/cli/src/wake.ts:110-145`, `packages/cli/src/owner-gate.ts:129-140`, `packages/cli/src/db/owner-gates.ts` (`openOwnerGate`)
- Tests: `packages/cli/test/unit/lane-gate-coverage.test.ts`, `packages/cli/test/rules/lanes-01-13.test.ts`, `packages/cli/test/integration/studio-layout-lane.test.ts`

### lanes-13
Only a reply whose first line is exactly an answer and the current code passes an owner gate, and a revision needs directions; any other reply or grant is refused and changes nothing.
- ADR: `docs/adr/0083-owner-gates-for-reviewed-changes.md`
- Code: `packages/cli/src/owner-gate.ts:107-116`, `packages/cli/src/db/owner-gates.ts` (`answerOwnerGate`), `packages/cli/src/db/owner-gates.ts` (`reopenDelegated`)
- Tests: `packages/cli/test/unit/lane-gate-coverage.test.ts`, `packages/cli/test/rules/lanes-01-13.test.ts`, `packages/cli/test/integration/studio-layout-lane.test.ts`

### lanes-14
No one, the owner included, merges an order in a gated lane without the affirmative answer to its latest review, and an attempt started after the gate opened voids that answer.
- ADR: `docs/adr/0083-owner-gates-for-reviewed-changes.md`
- Code: `packages/cli/src/db/owner-gates.ts` (`ownerGateRefusal`), `packages/cli/src/db/merges.ts` (`mergeRefusal`)
- Tests: `packages/cli/test/unit/lane-gate-coverage.test.ts`, `packages/cli/test/rules/lanes-14-25.test.ts`, `packages/cli/test/integration/studio-layout-lane.test.ts`

### lanes-15
What lands is what the owner approved: a changed diff, evidence file or mockup stops the landing, and a clean rebase does not.
- ADR: `docs/adr/0083-owner-gates-for-reviewed-changes.md`
- Code: `packages/cli/src/merge.ts:429-442`, `packages/cli/src/merge.ts:519-521`, `packages/cli/src/merge.ts:550-552`
- Tests: `packages/cli/test/rules/lanes-14-25.test.ts`, `packages/cli/test/integration/lane-owner-gate.test.ts`, `packages/cli/test/integration/studio-layout-lane.test.ts`

### lanes-16
The owner's approval at a gate replaces no other condition: every check of the gate still runs, and a hold still defers the merge.
- ADR: `docs/adr/0083-owner-gates-for-reviewed-changes.md`
- Code: `packages/cli/src/wake.ts:391-437`, `packages/cli/src/db/merges.ts` (`mergeRefusal`), `packages/cli/src/merge.ts:529-535`
- Tests: `packages/cli/test/rules/lanes-14-25.test.ts`, `packages/cli/test/integration/lane-owner-gate.test.ts`, `packages/cli/test/integration/studio-layout-lane.test.ts`

### lanes-17
The owner's directions at an owner gate reach the worker who revises, not the reviewer; for a change sent back from the merge stop, see [retries-21](#retries-21).
- ADR: none states the part about the reviewer; `docs/adr/0083-owner-gates-for-reviewed-changes.md` requires the directions.
- Code: `packages/cli/src/db/owner-gates.ts` (`ownerDirections`), `packages/cli/src/wake.ts:221`, `packages/cli/src/wake.ts:234-235`
- Tests: `packages/cli/test/rules/lanes-14-25.test.ts`, `packages/cli/test/unit/lane-gate-coverage.test.ts`

### lanes-18
A feature in a gated lane is handed in as one order for each slice, not as one order or on a feature branch.
- ADR: `docs/adr/0083-owner-gates-for-reviewed-changes.md`
- Code: `packages/cli/src/curate.ts:554-563`
- Tests: `packages/cli/test/rules/lanes-14-25.test.ts`

### lanes-19
With layered checks enabled, every check, a lane's too, declares a level.
- ADR: `docs/adr/0084-layered-checks.md`
- Code: `packages/definition/src/load.ts:65-74`
- Tests: `packages/definition/test/unit/layered-check-definition.test.ts`

### lanes-20
With the merge policy `manual`, a blueprint is valid only if an edge into a merge stage takes answers of a gate alone.
- ADR: `docs/adr/0007-checks-gates-transitions.md`
- Code: `packages/definition/src/blueprint.ts:91-92`, `packages/definition/src/blueprint.ts:153`
- Tests: `packages/definition/test/integration/load.test.ts`

### lanes-21
A factory has exactly one foreman, its stages use no curator, lead or driver, and each required check is run by a stage.
- ADR: `docs/adr/0032-the-curator-turns-a-request-into-work-orders.md`, `docs/adr/0037-a-lead-orders-the-queue.md`, `docs/adr/0047-the-project-driver-runs-in-hc.md`; none states the parts about one foreman and required checks.
- Code: `packages/definition/src/load.ts:51-52`, `packages/definition/src/blueprint.ts:48-53`, `packages/definition/src/blueprint.ts:142-143`
- Tests: `packages/definition/test/integration/load.test.ts`

### lanes-22
With layered checks enabled, a factory must declare the lane `integration`, and every build stage of it, of which there is at least one, uses the role `integration`.
- ADR: `docs/adr/0085-periodic-full-checks-and-integration-repairs.md`
- Code: `packages/definition/src/load.ts:76-86`
- Tests: `packages/definition/test/integration/periodic-full-check-definition.test.ts`

### lanes-23
The curator may draft a lane definition in every run but that of a repair request; it is told only names, kinds, descriptions, goals, stages, check names and the paths of the `.factory/` files that it may read, the owner names a lane to add, and Churn writes the preview and the orders that a removal affects.
- ADR: `docs/adr/0087-author-lane-definitions-through-intake.md`
- Code: `packages/cli/src/lane-authoring.ts:13-35`, `packages/cli/src/curate.ts:251-263`, `packages/cli/src/curate.ts:284-288`, `packages/cli/src/draft.ts:400-443`
- Tests: `packages/cli/test/unit/lane-authoring.test.ts`, `packages/cli/test/rules/draft.test.ts`, `packages/cli/test/integration/lane-intake.test.ts`

### lanes-24
Hand in of a lane definition takes no `--lane`, checks the operation again against the lanes that are declared then, and is refused for a removal when orders are in the lane that the draft did not show; the draft is then refreshed for another Hand in.
- ADR: `docs/adr/0087-author-lane-definitions-through-intake.md` says that the order runs in no lane and that a removal lists the orders in the lane and does not forbid; none states the second check or the refusal.
- Code: `packages/cli/src/curate.ts:406-416`, `packages/cli/src/curate.ts:528-543`, `packages/cli/src/curate.ts:578-582`
- Tests: `packages/cli/test/integration/lane-intake.test.ts`

### lanes-25
Without a project home, the last task of a lane definition's order passes only if the definition that it leaves loads.
- ADR: none states it.
- Code: `packages/cli/src/attempt.ts:529-537`
- Tests: `packages/cli/test/integration/lane-intake.test.ts`

**Counts:** 25 entries. Covered by unit or rules tests: 15. Covered only by integration tests: 10. Gaps: 0.

## Releases

### releases-01
With a selected release, every `churn` runs that release before it reads its arguments, from any checkout; without one it runs the checkout.
- ADR: `docs/adr/0082-installations-run-owner-selected-releases.md`
- Code: `packages/cli/src/release-state.ts:106-121`, `packages/cli/src/release-guard.ts:41-45`, `packages/cli/src/main.ts:184-185`
- Tests: `packages/cli/test/integration/release-routing.test.ts`, `packages/cli/test/integration/release-guard.test.ts`

### releases-02
When the selected release is missing, the command stops and no other copy runs.
- ADR: none states it; `docs/adr/0082-installations-run-owner-selected-releases.md` says only that every `churn` runs the selected release.
- Code: `packages/cli/src/release-state.ts:115-121`
- Tests: `packages/cli/test/integration/release-routing.test.ts`, `packages/cli/test/integration/release-switch.test.ts`

### releases-03
A selection file that cannot be read stops the command instead of letting another copy run.
- ADR: none states it.
- Code: `packages/cli/src/release-state.ts:50-77`
- Tests: gap

### releases-04
Only `churn update` moves an installation to another commit; a landing or a new commit in the source does not.
- ADR: `docs/adr/0082-installations-run-owner-selected-releases.md`
- Code: `packages/cli/src/release-update.ts:37-60`, `packages/cli/src/release-switch.ts:91-125`
- Tests: `packages/cli/test/integration/release-update.test.ts`, `packages/cli/test/integration/release-routing.test.ts`

### releases-05
`churn update` refuses under the mark of a worker, a check, a driver session or the owner console.
- ADR: `docs/adr/0082-installations-run-owner-selected-releases.md`
- Code: `packages/cli/src/release-update.ts:11`, `packages/cli/src/release-update.ts:66-67`, `packages/cli/src/main.ts:235-238`
- Tests: `packages/cli/test/integration/release-update.test.ts`

### releases-06
The first update binds the source to the main checkout that runs it, and later updates read only that one.
- ADR: `docs/adr/0082-installations-run-owner-selected-releases.md`
- Code: `packages/cli/src/release-prepare.ts:23-42`
- Tests: `packages/cli/test/integration/release-prepare.test.ts`, `packages/cli/test/integration/release-update.test.ts`

### releases-07
An update resolves one commit, the tip of the default branch or the one that is named, and a branch that moves meanwhile does not change it.
- ADR: `docs/adr/0082-installations-run-owner-selected-releases.md`
- Code: `packages/cli/src/release-prepare.ts:45-58`
- Tests: `packages/cli/test/integration/release-prepare.test.ts`, `packages/cli/test/integration/release-update.test.ts`

### releases-08
A release is a clone of its own with no remote and no shared objects, and its checks run without the state, the config or the terminals of the installation.
- ADR: `docs/adr/0082-installations-run-owner-selected-releases.md` for the clone; none states the part about its checks.
- Code: `packages/cli/src/release-prepare.ts:59-83`
- Tests: `packages/cli/test/integration/release-prepare.test.ts`; the part about its checks has no test.

### releases-09
A commit can be selected only after every check it declares, of all levels and lanes, passed in full on a copy that they left unchanged.
- ADR: `docs/adr/0082-installations-run-owner-selected-releases.md`, `docs/adr/0084-layered-checks.md`
- Code: `packages/cli/src/release-prepare.ts:140-154`
- Tests: `packages/cli/test/integration/release-prepare.test.ts`, `packages/cli/test/integration/release-update.test.ts`, `packages/cli/test/integration/layered-full-check.test.ts`

### releases-10
A commit that declares no check cannot become a release.
- ADR: none states it.
- Code: `packages/cli/src/release-prepare.ts:146-147`
- Tests: gap

### releases-11
A release must answer `release-info` with protocol 1 and its schema.
- ADR: `docs/adr/0082-installations-run-owner-selected-releases.md`
- Code: `packages/cli/src/release-prepare.ts:94-115`
- Tests: `packages/cli/test/integration/release-prepare.test.ts`

### releases-12
An update to a new commit that fails before it selects its release leaves the selection as it was, removes the candidate and keeps its logs.
- ADR: none states the removal and the logs; `docs/adr/0082-installations-run-owner-selected-releases.md` lets only a passing copy be selected.
- Code: `packages/cli/src/release-prepare.ts:123-129`, `packages/cli/src/release-update.ts:50-58`, `packages/cli/src/release-update.ts:69-72`
- Tests: `packages/cli/test/integration/release-prepare.test.ts`, `packages/cli/test/integration/release-update.test.ts`, `packages/cli/test/integration/release-switch.test.ts`, `packages/cli/test/integration/layered-full-check.test.ts`

### releases-13
Commands share a guard that a switch holds alone, so no switch happens while another command runs, except the dashboard and a full run: while its checks run, a full run holds no guard, and it takes the guard again for each write, which it refuses if the database then has another schema.
- ADR: `docs/adr/0082-installations-run-owner-selected-releases.md`, `docs/adr/0085-periodic-full-checks-and-integration-repairs.md:23`, which says only that `churn update` does not wait for a full run
- Code: `packages/cli/src/release-guard.ts:20-33`, `packages/cli/src/release-guard.ts:142-160`, `packages/cli/src/main.ts:273-275`, `packages/cli/src/full-check.ts:279-282`, `packages/cli/src/periodic-full-checks.ts:71-103`
- Tests: `packages/cli/test/integration/release-guard.test.ts`; the part about a full run has no test.
- Defect: see [D-05](#defects).

### releases-14
A switch is refused while anything but the checks of a full run is at work in any project, also a started process that has not yet taken its lock, and names it.
- ADR: `docs/adr/0082-installations-run-owner-selected-releases.md`, `docs/adr/0085-periodic-full-checks-and-integration-repairs.md` for a full run
- Code: `packages/cli/src/release-guard.ts:48-54`, `packages/cli/src/release-guard.ts:66-160`, `packages/cli/src/db/reporting.ts` (`activeRows`)
- Tests: `packages/cli/test/integration/release-guard.test.ts`, `packages/cli/test/integration/release-update.test.ts`; that a full run does not stop a switch has no test.

### releases-15
Every switch first backs up every database and checks each copy; when that fails, nothing changes.
- ADR: `docs/adr/0082-installations-run-owner-selected-releases.md`
- Code: `packages/cli/src/release-switch.ts:52-83`
- Tests: `packages/cli/test/integration/release-switch.test.ts`

### releases-16
A release is refused when its migrations do not begin with those that wrote an existing database.
- ADR: `docs/adr/0082-installations-run-owner-selected-releases.md`
- Code: `packages/cli/src/release-switch.ts:18-20`, `packages/cli/src/release-switch.ts:107-115`
- Tests: `packages/cli/test/integration/release-switch.test.ts`

### releases-17
Of two switches at the same time, the second changes nothing.
- ADR: `docs/adr/0082-installations-run-owner-selected-releases.md` says that a switch holds the guard alone; none states what happens to one that read an older selection.
- Code: `packages/cli/src/release-switch.ts:85-90`, `packages/cli/src/release-guard.ts:141-160`
- Tests: `packages/cli/test/integration/release-switch.test.ts`, `packages/cli/test/integration/release-guard.test.ts`

### releases-18
A rollback restores only the databases that the previous release cannot open, only with `--restore-backup`, and deletes none.
- ADR: `docs/adr/0082-installations-run-owner-selected-releases.md`
- Code: `packages/cli/src/release-switch.ts:132-154`, `packages/cli/src/release-switch.ts:170-218`
- Tests: `packages/cli/test/integration/release-switch.test.ts`, `packages/cli/test/integration/release-update.test.ts`

### releases-19
While a restore is unfinished, every command but `churn update` is refused, and a second rollback finishes it.
- ADR: `docs/adr/0082-installations-run-owner-selected-releases.md`
- Code: `packages/cli/src/release-state.ts:109-112`, `packages/cli/src/release-switch.ts:184-217`
- Tests: `packages/cli/test/integration/release-switch.test.ts`

**Counts:** 19 entries. Covered by unit or rules tests: 0. Covered only by integration tests: 17. Gaps: 2 (releases-03, releases-10).

## All areas

| Area | Entries | Unit or rules | Only integration | Gaps |
|---|---|---|---|---|
| Orders and tasks | 59 | 18 | 41 | 0 |
| Holds and waits | 15 | 15 | 0 | 0 |
| Retries and review limits | 23 | 12 | 11 | 0 |
| Landing | 43 | 14 | 26 | 3 |
| Allowance | 20 | 2 | 18 | 0 |
| Lanes | 25 | 15 | 10 | 0 |
| Releases | 19 | 0 | 17 | 2 |
| **Total** | **204** | **76** | **123** | **5** |

## Defects

These were read in the code and the ADRs, and not reproduced by a run. None is fixed here.

- **D-01 (orders-07).** A direct `churn start` can run a second task of an order beside a running one. `claimAttempt` (`packages/cli/src/db/attempt-claims.ts`) looks only for a waiting or running task of the same role, else adds a task, and `start` (`packages/cli/src/start.ts:595-598`) looks only for a terminal of the same role. `docs/adr/0025-no-daemon-tables-events-herdr-app.md:34` says that the tasks of a work order run one at a time.
- **D-02 (orders-09).** A direct `churn start` is not counted against `limits.workers`: `claimAttempt` (`packages/cli/src/db/attempt-claims.ts`) never compares the running tasks with it. `docs/adr/0031-a-work-order-waits-for-a-free-worker.md:10` says that the limit bounds how many tasks run at once, but its decision speaks only of `start_attempt`.
- **D-03 (holds-09).** A direct `churn start` on an existing order checks for a cancelled order, a hold and a pending stop, but not for a merged or blocked order or an unmerged dependency (`packages/cli/src/db/attempt-claims.ts` (`claimAttempt`)). `docs/adr/0032-the-curator-turns-a-request-into-work-orders.md:60` says that an order waits until the ones it depends on have merged.
- **D-04 (orders-02).** A command that takes no key, such as `churn order`, accepts `--key` and ignores it (`packages/cli/src/main.ts:239`, `packages/cli/src/main.ts:285-287`), so a caller that repeats it makes a second order. `docs/adr/0044-a-key-makes-a-command-run-once.md` names the commands that take a key and does not say what the others do.
- **D-05 (releases-13).** Narrowed to the text of the ADRs. `docs/adr/0082-installations-run-owner-selected-releases.md:20` says that every command holds the guard except the dashboard and `update`. The code also lets `churn full-check` leave it (`packages/cli/src/main.ts:273-275`), and a periodic run once it knows its commit and checks (`packages/cli/src/full-check.ts:279-282`). Each write of a recorded run takes the guard again and refuses another schema (`packages/cli/src/periodic-full-checks.ts:71-103`), and `docs/adr/0085-periodic-full-checks-and-integration-repairs.md:23` says that `churn update` does not wait for a full run, so that part is intended. No ADR says that a full run leaves the guard, or gives the exception for `churn full-check` with layered checks off, when it writes nothing.
- **D-06 (landing-22).** Withdrawn, not a defect: `docs/adr/0053-a-tester-fixer-finishes-a-feature.md:11` replaces the sentence of ADR 0050 that keeps tester-fixer runs out of the test line, and the code does what 0053 says (`packages/cli/src/check.ts:47-70`).
- **D-07 (retries-07, landing-02).** `docs/adr/0049-a-review-approves-each-change.md:18` says that the runtime does not enforce the review gate yet. The code enforces it (`packages/cli/src/db/merges.ts` (`reviewRefusal`), `packages/cli/src/merge.ts:522-528`).
- **D-08 (orders-49).** `docs/adr/0022-launch-sets-the-login-and-marks-the-worker.md:37` says that checks also run with the worker's mark. The code removes `CHURN_WORKER` from a check's environment and sets `CHURN_CHECK` (`packages/cli/src/checks.ts:320-321`, `packages/cli/src/checks.ts:340`), which only `churn full-check` and `churn update` refuse (`packages/cli/src/main.ts:270-272`, `packages/cli/src/release-update.ts:11`).
- **D-09 (lanes-06).** `docs/adr/0081-one-factory-can-declare-lanes.md:22` says that an order runs the stages of the definition that it was made with. Only an order of a factory with a project home is pinned: without one, `sourceFor` reads the checkout as it is now (`packages/cli/src/project-home.ts:133-142`), so an edit of a lane's stages reaches its open orders.
- **D-10 (landing-19, landing-25).** Reproduced by a run, and changed by `docs/adr/0089-record-default-branch-merge-recovery.md` (proposed). A merge into the default branch that was killed after its fast-forward did not always finish when it ran again, though `docs/adr/0040-a-dead-merge-is-started-again.md:26` says that an interrupted merge finishes without the owner: only a slice recorded its commit before its target moved and returned early on it.
  - Baseline, on the unchanged runtime at `c93e8dd`, in `packages/cli/test/integration/feature-whole-review.test.ts`: 10 tests, 7 passed and 3 failed. "a standalone merge killed after main moves is finished by reconcile, target unmoved" and the same with "target advanced" blocked the order instead of merging it. "a one-order feature merge killed after main moves is finished by reconcile, target advanced" recorded the later tip of `main`. The one-order feature with "target unmoved" did not reproduce the defect. Both controls, "a merge killed before main moves takes the guarded path again" and "a branch that main already holds, with no landing of its merge, is refused on review", passed, as did the four other tests.
  - Change, landed in `4c85eb9`: a merge now records its landing before the fast-forward, and a later merge finishes from that record ([landing-19](#landing-19)). A merge killed under the earlier code has no record and is not recovered.
  - Verification: with the change, the owner ran `packages/cli/test/integration/feature-whole-review.test.ts` and `packages/cli/test/integration/move.test.ts` together: 32 passed and 0 failed across the two, with no count for each file. The three cases that failed on the baseline passed. "a fast-forward that fails after main moved keeps its record for the next merge", "a merge killed before main moves takes the guarded path again, also when the recorded target is gone" and "a database from before the landing records keeps its orders and gains the table" are newer than the baseline and have no baseline result. Owner-gated orders, legacy landing orders and layered checks have no direct crash test.
- **D-11 (landing-39).** `docs/adr/0085-periodic-full-checks-and-integration-repairs.md:21` says that the opt-in tip is the default branch's tip when Churn first sees the switch on. When that is at the repeated merge of an order that landed earlier, the code opts in at that order's own commit (`packages/cli/src/merge.ts:675-679`, `packages/cli/src/periodic-full-checks.ts:33-39`), which can be older than the tip.

