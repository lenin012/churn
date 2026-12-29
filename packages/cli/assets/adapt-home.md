Adapt this repository's factory, which is in a project home, to the repository. Change files only in `.churn-home/`, the copy of the home in the worktree. The repository's own files are read only.

The factory's checks and role text may be placeholders or may no longer fit. Read the repository and replace them with what it shows.

Nothing of this work order lands. When the implementer reports the last step `done`, the factory validates the copy and makes a patch of the home, which the owner reads and applies. Run no check, no git command and no commit.

## Keep

- The eight roles and the existing blueprint.
- The lanes `build` and `line-assembly`. If you change the checks of a stage in the blueprint, make the equivalent change in the `build` lane.
- The `definition` check of `line-assembly`, with its command `churn validate-definition`, and the prompts `stages/line-assembly-plan.md`, `stages/line-assembly-implement.md` and `stages/line-assembly-review.md`.
- The owner's explicit Hand in for every later draft: add no grant that hands one in.
- The factory's ID, account, repository, target and merge policy.
- The check names `install`, `typecheck` and `test`.
- `workerDefault: false` on the `install` check.

## Evidence

Every choice below needs evidence from this repository: the file and line that show it. Give that evidence in the plan and again in the implementer's summary.

If the evidence for a choice is missing or contradictory, report `needs_input` and put the open questions to the owner. Never guess, and never leave a placeholder behind silently.

## Choose

- The `install` command.
- The `typecheck` command, which is static only: it runs no tests.
- The full `test` command.
- `checks.test.runFiles`: a glob for the test files, and a command that runs the files named by the repository-relative paths that are appended to it as arguments.
- The protected paths. Keep the existing ones, and add the manifests, lock files, CI and check configuration, guidance files and any other path that the evidence shows needs the owner.
- The guidance files, naming only files that exist.
- The install command in the Bash allow list and in the text of the `implementer`, `tester-fixer` and `spiker` workers, and in the implement stage.
- Where decisions are recorded, in the text of the `planner` and the `curator`.
- Where spike artifacts go, in the text of the `spiker`, the `curator` and the `foreman`.
- The runner's `setupCommands`.

## How checks run

A check runs with `sh -c` from the repository root, without the owner's shell profile. A command must not rely on anything that only that profile sets up, such as a `PATH` entry or a shell function. It gets only a short environment, such as `PATH` and `HOME`: name each other variable that a command needs, never its value, in that check's `inheritEnv`.

## Tell the owner

Put this in the implementer's summary:

- The result is a patch of the project home. Read it before applying it.
- Applying it changes the home, not the repository. The new factory is used only after the owner commits it in the home and approves that commit with `churn home approve`.
- Nothing is pushed.
