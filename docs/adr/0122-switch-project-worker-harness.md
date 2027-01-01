# 0122: The owner switches a project's workers between declared harnesses

- Status: proposed
- Date: 2026-12-31
- Supersedes in part [0118](0118-stage-codex-worker-rollout.md): of "Deferred, not implemented", only "Switching a role, and declaring alternates" ships.
- Supersedes in part [0121](0121-gate-codex-workers-on-recorded-allowance.md): the consequence that the roster and the dashboard do not show a Codex hold.

## Context

[ADR 0118](0118-stage-codex-worker-rollout.md) confirmed that only the owner switches a whole project to Codex, between alternates that the factory declares, and left it unbuilt.

## Decision

**Declaration.** A role can declare `x-churn.alternateHarness` with `type: codex`, `model` and an optional `effort` of `low`, `medium`, `high`, `xhigh`, `max` or `ultra`. Only these roles can, by name and kind: `planner` (`spec`), `reviewer` (`review`), `implementer` and `integration` (`implement`), and `tester-fixer` (`verify`). Its primary harness must be `claude-code`, the model is the Codex model of its kind (ADR 0118), and it has no hooks or MCP servers and denies unlisted actions. Each role declares its own: `workerDefaults` cannot. The alternate is part of the definition, so its hash and the home pin cover it.

**Permissions.** Codex accepts `Bash(...)` allow rules and the exact names `Read`, `Grep` and `Glob`. Those names are for compatibility with the primary harness: they are neither grants nor Codex tools, and the launch does not list them. What a worker may read stays the hook's decision ([ADR 0120](0120-enforce-the-codex-worker-launch-boundary.md)). Any other allow form, and any deny rule other than `Bash(...)` or `apply_patch(...)`, is refused by name.

**Choice.** Only the owner chooses the harness, for a whole project. The choice is kept in the installation's database, never in the definition or its hash. It is keyed by the checkout's path, so a relinked checkout starts with no choice. A work installation refuses the switch.

**Before a switch.** Before the first switch, and after a switch back, the declared harnesses run, including roles that are declared directly on Codex.

**Effect.** A switch changes only future starts, in both directions. Nothing running is interrupted. A work order pinned to a definition without an alternate waits.

**Handover.** An attempt on another harness than the one before it starts cold, in the same worktree. There is no cross-harness resume.

## Still deferred

Codex rejection of the allowance, a gateway route for work installations, and project memory through hooks.

## Consequences

- The roster and the dashboard show a Codex hold.
- A factory must declare the alternates, and have only rules that Codex can enforce, before its project can be switched.

## Alternatives considered

- **A setting in the user config or the definition.** It would be a second, hand-edited switch, or change the hash.
- **Automatic or per-order switching.** Ruled out by ADR 0118.
