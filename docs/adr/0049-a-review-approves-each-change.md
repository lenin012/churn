# 0049: A change lands only after a review approves it

- Status: proposed
- Date: 2026-12-26
- Supersedes: nothing. It replaces parts of four ADRs, only for a factory with a review stage as defined below; the rest of each stays:
  - Of [0026](0026-the-foreman-is-pi-run-per-event.md): "agy is the candidate for the reviewer". The reviewer is the worker of the blueprint's review stage.
  - Of [0027](0027-intake-wakes-and-the-foremans-three-tools.md): "The foreman cannot ... review. Those need new tools". The foreman delegates a review to the reviewer and never performs one.
  - Of [0028](0028-a-merge-lands-the-proved-commit.md): "No reviewer exists. Under `auto`, checks are the only sign-off."
  - Of [0030](0030-merges-wait-in-line-and-a-failed-merge-is-an-event.md): "Checks are the only sign-off until a reviewer exists", and that `merge_failed` has two causes.
- Affected by [0053](0053-a-tester-fixer-finishes-a-feature.md) (proposed) and [0086](0086-follow-up-reviews-check-findings-and-fixes.md) (proposed).

## Context

Checks are the only sign-off of a merge under `merge.policy: auto` (ADR 0030). On the fastify trial they passed a fix that fails one case of the maintainers' test, and a change that no test needs (`docs/plan/BACKLOG.md`). The factory already declares a review stage and a reviewer role, but the runtime never uses them.

## Decision

This is the planned gate. The runtime does not enforce it yet.

**The blueprint turns it on.** The review stage is the stage whose worker has the role kind `review` and that has an edge for both outcomes, `approve` and `changes_requested`. It is read from the main checkout's definition. A factory with no such stage behaves as before.

**The code gives the reviewer what it reads:** the order's goal, the plan, and the full diff of the order's whole change against the actual merge target. A review is read-only, runs no check, and makes no commit.

**A completed review is a passed reading, whichever its outcome.** The task passes when the reviewer reports `approve` or `changes_requested`. The outcome is stored with the identity of the change that was read.

**A merge, the owner's or the foreman's, needs an approval of exactly the current change.** Only the latest completed review counts, and only if it approved and its identity equals that of the whole change being landed. An approval needs every check to pass as before, and replaces none.

**The identity is the order's own committed edits relative to the target, file by file:** each file's path, its old and new modes and whether it exists on each side, the exact bytes of its removed and added lines, whitespace and the final newline state included, and for a binary file the identities of its old and new contents. It leaves out unchanged lines, positions, and hunk boundaries. So a clean rebase on which the target only edited nearby lines keeps the approval. Changed edits, conflict resolutions included, need a fresh review. The full merge checks of ADR 0048, run on the rebased commit, prove the approved edits against their new neighbors.

**A stale or missing approval fails the merge** as a `merge_failed` event of cause `review`.

**Findings go back twice.** After `changes_requested`, the change is fixed and reviewed again. The third `changes_requested` of an order since the owner's last input blocks it, with the findings. A spike is fixed by the spiker (ADR 0036); the blueprint needs no further edge.

**Other rules stay.** A foreman's merge never lands a change to a protected path (ADR 0030). The merge still runs the checks of [ADR 0048](0048-named-tests-at-the-station-full-checks-at-merge.md), and ADR 0036 is unchanged.

## Consequences

- A wrong change that passes the checks can be caught before it lands.
- Cost: each order takes at least one more worker run.
- After a clean rebase, the approved edits in their new context are checked, not reviewed again.
- Identical edit lines moved elsewhere in the same file can keep the approval.
- Cost: if Git describes an edit with different lines after a rebase, for example around repeated text, it can need a review again.
- Cost: an order already open when the gate turns on has no review, and may need `sf say` to get one.
- Cost: an approval stored under the earlier `git patch-id` identity needs one fresh review. Nothing carries it over or migrates it.
- A review is a model's judgment, not a proof. It can approve a wrong change.

## Alternatives considered

- **Keep checks as the only sign-off.** They passed the two bad changes of the fastify trial.
- **Tie the approval to a commit.** Every rebase gives a new commit, so a change would be reviewed again each time the target moved.
- **`git patch-id --verbatim`.** Nearby unchanged context affected its identity, so an edit of the target next to the changed lines forced another review.
- **`git patch-id --stable`,** as in [ADR 0023](0023-an-approval-covers-one-change.md). It ignores whitespace, so an edit after the approval could land unread.
- **agy as the reviewer** (ADR 0026). It gives a second model family, but needs another launch path; the reviewer role and stage already exist.
- **Let the foreman review.** It has no file tool (ADR 0026).
