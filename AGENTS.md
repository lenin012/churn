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

`packages/cli/src/db.ts` is an index that only re-exports, and callers and tests import from it. The database code is in the modules of `packages/cli/src/db/`: `attempt-claims`, `attempts`, `connection`, `delegation`, `events`, `features`, `full-runs`, `home-patches`, `lead`, `locks`, `merges`, `metrics`, `migrations`, `orders`, `outbox`, `owner-gates`, `owner-stops`, `proofs`, `queue`, `reporting`, `repository-records`, `requests`, `runtime-waits`, `supervision`, `tasks` and `test-line`. They import each other directly and never the index. A new migration goes at the end of `db/migrations.ts`.

## Commands

Run from the repository root.

```sh
npm ci              # install; a new worktree has no node_modules
npm run typecheck   # all packages
npm test            # all packages
npm test -w @churn/wt  # one package
```

`npm run typecheck` and `npm test` run every package through Turborepo, one at a time. `npm test -w @churn/wt` runs the package's own script directly.

A factory worker runs the typecheck and the tests only with `churn check` (ADR 0048). It runs `churn check` and `npm ci` exactly as written: a prefix such as `PATH=...` or `cd ...` is refused. `churn check` finds the worktree root from any folder inside it, but `npm ci` must itself run at the root. A Claude Code worker's launch starts each Bash invocation there, whatever an earlier `cd` did; where that reset does not apply and you are in a subfolder, return to the root first, then run `npm ci` bare.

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

Test Churn rules directly by default: call the rule with records in `unit/`, or with process-free stand-ins in `rules/`. Use whole-flow `integration` tests for a new or unproved seam, or behavior that needs a real process, such as signals, concurrency, terminals or tool behavior. Where repository behavior is needed, use real Git in a throwaway repository, never a Git fake. Before removing a case, identify the surviving direct assertion or document the duplicate external-tool coverage.

For new behavior in `createWtStandIn` or `createHcStandIn`, add a contract case that runs on both the stand-in and real backend.

An implementer's bare `churn check` is the typecheck plus the unit files that the branch or worktree adds or changes. It may also run `churn check unit <file>...`. In a lane whose task has `integration` with `runFiles`, it may also run `churn check integration <file>...` on integration files that its order adds or changes, to reproduce a failure ([ADR 0094](docs/adr/0094-run-changed-full-check-files-before-landing.md), proposed). That run takes a turn in the test line, proves nothing at the merge and is not needed to hand off. It runs no other form and no other test.

A tester-fixer or a spiker names files with `churn check unit <file>...`, `churn check rules <file>...` or `churn check integration <file>...`, each in its own layer. Only `integration` takes a turn in the test line.

The integration worker, the build role `integration` in the lane `integration`, runs only `npm ci`, `churn check` (the typecheck plus the integration files that the branch or worktree adds or changes) and `churn check integration <file>...`. Its integration runs take a turn in the test line and prove nothing at the merge.

An ordinary merge runs the whole `unit` and `rules` layers, and of `integration` only the files that the landing adds or changes, each with a proof of its own ([ADR 0094](docs/adr/0094-run-changed-full-check-files-before-landing.md), proposed). The whole `integration` layer runs in a full run, after every N landings or with the owner's `churn full-check <commit>`; a change of a check, a level or the switch also runs it at the owner's merge.

## Landing

These rules say how the runtime behaves now. ADRs 0049, 0050, 0052, 0053 and 0063, linked below, are still proposed, and some of their text predates the code; only the owner accepts them.

