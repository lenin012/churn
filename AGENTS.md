# Churn

A local runtime for software factories. It reads a repository's `.factory/` (Open Factory Spec) and runs coding agents through `hc` (terminals) and `wt` (git worktrees).

## Stack

TypeScript 7 on Node 24 (`.nvmrc`), npm workspaces, ES modules. Turborepo runs the root scripts over the workspaces, uncached ([ADR 0066](docs/adr/0066-run-workspace-tasks-with-turborepo.md)). Node runs the `.ts` files directly, so there is still no build step. Tests use `node:test`.

## Layout

| Path | Holds | May import, besides `contracts` |
|---|---|---|
| `packages/contracts` | Shared types | nothing |
| `packages/definition` | Read, validate, hash, compare `.factory/` and user config | |
| `packages/hc` | Driver over `hc connect` | |
| `packages/wt` | Driver over the `wt` CLI | |
| `packages/agents` | Agent adapters, `churn launch` | `definition` |
| `packages/journal` | State directory, journals, briefs | |
| `packages/cli` | The `churn` command: `start`, `attempt` | `definition`, `hc`, `wt`, `agents`, `journal` |
| `packages/cli/assets/starter-factory/` | The static `.factory/` that `churn onboard` writes | |
| `spikes` | Evidence for decisions; nothing imports it | |

A package imports another only as the table allows. Anything else needs an ADR.

## Commands

Run from the repository root.

```sh
npm ci              # install; a new worktree has no node_modules
npm run typecheck   # all packages
npm test            # all packages
npm test -w @churn/wt  # one package
```

`npm run typecheck` and `npm test` run every package through Turborepo, one at a time. `npm test -w @churn/wt` runs the package's own script directly.

A factory worker runs the typecheck and the tests only with `churn check` (ADR 0048). It runs `churn check` and `npm ci` exactly as written: a prefix such as `PATH=...` or `cd ...` is refused.

The rules depend on `x-churn.layeredChecks.enabled` in `.factory/factory.yaml` ([ADR 0084](docs/adr/0084-layered-checks.md), proposed). In either mode a reviewer runs no check, and `churn check typecheck` and `churn check install` run those checks for a role that has them, such as the tester-fixer or the spiker.

The spiker is an exception to both modes (ADR 0036): it may run tests and other commands directly, but those runs are not factory proofs. Its scripts may run `churn` only against throwaway `CHURN_STATE_DIR` and `CHURN_CONFIG_DIR` directories and a test `HC_SESSION`. It still runs `churn check` before it reports.

Tests must never touch the owner's state: set `CHURN_STATE_DIR`, `CHURN_CONFIG_DIR`, and `HC_SESSION` to test values.

### With layered checks off

An implementer writes tests and runs none: they run at the merge into the default branch. It runs only `npm ci` and the bare `churn check`, which for it is the typecheck, and hands off as soon as the code is written and the typecheck passes.

For any other role that runs checks, such as the tester-fixer or the spiker:

| Command | Runs |
|---|---|
| `churn check` | the typecheck, then the picked and named test files |
| `churn check typecheck` | the typecheck |
| `churn check test` | the picked and named test files, never the full suite |
| `churn check test <file>...` | the same, after naming these files too |
| `churn check install` | the install check, which `churn check` leaves out |

Picked files are the test files that the order's branch or worktree adds or changes. Named files are others that the worker asks for, as paths from the repository root; they stay selected for the rest of the attempt. A test file matches `packages/*/test/**/*.test.ts`. The full suite runs only at merge.

### With layered checks on

A test file is in `packages/*/test/unit/`, `rules/` or `integration/`, and each folder has a check of that name. A test that starts a process is `integration`.

An implementer's bare `churn check` is the typecheck plus the unit files that the branch or worktree adds or changes. It may also run `churn check unit <file>...`, and no other form. It runs no other test.

A tester-fixer or a spiker names files with `churn check unit <file>...`, `churn check rules <file>...` or `churn check integration <file>...`, each in its own layer. Only `integration` takes a turn in the test line.

The integration worker, the build role `integration` in the lane `integration`, runs only `npm ci`, `churn check` (the typecheck plus the integration files that the branch or worktree adds or changes) and `churn check integration <file>...`. Its integration runs take a turn in the test line and prove nothing at the merge.

An ordinary merge runs the whole `unit` and `rules` layers and not `integration`. That runs in a full run, after every N landings or with the owner's `churn full-check <commit>`; a change of a check, a level or the switch also runs it at the owner's merge.

## Production report

`churn report [--repo <path>] [--days <n>] [--json]` only reads. It reports one project, as a whole and for each lane, over the last `n` × 24 hours (default 7), and shows `not recorded` (JSON null) where the records cannot prove a value. A group is a feature or a standalone order; it counts in the lane of its final landing order, else of its first order.

