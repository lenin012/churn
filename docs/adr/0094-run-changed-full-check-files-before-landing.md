# 0094: A merge runs the changed files of each `full` check

- Status: proposed
- Date: 2026-12-28
- Supersedes: nothing. For a definition with layered checks only, it replaces parts of two ADRs; the rest of each stays:
  - Of [0084](0084-layered-checks.md): that no name adds a `full` check to an ordinary merge, that an implementer runs only the typecheck and its unit files, and which worker runs take the test line's turn.
  - Of [0085](0085-periodic-full-checks-and-integration-repairs.md): that every implementer but the integration worker is unchanged.
- Related: [0050](0050-each-project-has-one-test-line.md), [0062](0062-prove-check-changes-from-the-landing-commit.md)

## Context

An ordinary merge leaves out the `full` checks (0084). So an integration test that a change adds or edits can land without ever having run, and a full run finds that only after the landing.

## Decision

**An ordinary merge runs the changed files of each `full` check that has `runFiles`:** the files that match it and that the commit to land adds or changes on the target. It runs after the other checks, in one `runFiles` command for each check.

**Each file has a proof of its own on the exact commit.** A file that has one is not run again. A failed run stops the merge.

**The whole command of a `full` check never stands in.** A changed file that the command cannot take literally stops the merge.

**The safeguard stays.** With no other check to run and no such file, only the owner merges.

**An implementer of a named lane may run such files of `integration`,** if its task has that check with `runFiles`. It names files that its order adds or changes since it left its target, a feature branch for a slice. The bare `churn check` leaves the check out. A run takes a turn in the test line at any level, its files are not remembered, and neither it nor the attempt's end proves anything.

**Kept:** full runs (0085), the gate for a change of a check, a level or the switch (0062), and the test line (0050). The integration worker is unchanged.

## Consequences

- A changed test of a `full` check runs before it lands.
- Cost: a merge that changes slow tests holds the test line longer.
- Cost: a change that breaks an unchanged integration test still lands.
- Cost: a changed file that was already broken blocks its order.

## Alternatives considered

- **Only the check named `integration`.** The merge needs no name: any `full` check with `runFiles` has the same gap.
- **Run the whole layer at each merge.** It is the slow suite that 0084 took out of ordinary merges.
- **Let a station run only committed changes.** A worker does not commit, so it could not reproduce a failure in the test that it is writing.
