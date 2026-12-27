# 0024: Desired state is in the repository; terminals are found by labels that name their ledger

- Status: accepted; [0069](0069-project-homes-pin-declarations.md) supersedes only the placement of the declaration in `<repo>/.factory/`
- Date: 2026-12-25
- Supersedes: [0005](0005-desired-state-plan-apply.md)

## Context

The owner wants an "IaC ideology" with "idempotent results". Before the daemon creates anything, it looks for what an earlier try made. ADR 0005 gave ids and terminal names for that. Two things changed:

- ADR 0018 starts one terminal per launch, so one name per item and stage is no longer possible.
- Item ids start at `<factory>-1` in every new state directory. A review of the runtime (R1) found that a new `sf-1` adopts terminals left by an old one: a finished check with exit code 0 would count for code it never saw. Two daemons in one hc session would end each other's terminals.

## Decision

**Where state lives.**

| Path | Holds |
|---|---|
| `<repo>/.factory/` | The factory definition, in git. |
| `~/.config/software-factories/config.yaml` | Registered checkouts, accounts, secret references, machine limits. |
| `~/.local/state/software-factories/` | SQLite file, applied definitions, work item directories, daemon log, API token. |

**Commands.** `sf validate` checks schemas and cross-file rules. `sf plan` prints the difference between `.factory/` in the working copy and the applied definition. `sf apply` stores the definition under its hash and points the factory at it. A second `sf apply` with no change does nothing.

`sf apply` reads the `.factory/` committed on the target branch. If the working copy's definition differs, it says so and stops unless `--working-copy` is given.

**Work items pin a definition.** A work item uses the definition that was applied when it was created. A worker that edits `.factory/` in its worktree cannot change the rules it runs under.

**Stable ids.**

| Thing | Id |
|---|---|
| Work item | `<factory>-<n>`, for example `sf-12` |
| Branch | `sf/<item>-<slug>` |
| Run | `<item>/<stage>/<attempt>` |
| Launch | the run and a number that is never used twice |
| Check run | `<item>/checks/<round>/<check>` |
| Agent session | UUID derived from item and stage |

**Terminals.** The daemon finds terminals by label, finished ones included, and never by name.

| Label | On | Value |
|---|---|---|
| `sf.state` | all | the state directory's path |
| `sf.factory`, `sf.item`, `sf.stage` | all | the ids |
| `sf.kind` | all | `worker` or `check` |
| `sf.run`, `sf.launch` | workers | the run's id and the launch number |
| `sf.check`, `sf.timeout` | checks | the check run's id and its limit in minutes |

Every lookup and every event subscription must filter on `sf.state`. Before the daemon creates anything, it must look it up and adopt it if it exists. It records a terminal's result before it removes the terminal.

**Names are for people.** A worker's terminal is `<item>-r<run>-l<launch>-<stage>`, for example `sf-1-r1-l1-plan`. `<run>` counts the item's runs over all stages. A check's terminal is `<item>-c<round>-<index>-<check>`. Names are cut to hc's 32 characters. `sf attach <item>` finds the current worker without a name.

## Consequences

- Any step can be repeated after a crash.
- A new state directory starts clean, whatever old terminals exist. The daemon does not report or remove terminals of another state directory; the owner removes them with `hc rm`.
- Moving the state directory while items run makes the daemon lose sight of their terminals.
- Tests still need their own `HC_SESSION`, so that a bug in a filter cannot reach the owner's terminals.
- A definition change does not reach work items already in progress. The owner cancels and recreates one to move it.

## Alternatives considered

- **Names as keys.** A finished terminal does not hold its name, and 32 characters do not fit the ids.
- **Random item ids.** They would be unique across state directories, but the owner types them.
- **One hc session per state directory.** The owner's `hc ls` and `hc attach` would not see the workers.
- **Watch `.factory/` and apply on save.** A half-finished edit would become live.
