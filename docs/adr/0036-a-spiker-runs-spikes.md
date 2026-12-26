# 0036: A spiker runs spikes, with commands nobody listed

- Status: accepted
- Date: 2026-12-26
- Supersedes: nothing. For the role `spiker` only, it replaces two rules of [0033](0033-a-worker-runs-checks-and-a-pass-is-proof.md), listed under "What changes in ADR 0033". The rest of 0033 stands, for the spiker too.
- Changed in part by [0045](0045-a-worker-deletes-a-file-with-sf-rm.md).

## Context

The factory could not run a spike: work whose result is evidence for a decision, not a change to the product. The only worker that writes, the implementer, is refused every command that is not on its list. A spike needs commands nobody can list ahead of time: another runtime, timing loops, `git clone` into a scratch directory, a test server. So the owner's steering session ran spikes by hand, and their reports sat in `.hc-reports/`, which git ignores.

The owner also requires that a role's instructions are not trusted to enforce a limit. Where a rule can express a limit, a rule must enforce it.

## Decision

**A work order of kind `spike` goes to the worker `spiker`.** Its result is a directory `spikes/<name>/` with the code, a script that reruns the measurements, and `REPORT.md`, which merges with the code. The report gives each finding with the command and the output that shows it, and says what was not verified.

**The spiker runs with `access: write` and `unlisted: auto`** ([0019](0019-roles-render-to-isolated-launches.md)). A classifier judges each command that no rule covers. The implementer keeps `unlisted: deny`.

**The spiker may run tests directly.** The checks `install`, `typecheck` and `test` still decide its task and the merge.

**The spiker's scripts may run `sf`,** only against throwaway `SF_STATE_DIR` and `SF_CONFIG_DIR` directories and a test `HC_SESSION`, with `SF_WORKER` cleared for that child process only. They must run `packages/sf/src/main.ts` of the worktree. The installed `<state>/bin/sf` sets the owner's directories itself, whatever its caller set.

**Protected paths do not change.** The owner merges each spike that has a `package.json`.

## What changes in ADR 0033

| It said | Now, for the spiker only |
|---|---|
| "Workers are not permitted to run the underlying test commands directly." | The spiker may. Such a run is never a proof. |
| "`sf check [name]` is the only `sf` command a worker may run." | The spiker itself still runs only `sf check`. A script of its spike may run other `sf` commands under the conditions above. |

When `SF_WORKER` is set, the CLI still refuses every command but `check`. A pass of `sf check` is still the proof.

## What holds each limit

Deny rules in the role, and those the adapter adds for every role, hold the worker's own tool calls:

| Limit | Rule | How far it holds |
|---|---|---|
| No push | `Bash(git push)`, `Bash(git push *)`, `Bash(git * push)`, `Bash(git * push *)` | Commands the worker types, also inside a compound command. Not a push from a script, or with git called by its full path. |
| No edit of the owner's state, config and Claude Code files | `Edit(...)` on `~/.local/state/software-factories/**`, `~/.config/**`, `~/.claude/**`, `~/.claude.json` | The file editing tools, Write included, and the shell writes that Claude Code recognizes. No other shell write, and no script. |
| No reading of secrets | `Read(...)` on `.env*`, `**/*.pem`, `**/*.key`, `**/*secret*`, `**/*credential*` | Files under the worktree. Outside it, only the adapter's denials of `.env` files and the factory's config apply. |

Instructions only, because no rule expresses them:

- Work stays in `spikes/<name>/`, and an experiment outside it is undone before the report.
- `sf` runs only against throwaway state. A deny rule for `sf` would also refuse `sf check`.
- API credit is spent only if the order says so, and never over its cap.

**Rules are not a sandbox.** A script the worker runs is not held by them.

Not verified: a test shows that the rules are in the loaded role. No attempt has shown yet that Claude Code matches each form, in particular the `~/` paths and a `*` in the middle of a command. A limit whose form does not match is an instruction only, until its rule is corrected.

## Consequences

- A request for a spike goes through the curator and the factory like any other work, and its report is kept in git.
- Cost: the same command can be allowed in one run and refused in another, because a classifier decides.
- Cost: auto mode can raise a dialog that hc does not report. The attempt then ends at its limit of 120 minutes.
- Cost: the checks prove that the product still passes. They do not run the spike's own tests, because `spikes/` is not an npm workspace, and they do not judge the findings. The owner reads the report.
- Cost: the push rules also refuse harmless commands that hold the word, such as `git stash push -m x`.
- The blueprint's review stage leads back to `implement`. When the factory has a reviewer task, changes asked of a spike need an edge to the spiker.

## Alternatives considered

- **Give the implementer `unlisted: auto`.** One role fewer, but every product change would then rest on a classifier's judgment.
- **List the commands a spike needs.** Each spike needs others, so the list would never be complete.
- **Keep running spikes by hand.** The owner's session does the checks and commits, and the reports stay out of git.
- **A hook that enforces the spike's directory.** It would hold only the worker's own tool calls, like the rules, and an experiment in `packages/` is allowed until the report.
- **Take `**/package.json` off the protected paths under `spikes/`.** The owner chose to merge those spikes.
