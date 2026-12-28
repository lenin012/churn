Adapt this repository's starter factory to the repository. Change only files under `.factory/**`.

The starter's checks are placeholders that prove nothing, and its role text knows nothing about this repository. Read the repository and replace them with what it shows.

## Keep

- The eight roles and the existing blueprint.
- The factory's ID, account, repository, target and `auto` merge policy.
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

A check runs with `sh -c` from the repository root, without the owner's shell profile. A command must not rely on anything that only that profile sets up, such as a `PATH` entry or a shell function. It gets only a short environment, such as `PATH` and `HOME`: name each other variable that a command needs, never its value, in that check's `inheritEnv`. Changed checks must pass on the exact commit that would land before they become the gate.

## Tell the owner

Put this in the implementer's summary:

- This first order stops because it changes the protected `.factory/**`. Read the protected diff before merging it.
- After it, an ordinary approved order that passes the checks lands automatically on the local default branch, without a question to the owner.
- A change to a protected path still waits for the owner.
- Nothing is pushed.
- Only the owner decides whether to change `merge.policy`.