- **Landed:** groups with no open or blocked order whose final landing is recorded in the window, not counting slices or home patches apart; a merge with no recorded landing time, last updated since the window began, makes this and the changed lines, lead time, time shares and first-pass yield not recorded.
- **Cancelled:** groups with no open or blocked order, no final landing and a cancelled order, timed by that order's last update; not recorded if a stopped attempt leaves it uncertain whether the cancellation was in the window.
- **Open now:** groups with an open or blocked order, whatever their age.
- **Changed lines:** lines added plus deleted by the landed groups; not recorded if any group's diff cannot be identified.
- **Lead time:** from Hand in, or from creation for an order with no request, to final landing, as the median (the midpoint of an even count) and the nearest-rank p90; not recorded if a Hand in is unknown.
- **Time shares:** for each landed group, the union of a measure's intervals clipped to its lead time, summed and divided by the total lead time, so measures may overlap; none is recorded if a Hand in is unknown or the total is 0.
- **Workers by role:** time with at least one attempt of the role running; not recorded if an attempt has no recorded end.
- **Merge gate:** time in recorded merge checks only, not the rest of the merge or an owner gate; not recorded if a landed group has none.
- **Waiting for the owner:** from a block to the owner's input, and from an owner gate's opening to its answer; not recorded for work from before the outbox, an unanswered gate, or a block that ended in another way than an input of the owner or of a grant (a grant adds no wait).
- **Waiting for a worker, waiting for another order, held:** not recorded, because no complete history is kept.
- **First-pass yield:** the part of landed groups with no review asking for changes, no failed merge and no retry of a task; not recorded if one group may hide a failed merge, as with a block without an owner gate or work from before the outbox.
- **Review changes:** for each landed group, the reviews in its whole life that asked for changes or found it too large.
- **Merge failures:** recorded failures in the window by cause; one at the attempts cap or of a direct order only blocks and is missing.
- **Attempts by result:** attempts that ended in the window; abnormal ones are all but `reported`.
- **Owner blocks:** the five most frequent kinds of block begun in the window, a count of those of unknown kind (a past block's kind is kept only if an owner gate opened with it), and every order blocked now with its recorded kind and age.
- **Full runs:** periodic full runs asked for in the window, for the project only, each as running, passed, failed or interrupted; manual runs are left out.

## Landing

These rules say how the runtime behaves now. ADRs 0049, 0050, 0052, 0053 and 0063, linked below, are still proposed, and some of their text predates the code; only the owner accepts them.

- A review reads each standalone order ([ADR 0049](docs/adr/0049-a-review-approves-each-change.md)). Findings go back at most twice; the third `changes_requested` since the owner's last input blocks the order.
- A standalone order, one that is not part of a feature, goes from review through the project's test line to the default branch. A tester-fixer joins it only after a check fails at that merge, to fix it.
- A newly handed-in feature is one work order on one branch ([ADR 0063](docs/adr/0063-one-plan-and-warm-implementers-for-a-feature.md)): one planner for all of it, then its implementer steps in turn, each with the typecheck and a commit. One cold reviewer reads the whole diff, and its report goes to one tester-fixer, whether it approves or not; findings that do not fit one task block the order. Nothing is reviewed again. The whole feature then passes the full gate into the default branch. An implementer step stops above 1,200 changed lines.
- A feature with a spike slice, and every feature handed in before ADR 0063, keeps a work order for each slice: reviewed slices land on the feature branch with no check run ([ADR 0052](docs/adr/0052-slices-land-on-a-feature-branch.md)), and a landing order's tester-fixer finishes the feature into the default branch ([ADR 0053](docs/adr/0053-a-tester-fixer-finishes-a-feature.md)).
- In a standalone order or a one-order feature, an implementer step resumes the session of the step before it, unless that step did not succeed or the session or its minutes were near their limit. The tester-fixer of a one-order feature resumes it too. A reviewer and a planner always start cold.
- Features handed in before ADR 0052, and the slices of the rollout that built it, keep landing on the default branch through the gate of [ADR 0048](docs/adr/0048-named-tests-at-the-station-full-checks-at-merge.md).
- Each project has its own test line and excludes only itself ([ADR 0050](docs/adr/0050-each-project-has-one-test-line.md)). A tester-fixer's `churn check` runs, other than the typecheck, take turns in it; with layered checks, only a `full` check does, for any worker, and the integration worker's `integration` check. They are diagnostics, not merge proofs.
- With layered checks, every declared check also runs on one commit of the default branch after every N landings ([ADR 0085](docs/adr/0085-periodic-full-checks-and-integration-repairs.md), proposed). It holds up no landing. A failing period gets one repair draft in the lane `integration`, which only the owner's Hand in starts.
- Only the owner's merge lands a change to a protected path. A change reaches the default branch only with every declared check passed on the exact commit that lands; with layered checks, an ordinary merge leaves out those of level `full`. Only the owner's merge may land a change to `turbo.json`, because it controls whether check results can be reused.
- A landing does not change the runtime of an installation with a runtime release ([ADR 0082](docs/adr/0082-installations-run-owner-selected-releases.md)); only the owner's `churn update` does. An order still tests its own worktree.

## Decisions

- `docs/adr/README.md`: the ADR index and the vocabulary. Use its words in code, docs, UI, and commits.
- `docs/plan/PLAN.md`: the v0.1 plan. If it and an accepted ADR disagree, the ADR wins.
- `packages/contracts` holds the types the packages share.

A change that alters an ADR's decision needs a new ADR that supersedes it. Do not edit the decision of an accepted ADR.

## Style

Small, direct code that looks like the code around it. No abstractions for later. Comments only for a reason that the code cannot show.
