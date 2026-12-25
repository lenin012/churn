# 0004: `.factory/` follows the Open Factory Spec; local settings live in `x-sf`

- Status: accepted
- Date: 2026-12-25

## Context

The owner wants golden paths based on conventions others already share. The Open Factory Spec v0.2.0 (MIT, Warp) defines a versioned format for this and invites other runtimes. Core objects reject unknown keys except those that start with `x-`, and SPEC.md §1 tells runtimes to put their own settings under a namespaced `x-` key.

The spec has no field for deterministic checks, permission rules, merge policy, or accounts.

## Decision

`.factory/` is a valid Open Factory Spec 0.2.0 tree. This system is a local runtime for it. The spec's schemas are copied unchanged into `packages/definition/schemas/` with their license and source commit.

Everything the spec does not cover goes under the key `x-sf`, on the object it affects. No spec field is renamed or given another meaning.

| Spec concept | Local runtime |
|---|---|
| `repositories` | Exactly one, matched to the registered checkout. |
| `workerDefaults`, `worker.md` | A role. `harness.type: claude-code` selects the agent adapter. `model` alone means `claude-code`. |
| `harness.reasoningLevel` | The adapter's effort flag. |
| `harness.auth`, `secrets` | Names resolved through user config (ADR 0011). |
| `mcpServers`, `skills/` | Files rendered per run (ADR 0010). |
| `runners/<name>.yaml` | `x-sf.machine: local`. `setupCommands` run once in each new worktree. `platform` must match this machine. `instanceShape` has no effect. |
| `blueprint` | The work item's state machine (ADR 0007). |
| foreman | The room's agent (ADR 0013). |
| `benchmarks/`, `scorers/` | ADR 0017. |

**Unsupported features.** If ignoring a feature would weaken a limit or change what runs, `sf validate` fails: `hooks`, `networkPolicy`, `imports/` and any `extends`, `cloudProviders`, `requiredRepos`, nested blueprint scopes, more than one repository, Linux or Windows runners, `computerUse`. If a feature is only inactive, `sf validate` warns: `automations/`, `webhooks/`, `integrations`, `scorers/`.

## Consequences

- The same tree can be read by another runtime, which will ignore `x-sf`. That runtime will not run our checks.
- The format is at 0.2.0 and will change. The declared `schemaVersion` selects the schema, so an upgrade is explicit.
- `x-sf` needs its own schema, which we maintain.

## Alternatives considered

- **Our own `apiVersion/kind/metadata/spec` YAML.** Familiar, but no one else reads it.
- **A separate `.factory/local.yaml` for our settings.** One file to find, but a check would sit far from the stage it guards, and names could drift apart.
- **Ignore unsupported fields.** A `networkPolicy` that silently does nothing is worse than an error.
