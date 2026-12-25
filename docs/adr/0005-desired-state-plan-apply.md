# 0005: Desired state is in the repository; plan and apply converge on stable ids

- Status: superseded by [0024](0024-terminals-are-found-by-labels.md)
- Date: 2026-12-25

## Context

The owner wants an "IaC ideology" with "idempotent results". wt refuses to create a branch that exists, and hc rejects a second live terminal with the same name, but a finished terminal does not hold its name. Names alone therefore cannot tell whether a step already ran.

## Decision

**Where state lives.**

| Path | Holds |
|---|---|
| `<repo>/.factory/` | The factory definition, in git. |
| `~/.config/software-factories/config.yaml` | Registered checkouts, accounts, secret references, machine limits. |
| `~/.local/state/software-factories/` | SQLite file, applied definitions, work item directories, daemon log, API token. |

**Commands.** `sf validate` checks schemas and cross-file rules. `sf plan` prints the difference between `.factory/` and the applied definition. `sf apply` stores the definition under its hash and points the factory at it. A second `sf apply` with no change does nothing.

`sf apply` reads the committed `.factory/` at `HEAD` of the registered checkout's target branch. If the working copy differs, it says so and stops unless `--working-copy` is given.

**Work items pin a definition.** A work item uses the definition that was applied when it was created. A worker that edits `.factory/` in its worktree cannot change the rules it runs under.

**Stable ids.**

| Thing | Id |
|---|---|
| Work item | `<factory>-<n>`, for example `sf-12` |
| Branch | `sf/<item>-<slug>` |
| Worker terminal | name `<item>-<stage>`, one per item and stage |
| Check run | `<item>/checks/<n>/<check>`, where `n` counts the item's check rounds |
| Check terminal | name `<item>-c<n>-<check>` |
| Run | `<item>/<stage>/<attempt>` |
| Agent session | UUID derived from item, stage, and session number |

Terminal names are cut to hc's 32 characters. Labels `sf.factory`, `sf.item`, `sf.stage`, `sf.run`, `sf.kind` carry the full ids and are what the daemon looks up, with finished terminals included. The daemon records a terminal's result before it removes it. Before it creates anything, the daemon must look it up and adopt it if it exists.

## Consequences

- Any step can be repeated after a crash.
- A definition change does not reach work items already in progress. The owner cancels and recreates one to move it.

## Alternatives considered

- **Attempt number in the worker terminal's name.** Each failed check would start a new session that has lost its context. Feedback goes to the same session instead; the attempt number identifies the run.
- **Watch `.factory/` and apply on save.** A half-finished edit would become live.
