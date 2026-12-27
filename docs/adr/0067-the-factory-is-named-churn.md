# 0067: The factory is named Churn

- Status: proposed
- Date: 2026-12-27
- Supersedes: nothing
- Related: [0004](0004-open-factory-spec.md), [0066](0066-run-workspace-tasks-with-turborepo.md)

## Context

The project was called software-factories and its command `sf`. The owner chose the name Churn, with the brand in `docs/brand/churn.md`, and wanted the rename done before more repositories are onboarded: the old name was in the command, the package scope, the environment variables, the extension key of every `.factory/`, the state and configuration directories, branch names and terminal labels. Each onboarded repository and each installation would otherwise have to be moved later.

The factory runs from its own main checkout. A rename that lands through the factory meets the old command, directories and database the moment it lands, so it needs code that reads both sets of names, a switch command and a later cleanup. One installation and one live project existed.

## Decision

The rename is one change, made by the owner's driver outside the factory on an empty floor, with no code that reads the old names.

| Was | Is |
|---|---|
| `sf` | `churn` |
| `@sf/*`, `packages/sf` | `@churn/*`, `packages/cli` (`@churn/cli`) |
| `SF_*` | `CHURN_*` |
| `x-sf` | `x-churn` |
| `~/.local/state/software-factories`, `sf.sqlite` | `~/.local/state/churn`, `churn.sqlite` |
| `~/.config/software-factories` | `~/.config/churn` |
| branch `sf/<slug>`, terminal labels `sf.*` | `churn/<slug>`, `churn.*` |
| `skills/sf-driver`, mods `sf-*` | `skills/churn-driver`, mods `churn-*` |
| this repository's factory ID `sf` | `churn` |

The existing installation was moved once, by hand: both directories, the database files, the project directory, the stored run and log paths, and the factory ID of its orders. A full copy of the state and configuration taken before the move is the way back, together with the commit before this one.

The four product words of the brand write-up (a churn, churnd, hunk, net) are not adopted. The vocabulary below keeps work order and attempt.

## Consequences

- Orders merged before the rename keep their IDs and branch names, such as `sf/<slug>`. New orders are `churn/<slug>`.
- The decision text of earlier ADRs, the plan, the roadmap's history and the reports under `spikes/` keep the old names.
- A `.factory/` that still says `x-sf` does not load. It must be edited to `x-churn`.
- The checkout directory and the project key in `.ai-memory.toml` keep the name software-factories, so that paths and stored memory stay valid.
- Nothing checked a trademark, a domain or a package name. Those are the owner's before any release.

## Alternatives considered

- **Land it through the factory in stages.** Read both names, switch, then clean up. It needs compatibility code in every place a name is read or written, for one installation, and the curator could not draft a change of this width within its limits.
- **Keep the old factory ID.** The project's records would stay under `projects/sf/` and the old name would remain in every new order ID.
