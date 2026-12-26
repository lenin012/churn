# 0054: The roster groups a feature's orders

- Status: proposed
- Date: 2026-12-26
- Supersedes: nothing.
- Related: [0049](0049-a-review-approves-each-change.md), [0050](0050-each-project-has-one-test-line.md), [0051](0051-an-implementer-runs-only-the-typecheck.md) (accepted), [0052](0052-slices-land-on-a-feature-branch.md) and [0053](0053-a-tester-fixer-finishes-a-feature.md) record the workflow that the roster shows. This ADR changes none of them, nor their status.

## Context

A feature is several work orders: its slices and the landing order (ADRs 0052 and 0053). The roster lists work orders one by one, so the owner cannot see how far a feature is. The work order "Show feature progress and record the new workflow" asks to group them without replacing standalone orders or task rows.

## Decision

**`orders` is unchanged.** Every work order, a slice and a landing order included, keeps its own row with its tasks. A reviewer's task is a task row like any other.

**Each project of `sf roster --json` may also have `features`,** one for each landing order: the feature's id and title, the landing order's id, the commit that landed the feature, its place in line, the landing order's newest task, and each slice with its landed commit. A slice has one only once it is `merged`. A project with no feature has no `features`.

**herdr-app's roster shows a feature as one group** where its landing order would be, with the slices' rows and the landing order's row inside it. It shows how many slices landed and the tester-fixer's state.

**A place in line is the project's own** (ADR 0050). Place 1 has the turn and is not shown as waiting. A later place is shown as waiting.

## Consequences

- The owner sees a feature's progress in one place, and a program that reads only `orders` needs no change.
- Cost: `features` repeats facts of the order rows, and a reader that shows both must match them by order id.
- Cost: a slice is not listed on its own in herdr-app, and a merged one does not fold away until its feature does.

## Alternatives considered

- **Nest the slices inside the landing order's row.** It moves rows out of `orders`, which breaks its readers.
- **Let the mod group the orders itself.** The roster does not otherwise say which orders belong to a feature.
