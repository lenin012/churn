# 0095: A check gets a short environment, and Churn's Git runs no hooks in order worktrees

- Status: proposed
- Date: 2026-12-28
- Supersedes: nothing

## Context

A declared check runs a shell command on code that a worker wrote, with the whole environment of the process that starts it: the wrapper of an attempt, a merge, a home approval, a full run or a release preparation. That environment can hold tokens and keys that the check does not need. Git in an order worktree also runs whatever hooks its configuration names, and a worker can change the files those hooks are read from.

## Decision

**The environment of a check.** A declared check, factory-wide or of a lane, may set `inheritEnv` to a list of variable names. It holds names, never values. A check must inherit only the baseline and the names in its own list:

- `PATH`, `HOME`, `USER`, `LOGNAME`, `SHELL`, `TMPDIR`, `TMP`, `TEMP`, `TERM`, `COLORTERM`, `LANG`, `LANGUAGE`, `LC_ALL`
- `LC_ADDRESS`, `LC_COLLATE`, `LC_CTYPE`, `LC_IDENTIFICATION`, `LC_MEASUREMENT`, `LC_MESSAGES`, `LC_MONETARY`, `LC_NAME`, `LC_NUMERIC`, `LC_PAPER`, `LC_TELEPHONE`, `LC_TIME`

A variable that is absent where the check is started stays absent.

**At every gate.** The list applies at every gate at once. What the wrapper hands to a worker's `churn check` is filtered first, and each check's own list is applied again when it runs. An account's exclusions (`dropEnv`) still win at a station, so a declared name can be absent there and present at a merge.

**Marks.** The factory's own marks, such as `CHURN_WORKER` and `CHURN_CHECK`, can never be inherited. The factory sets them itself where a check is to have them.

**Releases.** The `npm ci` that makes a release ([0082](0082-installations-run-owner-selected-releases.md)) is not a declared check and keeps its environment.

**Git hooks.** Git hooks are off for Churn's Git in order worktrees, with no exception. The `wt` creation hooks keep the rule of [ADR 0023](0023-an-approval-covers-one-change.md).

## Consequences

- A check sees no token or key that its declaration does not name.
- This is not a sandbox. A check runs as the owner, reaches the files under `HOME` and the network, and may start Git with hooks itself. Git filters and signing programs still run.
- A check that relied on another variable fails until it declares the name.
- An owner's `post-checkout` or `pre-commit` hook no longer runs in order worktrees.

Related: [0023](0023-an-approval-covers-one-change.md), [0048](0048-named-tests-at-the-station-full-checks-at-merge.md), [0061](0061-bootstrap-a-factory-from-a-static-starter.md), [0062](0062-prove-check-changes-from-the-landing-commit.md), [0069](0069-project-homes-pin-declarations.md), [0070](0070-home-approval-and-landing-proofs.md), [0082](0082-installations-run-owner-selected-releases.md), [0084](0084-layered-checks.md), [0085](0085-periodic-full-checks-and-integration-repairs.md).

## Alternatives considered

- Drop variables by name or prefix: a secret under a name nobody listed would still reach the check.
- One list for the whole factory: every check would get what only one needs.
- Keep hooks and check their files before each Git command: a worker can change a hook between the look and the run.
