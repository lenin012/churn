# 0055: A blocked order names the owner's action

- Status: superseded by [0090](0090-send-back-an-order-waiting-for-the-owners-merge.md)
- Date: 2026-12-26
- Supersedes: nothing.
- Related: limited exceptions to [0027](0027-intake-wakes-and-the-foremans-three-tools.md) and [0028](0028-a-merge-lands-the-proved-commit.md), whose decisions stand. [0044](0044-a-key-makes-a-command-run-once.md), [0049](0049-a-review-approves-each-change.md) and [0053](0053-a-tester-fixer-finishes-a-feature.md) are unchanged.

## Context

A blocked order gave only a sentence. A reader could not tell an order that waits for the owner's merge from one that waits for a reply without parsing that sentence, and a reply to the former reopened the order and merged nothing.

## Decision

**A block stores the owner's step** in `orders.owner_action`, as JSON: `{ "action": ..., "next": "..." }`. The action is `{ "kind": "merge", "protectedPaths": [...] }` or `{ "kind": "reply" | "release" | "fix" }`. `protectedPaths` is empty when the merge is the owner's because no check could prove it. `release` is reserved for the owner's hold ([0056](0056-owner-holds-and-uncounted-stops.md)): no block gives it, the roster gives it while an order is held, and a wait for the lead stays a wait.

**An ordinary block is `reply`.** A failed merge is `fix`: the owner runs `sf merge` again, or replies when the foreman asked for the merge. Once the repairs of a failed merge are used up, it is still `fix`, and `next` asks for a reply, which allows more repairs.

**The stored reason stays the diagnostic.** `sf roster --json` gives `ownerAction`, `null` unless the order is blocked or held, and appends `next` to the reason it shows. No consumer parses the reason. For the owner's merge, `next` is a read-only `git diff` of the merge's own target and the order's branch, then `sf merge <id>`.

**The step lives as long as the block.** Whatever clears the reason clears it, and a new block replaces it. A merge under way does not remove it.

**`sf say` refuses a new reply to an order whose action is `merge`,** and writes nothing: no input, event, key or wake. A repeat of a key that already succeeded returns its first result (ADR 0044). A reply is never approval, and who may merge does not change.

**A blocked row of the earlier code has no step.** The backend reads it once: the two whole owner-only reasons that the factory wrote are `merge`, and any other is `reply`. Such a row stored no target, so its `next` is only `sf merge <id>`. Its paths are split on comma and space, so a path that holds them is split wrongly.

## Consequences

- The owner sees what to do, and programs read a kind instead of prose.
- Exception to ADR 0027: `sf say` no longer reopens every blocked order.
- Exception to ADR 0028: a handoff to the owner's merge carries a typed step, not only a reason.
- Cost: an older `sf` refuses the database, because its schema is newer.
- Cost: a `merge` order cannot be sent back to a worker with `sf say`. The owner merges it, or leaves it blocked.

## Alternatives considered

- **Classify the reason in each consumer.** A change of wording breaks every reader.
- **Put the instruction in the stored reason.** The reason is also what the foreman reads and what records the failure.
- **Take a reply as approval.** Only the owner's merge lands a protected path.
