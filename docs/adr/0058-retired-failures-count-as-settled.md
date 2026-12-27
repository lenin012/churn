# 0058: A failed task that the owner retired counts as settled

- Status: proposed
- Date: 2026-12-26
- Affects: [0028](0028-a-merge-lands-the-proved-commit.md), "every task has passed"; [0027](0027-intake-wakes-and-the-foremans-three-tools.md), the rule that an idle open order is blocked; [0030](0030-merges-wait-in-line-and-a-failed-merge-is-an-event.md), the "Every task passed" row.

## Context

The work order "Let the owner retire a superseded failed..." needs a way past a failed task whose work a later task did. Under [0028](0028-a-merge-lands-the-proved-commit.md) that task keeps its order from merging for as long as it is failed.

## Decision

**Only the owner retires a task, with `sf retire-task <order id> <task number> --reason <text>`.** The owner judges that a later task supersedes the failure. The code checks only that a task with a higher number on the same order has passed, not what that task did.

The reason must not be blank, and the task must be failed. The command refuses, and changes nothing, if:

- the order is merged or cancelled, or has a merge that has not ended, also a dead one;
- the order has no such task, or the task is already retired;
- the task belongs to a review role, or is a tester-fixer's task on an order that lands a feature;
- no higher-numbered task on the order has passed.

**A retired task stays failed and never runs again.** Its attempts are kept. The task records who retired it, when and why, apart from its state, and the history that the foreman reads shows this. Its queued start and any pending resume are dropped. The JSON of the roster does not change.

**It counts as settled** wherever a review, a merge or the idle rule asks that every task has passed. It stands for nothing else: a required approval must still hold as [0049](0049-a-review-approves-each-change.md) says, every required check, including those that the retired task names, is proved on the commit that lands, and only the owner's merge lands a protected path.

**The foreman hears of it as owner input.** On an order that was handed to the foreman, the retirement adds an input with the reason. As a reply does, it reopens a blocked order and wakes the foreman. This includes an order that waits for the owner's merge, which refuses a reply. A manual order gets no event and keeps its state.

## Consequences

- The owner can finish an order without running superseded work again or giving up the order.
- An older `sf` cannot use a state directory that this migration has changed.
- A retirement cannot be undone.
- The roster still shows the task as failed, with nothing to say that it is retired.
- A wrong judgment is caught only by the review and the checks.

## Alternatives considered

- **Mark the task passed.** No rule changes. It lost because the record would claim a success that did not happen.
- **Add a `retired` state.** The roster would show it. It lost because it changes the stored states and the roster's JSON, and the state would no longer say that the task failed.
- **Let the foreman retire tasks.** The owner would not have to act. It lost because the model that is held by the every-task-passed rule could then lift it.
