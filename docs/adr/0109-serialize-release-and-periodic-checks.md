# 0109: The checks of an update and a periodic full run of one project take turns

- Status: proposed
- Date: 2026-12-29
- Supersedes in part [0085](0085-periodic-full-checks-and-integration-repairs.md): only that `churn update` does not wait for a full run, and only for a periodic run. The rest of 0085 stays.
- Related: [0050](0050-each-project-has-one-test-line.md), [0082](0082-installations-run-owner-selected-releases.md), [0099](0099-bounded-merge-priority-in-the-test-line.md)

## Context

`churn update` runs every declared check of its candidate (0082). A periodic full run does the same on the default branch (0085). For the source project of a release, the two can run at once, so one machine runs the slow suite twice and each can make the other's checks fail or time out.

## Decision

**The check turn.** The declared checks of a forward `churn update` and a periodic full run of one project do not run at the same time. Two updates take turns in the same way. The turn is a lock in `<state folder>/check-turns/<key>/`, where the key comes from the canonical path of the main checkout. So it is per installation and project: linked worktrees share it, and other repositories and state folders do not. It needs no migration.

**Who takes it, and when.** An update takes it for its source checkout just before the first declared check, and gives it back after the last, before the switch. Installing the candidate and reading its release and definition are outside. A periodic run takes it after it has released the release guard and fixed its commit, and gives it back before it stores its result. Manual full checks, rollback, merges and diagnostics do not take it. The wait is outside every check, so it uses none of a check's time limit.

**Seeing the wait.** An update prints `waiting for the project's periodic full run of <sha> (process <pid>) to end`. A periodic run writes the same kind of line to `full-checks/run.log`. While it waits for update checks, the project's `fullChecks` entry in `churn roster --json` has `waitingRun`, the full commit SHA, and the roster mod shows the short one. It changes no result.

**A holder that died.** Its lock is free at once, but its checks may still run. The holder records the process group of each check before the check's command begins. The next holder sends such a group TERM, and KILL after 5 seconds, and starts no check before the group has ended. It signals a group only while its leader is the recorded process. A group whose leader has ended is only waited for. SIGHUP, SIGTERM or SIGINT ends a waiting command: an update removes its candidate and selects nothing, and a periodic run is restarted once, as after any death (0085).

**Not the test line (0050, 0099).** A full suite in the line would hold up landings. A periodic run still takes no turn in the line and no landing lock. This wait lets no merge go ahead of an update, and the bound of 0099, two new priority grants ahead of the oldest live waiting diagnostic, concerns only that line.

**Not the release guard (0082).** Every command shares it, so holding it for a wait would stop work or the switch. An update still refuses active work before it prepares a candidate, and the guard and its check at the switch stay.

## Consequences

- An update can wait for a whole full run, and a periodic run for all the checks of an update.
- Work can start while an update waits. The switch then refuses, after the checks have run.
- A group that a dead holder left, with no leader, blocks the turn until it ends. The owner may have to end it.
- A process that leaves its check's group is not seen, and can overlap the next suite.
- An update gives the turn back before it switches, so a periodic run can run through the switch. After a switch to another schema, the run cannot store its result and is restarted once, as can already happen.
- A manual full check can still run at the same time as an update or a periodic run.

## Alternatives considered

- The test line: landings would wait for full suites.
- The release guard: it would stop other commands for the whole wait.
- A row in a database: it needs a migration, and a project's database is not the installation's.
- A longer time limit: the two suites would still compete, and a stuck check would take longer to find.
- A turn for each check: the two suites would interleave, and either could wait again after each check.
