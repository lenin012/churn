Adapt this repository's factory, which is in a project home, to the repository. Change files only in `.churn-home/`, the copy of the home in the worktree. The repository's own files are read only.

The factory's checks and role text may be placeholders or may no longer fit. Read the repository and replace them with what it shows.

Nothing of this work order lands. When the implementer reports the last step `done`, the factory validates the copy and makes a patch of the home, which the owner reads and applies. Run no check, no git command and no commit.

## Keep

- All nine starter roles and the implicit blueprint.
- The lanes `build`, `architecture` and `line-assembly`. If you change the checks of a stage in the implicit blueprint, make the equivalent change in the `build` lane.
- The `definition` check of `line-assembly`, with its command `churn validate-definition`, and the prompts `stages/line-assembly-plan.md`, `stages/line-assembly-implement.md` and `stages/line-assembly-review.md`.
- The owner's explicit Hand in for every later draft: add no grant that hands one in.
- The factory's ID, account, repository, target and merge policy.
- The check names `install` and `typecheck`; keep `test` when layers remain disabled.
- `workerDefault: false` on the `install` check.

## Evidence

Every choice below needs evidence from this repository: the file and line that show it. Give that evidence in the plan and again in the implementer's summary.

For a proposed layer split, cite the file and line showing each existing layer boundary and an independently runnable repository-root command for each proposed layer. Where a check needs `runFiles`, cite the existing selectors and the command that accepts the selected files. The integration diagnostic requires `integration.runFiles`: cite its existing selectors and file-taking command even when an independent integration suite command exists. Missing evidence for either is a layer evidence gap, so use the flat fallback. Give these citations in the plan and the implementer's summary. Do not move, rename or sort tests to create a split.

If usable layer evidence is insufficient or contradictory, leave layers disabled and adapt the flat checks from repository evidence. Explain the specific layer evidence gap in the summary. If a required flat choice or any other required choice lacks evidence or has contradictory evidence, report `needs_input` and put the open questions to the owner. Never guess, and never leave a placeholder behind silently.

## Choose

- The `install` command.
- The `typecheck` command, which is static only: it runs no tests.
- With layers disabled, the full `test` command and `checks.test.runFiles`: a glob for the test files, and a command that runs the files named by the repository-relative paths appended as arguments.
- The protected paths. Keep the existing ones, and add the manifests, lock files, CI and check configuration, guidance files and any other path that the evidence shows needs the owner.
- The guidance files, naming only files that exist.
- The install command in the Bash allow list and in the text of the `implementer`, `tester-fixer` and `spiker` workers, and in the implement stage.
- Where decisions are recorded, in the text of the `planner` and the `curator`.
- Where spike artifacts go, in the text of the `spiker`, the `curator` and the `foreman`.
- The runner's `setupCommands`.

## How checks run

A check runs with `sh -c` from the repository root, without the owner's shell profile. A command must not rely on anything that only that profile sets up, such as a `PATH` entry or a shell function. It gets only a short environment, such as `PATH` and `HOME`: name each other variable that a command needs, never its value, in that check's `inheritEnv`.

Only with sufficient evidence, propose layered checks in `.churn-home/`: set `x-churn.layeredChecks.enabled: true` and use the default full-run cadence of 10 landings unless repository evidence supports another setting. Keep `install` and static `typecheck`; replace the aggregate `test` with the evidenced layer checks so a full suite cannot leak into ordinary merges. Use the runtime diagnostic names `unit` and `integration` where configured, with the repository's own commands. Give every shared and lane-specific check a suitable `station`, `merge` or `full` level. Keep `definition` scoped to `line-assembly` and running `churn validate-definition`.

Update affected stage check lists and role or prompt references. Keep the implicit blueprint and `build` lists equivalent, and resolve every reference against effective checks in every lane, including `architecture`, `line-assembly` and the repair lane. A full check with `runFiles` runs its changed matching files at an ordinary merge; the entire full check runs at full gates.

Only in this opt-in patch, add a generic `integration` lane for repairing failed full runs and `workers/integration/worker.md` with `workerRole: implement`. Its build stage uses the `integration` role and the evidenced `typecheck` and `integration` diagnostics. Route plan → implement → review, `changes_requested` → implement, `approve` → merge → end. A repair draft still waits for explicit Hand in. Do not copy another project's parking instructions or deferred cadence.

## Tell the owner

Put this in the implementer's summary:

- Identify the result as a patch of the project home and explain any specific layer evidence gap. Read it before applying it.
- Applying it changes the home, not the repository. The new factory is used only after the owner commits it in the home and approves that commit with `churn home approve`.
- Nothing is pushed.
