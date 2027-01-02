# 0027: The owner hands in work with one command, and the foreman has three tools

- Status: accepted
- Date: 2026-12-25
- Supersedes: nothing. It fills in [0026](0026-the-foreman-is-pi-run-per-event.md).
- Affected by [0053](0053-a-tester-fixer-finishes-a-feature.md) (proposed) and [0055](0055-blocked-orders-name-the-owner-action.md) (proposed).
- Affected by [0158](0158-record-feedback-from-every-agent-role.md) (proposed).

## Context

ADR 0026 decided what the foreman is. It did not say how work enters, which tools the foreman has, or what happens when the model does nothing. The owner asked for a factory that needs no babysitting and for intake from herdr-app, with no `sf` command typed.

Two real work orders ran on this design on 2026-12-25 with nobody driving: a direct one (one task, 3 minutes 24 seconds) and a planned one (a planner task, then two implementer tasks, 18 minutes). Both ended with every task passed.

## Decision

**Intake is two commands, and each returns at once.** `sf order` inserts a work order and an `input` event. `sf say` inserts an `input` event on an existing order and reopens it if it is blocked. Each then starts `sf wake` as a detached process. The herdr-app mods call these commands and nothing else.

**The wrapper wakes the foreman.** After an attempt's `ended:` event, the wrapper starts a detached `sf wake` for the order as its last act.

**`sf wake` handles every unsettled event of one order, oldest first, under a lock for that order.** For each event it asks the model once, starts the worker that the event claimed, and settles the event. An event with a recorded decision is never asked again.

**The foreman has three tools.** Each acts on the order of the wake and checks its rule in code.

| Tool | Rule |
|---|---|
| `add_task` | The role must be one of the factory's, and not the foreman. The task gets the checks of the blueprint stage that the role works in. |
| `start_attempt` | Refused unless the order is open, none of its tasks is running, the task is waiting or failed with attempts left, and a worker is free. One event starts at most one attempt. |
| `block` | Sets the order blocked with a reason. |

**An open order must never stand still.** After a wake, an open order with no running task is blocked by code, with the foreman's last line as the reason, unless every one of its tasks has passed. A failed run of pi blocks the order as well and leaves the event to be asked again.

**The blueprint fixes the funnel, and the foreman only fills it.** An order marked direct gets one implementer task. Any other order gets a planner task first, and the planner's report becomes the implementer tasks. Tasks of one order run one at a time.

**A worker's brief is built by code.** It is the task's brief, the foreman's note, and the last 40 lines of each failed check's log from the task's previous attempt.

**A slug is unique across repositories**, because the state directory holds one folder per slug for the lock and the foreman's session.

## Consequences

- The owner's only acts are handing in an order, replying to a blocked one, and, until sign-off is built, merging.
- A blocked order is the single place where the factory asks for the owner. Every failure of ours ends there with a reason: a model error, an expired sign-in, no free worker, attempts used up.
- There is no queue. With every worker busy, a new order blocks and waits for a reply.
- The foreman cannot merge, cancel, or review. Those need new tools, each with its rule in code.
- A decision took 5 to 34 seconds in the two runs. A work order of three tasks spent about 80 seconds on decisions.
- The tables changed: migration 2 adds `decisions`. An `sf` from before it refuses the file.

## Alternatives considered

- **A dispatcher with rules and no model.** The two runs needed judgment in one place only, turning a plan into tasks. It lost because the owner asked for a brain behind the dispatches, and because a worker's question needs one.
- **Letting the foreman read the repository to plan.** It lost because the planner is a role with its own limits and permissions, and the foreman has no file tool by ADR 0026.
- **Asking the model again after a killed wake.** The spike showed the model then acted on a half-finished state. It lost to settling from the recorded decision.
