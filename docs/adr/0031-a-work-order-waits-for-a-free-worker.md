# 0031: A work order waits for a free worker

- Status: accepted
- Date: 2026-12-25
- Supersedes: nothing. It replaces one sentence of [0027](0027-intake-wakes-and-the-foremans-three-tools.md): `start_attempt` no longer refuses when every worker is busy.
- Changed in part by: [0059](0059-admit-workers-by-subscription-allowance.md) and [0060](0060-allowance-ended-attempts-are-not-charged.md), both proposed

## Context

`limits.workers` bounds how many tasks run at once. When the limit is reached, `start_attempt` refuses, and the foreman's instructions tell it to block the order after a refusal. The owner must then reply to each blocked order by hand once a worker is free.

With merges that need no owner (ADR 0030), more orders run side by side, so the limit is reached in ordinary use. A failed merge that finds every worker busy blocks its order the same way.

Nothing runs between events (ADR 0025), so nothing can poll for a free worker.

## Decision

**When every worker is busy, `start_attempt` queues the start.** It writes one row for the order: the task, the note, the event that asked, and the time. It answers that the task waits for a free worker and starts by itself, and that the foreman must stop. No attempt is created, so none of the task's attempts is used.

**An order has at most one queued start.** A second `start_attempt` while one is queued is refused.

**A queued order is not idle.** It stays `open`, and the rule that blocks an idle order leaves it alone. It cannot merge, because its task has not passed.

**The end of an attempt starts what is queued.** When a wrapper records the end of an attempt, or a reconcile settles one as lost, it wakes the order whose start has waited longest. That wake, under the order's lock and before it handles events, claims the task as `start_attempt` would have:

- If a worker is free, the row is removed and the attempt starts, with the brief that the asking event would have given it.
- If every worker is busy again, the row stays.
- If the claim is refused for any other reason, the row is removed, the order is blocked with the reason, and the next longest waiting order is woken.

**The roster says that an order waits.** Each order in `sf roster --json` has `queued`, true while its start is queued.

## Consequences

- The queue is first come, first served by the time a start was queued, across all factories of the state directory. `limits.workers` is still each factory's own number, compared with every running task.
- A start waits for an attempt to end. If no attempt is running, nothing is queued, because a worker is free.
- If the machine restarts while starts are queued and no attempt is running, nothing wakes them. The next attempt that ends does, and so does a reply to the order.
- The foreman's instructions say to block after a refusal. The new answer is not a refusal, and it tells the foreman to stop. The instructions need no change.
- An owner's reply to a queued order runs the foreman, which may start the task itself if a worker is free by then. The wake removes the queued row when the task is no longer waiting.
- The herdr-app mods do not show `queued` yet.

## Alternatives considered

- **A new event kind, `worker_free`, that asks the foreman again.** The foreman has already decided what to start; asking again costs a model run and can give a different answer. It also needs the events table rebuilt for its CHECK.
- **Create the attempt at once in a `queued` state.** The attempt's number and run directory would exist long before it runs, the `result` CHECK needs a table rebuild, and every query that counts attempts or looks for an unstarted one would have to tell the new state apart.
- **Let the foreman block and the owner reply.** That is today's behaviour, and it makes the owner the scheduler.
