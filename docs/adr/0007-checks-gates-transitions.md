# 0007: Checks and gates decide first; judgment only chooses among what is left

- Status: accepted
- Date: 2026-12-25

## Context

In the spec, transitions are natural-language `when` conditions that the foreman judges. The owner's earlier experiments concluded that "a worker's report is not proof". A model's judgment must never override a failed check. The factory must also work when the daemon has no model credential.

## Decision

After a run ends, the daemon applies these steps in order. A later step cannot undo an earlier one.

1. **Result.** The run must have reported an outcome allowed for its stage. If it did not, the daemon asks the worker once, then blocks the item.
2. **Checks.** The daemon commits the work and runs the stage's declared checks on that commit. If a required check fails, the next attempt of the same stage starts with the check's name, exit code, and last 200 lines. Transitions are not evaluated.
3. **Gates.** If a gate opens, the item waits for the owner. The answer replaces the worker's outcome.
4. **Transitions.** A single `to` is followed. In a list, each edge names the outcomes it accepts in `x-sf.outcomes`, and the daemon follows the first match.

If a stage reaches its attempt limit (default 3), the item becomes `blocked` and the owner is told. An owner's `revise` or `/retry` starts the count again.

`when` stays in the file as the readable meaning of the edge, and is given to the worker so it can choose its outcome. `sf validate` requires that every outcome a stage can produce leads to exactly one edge, so v0.1 never needs a model to choose a path.

**Merge is a stage** with `x-sf.action: merge`. The daemon performs it; no agent runs. With `merge.policy: manual`, `sf validate` requires every edge into it to accept only answers of a gate. With `auto`, no gate is needed, and the policy must be written out.

## Consequences

- The path through a blueprint can be tested without a model.
- Authors must list outcomes, which other runtimes ignore.
- A worker can still weaken a check from inside, for example by editing a test or the `test` script. Changes under `protectedPaths` are marked at the gate, and the reviewer is told to look for this.

## Alternatives considered

- **The foreman judges `when`, and checks are advice.** One wrong judgment merges broken code.
- **Checks as blueprint stages.** The spec requires a worker and a prompt for every leaf stage, so an agent would be asked to run them.
- **wt `pre-merge` hooks as the only checks.** They run at the end, too late to send a failure back to the worker, and give no per-check result.