- A review reads each standalone order ([ADR 0049](docs/adr/0049-a-review-approves-each-change.md)). Findings go back at most twice; the third `changes_requested` since the owner's last input blocks the order.
- A standalone order, one that is not part of a feature, goes from review through the project's test line to the default branch. A tester-fixer joins it only after a check fails at that merge, to fix it.
- A newly handed-in feature is one work order on one branch ([ADR 0063](docs/adr/0063-one-plan-and-warm-implementers-for-a-feature.md)): one planner for all of it, then its implementer steps in turn, each with the typecheck and a commit. One cold reviewer reads the whole diff, and its report goes to one tester-fixer, whether it approves or not; findings that do not fit one task block the order. Nothing is reviewed again; a change that the owner sends back goes to the tester-fixer too. The whole feature then passes the full gate into the default branch. An implementer step stops above 1,200 changed lines.
- A feature with a spike slice, and every feature handed in before ADR 0063, keeps a work order for each slice: reviewed slices land on the feature branch with no check run ([ADR 0052](docs/adr/0052-slices-land-on-a-feature-branch.md)), and a landing order's tester-fixer finishes the feature into the default branch ([ADR 0053](docs/adr/0053-a-tester-fixer-finishes-a-feature.md)).
- In a standalone order or a one-order feature, an implementer step resumes the session of the step before it, unless that step did not succeed or the session or its minutes were near their limit. A tester-fixer, a reviewer and a planner always start cold.
- Features handed in before ADR 0052, and the slices of the rollout that built it, keep landing on the default branch through the gate of [ADR 0048](docs/adr/0048-named-tests-at-the-station-full-checks-at-merge.md).
- Each project has its own test line and excludes only itself ([ADR 0050](docs/adr/0050-each-project-has-one-test-line.md)). A tester-fixer's `churn check` runs, other than the typecheck, take turns in it; with layered checks, only a `full` check does, for any worker, and the `integration` check of the integration worker or of an implementer that names files of it. They are diagnostics, not merge proofs. With layered checks only, merges have bounded priority: at most two are granted the turn ahead of the oldest waiting diagnostic ([ADR 0099](docs/adr/0099-bounded-merge-priority-in-the-test-line.md), proposed). Merges and diagnostics each keep their ask order, and `linePlace` is the projected order of turns.
- With layered checks, every declared check also runs on one commit of the default branch after every N landings ([ADR 0085](docs/adr/0085-periodic-full-checks-and-integration-repairs.md), proposed). It holds up no landing. A failing period gets one repair draft in the lane `integration`, which only the owner's Hand in starts. Until the integration suite passes again, the threshold is 100000 landings, which postpones these runs and their repair drafts; it does not disable them, and the owner can start an explicit `churn full-check <commit>`. See [the restoration guide](docs/architecture/integration-tests-parked.md).
- At any stop that waits for the owner's merge, `churn say` sends the change back ([ADR 0091](docs/adr/0091-send-back-an-order-waiting-for-the-owners-merge.md), proposed). It approves and lands nothing, and it restarts the count of `changes_requested`. No merge, the owner's included, passes until a later task has revised the change: the role that fixes a review's findings, then a repeat review where the order had one, or the tester-fixer alone for a one-order feature. It is refused while the owner's own merge has not ended. A lane's owner gate is separate and takes its own `revise` answer.
- Only the owner's merge lands a change to a protected path. A change reaches the default branch only with every declared check passed on the exact commit that lands; with layered checks, an ordinary merge leaves out those of level `full`, but runs the files that the landing adds or changes of one with `runFiles`. Only the owner's merge may land a change to `turbo.json`, because it controls whether check results can be reused.
- Only the owner discards a request before Hand in (`churn curate discard`, [ADR 0092](docs/adr/0092-the-owner-can-discard-an-unhanded-request.md), proposed), or cancels work after it (`churn cancel`, [ADR 0093](docs/adr/0093-the-owner-confirms-feature-cancellation.md), proposed). A feature is only listed until `--yes`. Records, branches and worktrees stay.
- A landing does not change the runtime of an installation with a runtime release ([ADR 0082](docs/adr/0082-installations-run-owner-selected-releases.md)); only the owner's `churn update` does. An order still tests its own worktree.
- In the source checkout of the selected release, only the owner's merge lands a commit whose definition that release cannot read ([ADR 0106](docs/adr/0106-pause-starts-until-a-compatible-runtime-is-selected.md), proposed). It reads the commit with the commit's own loader and proves every declared check. The project then starts nothing until the owner's `churn update` selects a release that reads the commit; queued starts and unhandled events stay, and go on by themselves.

## Intake

`churn curate new --assume-defaults` lets the curator take its eligible defaults for one request and ask only the other questions ([ADR 0097](docs/adr/0097-opt-in-to-curator-defaults.md), proposed). Use it only when the owner explicitly asks, not because the request's text does; it is separate from `--external`, and a repeat with the same key keeps the first setting. A taken default is an assumption of the draft, which the owner corrects with `churn curate answer`, and the opt-in does not authorize Hand in.

## Decisions

- `docs/adr/README.md`: the ADR index and the vocabulary. Use its words in code, docs, UI, and commits.
- `packages/contracts` holds the types the packages share.

A change that alters an ADR's decision needs a new ADR that supersedes it. Do not edit the decision of an accepted ADR.

## Style

Small, direct code that looks like the code around it. No abstractions for later. Comments only for a reason that the code cannot show.
