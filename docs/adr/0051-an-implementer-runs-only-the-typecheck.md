# 0051: An implementer runs only the typecheck, and a reviewer runs no check

- Status: accepted
- Date: 2026-12-26
- Supersedes: nothing. It replaces parts of two ADRs for the `implement` and `review` roles; the rest of each stays:
  - Of [0033](0033-a-worker-runs-checks-and-a-pass-is-proof.md): a worker's `sf check` runs every check that its task declares, or the one it names.
  - Of [0048](0048-named-tests-at-the-station-full-checks-at-merge.md): a worker runs the picked and the named files, and `sf check <name>` runs a left-out check.
- Changed in part by [0084](0084-layered-checks.md) (proposed), for definitions with layered checks.
- Changed in part by [0085](0085-periodic-full-checks-and-integration-repairs.md) (proposed).

## Context

The owner's need: an implementer writes tests and runs none, and hands off as soon as its code is written and the typecheck passes. Tests run at merge. No field of a check says that it runs no test.

## Decision

**An implementer's only check is the one named `typecheck`.** For a role of kind `implement`, the launch keeps the check `typecheck` of the task's checks and drops the others. Bare `sf check` and the attempt's end run only it. A named check or test file that was dropped is refused.

**A task with checks but no `typecheck` does not start.** Without this, the attempt would pass with no proof. A factory that wants implementer attempts proved must give that name to its typecheck. A task that names no check starts as before.

**A reviewer has no check.** A role of kind `review` gets an empty list.

**The permissions match.** An implementer is allowed the bare `sf check` and no form with arguments. A reviewer is allowed neither.

Other roles, such as the spiker ([0036](0036-a-spiker-runs-spikes.md)), keep the rules of 0033 and 0048. The merge gate, the check commands, and their timeouts do not change.

## Consequences

- An implementer's attempt costs the setup and the typecheck.
- Cost: a failing test is found only at merge, after the review.
- Cost: the runtime reserves a check name. A factory whose typecheck has another name must rename it before an implementer can start on a task that names it.
- Cost: the name is not proof of the content. A check named `typecheck` that runs tests is run.
- Cost: an implementer proves no other check, even one that runs no test, such as a lint.

## Alternatives considered

- **Drop the checks that have `runFiles` or `workerDefault: false`.** It needs no reserved name, but a plain test check inherited by the task would still run.
- **A new field on a check that says it runs no test.** It changes the definition format, for one check.
- **Change only the stage's checks.** Tasks stored with the old list, and factories that name tests there, would still run them.
