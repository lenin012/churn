# 0041: An order whose tasks name no check is proved by every check before the foreman merges it

- Status: accepted
- Date: 2026-12-26
- Supersedes: nothing. It replaces one part of [0028](0028-a-merge-lands-the-proved-commit.md), for the foreman's merge only: the required checks are only those named by a task of the order, so an order whose tasks name no check merges with no proof. The rest of 0028 stays.
- Changed in part by [0048](0048-named-tests-at-the-station-full-checks-at-merge.md).

## Context

Under `merge.policy: auto`, an order whose tasks name no check could put a commit on main that nothing proved (ADR 0028). The owner must not become the bottleneck for merges to main.

## Decision

**When the foreman's merge would land a new commit for an order whose tasks name no check, every check the factory declares must have a passing proof for the rebased head.** This includes checks declared with `required: false`. Those without a passing proof are run. If all pass, the order merges by itself.

- A new commit means that the rebased head differs from the target's head. An order that lands none is marked merged and cleaned up with no check run.
- If the factory declares no check, the order is blocked with a reason that says no check proved it.
- A failed check is a `merge_failed` event of cause `check`, as in [ADR 0030](0030-merges-wait-in-line-and-a-failed-merge-is-an-event.md). That check stays required for the foreman's later merges of the order, even if the fix task names other checks only.
- An order where a task names a check otherwise keeps the rule of ADR 0028.
- The owner's `sf merge` is unchanged under either policy: it runs only the checks the tasks name. This is how a blocked order lands.
- The rule of [ADR 0036](0036-a-spiker-runs-spikes.md) for spike orders is unchanged.

## Consequences

- No check has to be named by a task for the foreman to land a proved commit.
- A plan-only or docs-only order that commits now costs a full run of all checks, and holds the repository's merge line while they run.
- The owner can still land a commit that nothing proved.
- A check that failed once and is no longer declared blocks the foreman's merge until the owner merges.

## Alternatives considered

- **Block every such order for the owner.** This makes the owner the bottleneck.
- **Require every task to name a check.** A plan task often changes no file, so its checks would run for nothing.
- **Run all declared checks for every order.** This costs more where the tasks already name their checks.
