# 0085: Full checks run after every N landings, and a failure drafts one integration repair

- Status: proposed
- Date: 2026-12-28
- Supersedes: nothing. For a project with layered checks only, it replaces parts of two ADRs; the rest of each stays:
  - Of [0084](0084-layered-checks.md): that `full-check` records nothing, that an implementer runs only `typecheck` and `unit`, and which worker runs take the test line's turn.
  - Of [0051](0051-an-implementer-runs-only-the-typecheck.md): that an implementer's only check is `typecheck`, for the integration worker.
- Changed in part by [0094](0094-run-changed-full-check-files-before-landing.md) (proposed).
- Related: [0050](0050-each-project-has-one-test-line.md), [0081](0081-one-factory-can-declare-lanes.md), [0082](0082-installations-run-owner-selected-releases.md)

## Context

With layered checks, an ordinary merge leaves out the `full` checks (0084). Nothing runs them by itself, so a change that breaks one can stay on the default branch for long. The owner's need: the slow checks run often enough to find such a break, without delaying a landing, and a break gets a repair that the owner can start.

## Decision

**Opt-in.** With layered checks on, a full run comes after every `x-churn.layeredChecks.fullEveryMerges` landings (a positive integer, default 10). The definition must have a lane `integration` whose build stage uses the role `integration`.

**What counts.** Only Churn's own landings that move the default branch after opt-in. Slices landing on a feature branch, no-ops, failed merges, outside commits and replays do not count.

**Opt-in tip.** It is the default branch's tip when Churn first sees the switch on. Turning the switch off forgets the tip, the count and the open failing period.

**The run.** It runs every declared level on one exact commit in a copy of its own. It takes no turn in the test line and no landing lock. Each project has at most one run at a time, manual runs included. `churn update` does not wait for it.

**Verdicts.** A failed or timed-out check is a failure. A check that a signal ended, or that never started (spawn error, shell exit 126 or 127), gives no verdict. Neither does a run whose checks changed the copy. So a check whose command is missing opens no failing period, and only the run's log says so.

**Recovery.** A run whose process died is restarted once. After a second death it ends `interrupted` and its count is spent, so a polled roster cannot restart it forever.

**Status.** Commit order on the default branch decides, not completion order. A result for an ancestor of the newest judged commit, or of the opt-in tip, changes nothing. For the same commit, the later completion wins. A result for a commit off the branch is recorded only. A failure keeps Last pass. The failing range runs from the last full pass, or else the opt-in tip, to the first failed commit.

**Repair.** Each failing period gets one external draft, pinned to the lane `integration`. Only Hand in, or a confirmation that the named-lane path already accepts, starts work.

**Exception to 0051.** The build role `integration`, in the lane `integration` only, gets the typecheck and `integration` diagnostics for the files it names or changes. Its integration check always takes the test line's turn. Every other implementer and every reviewer is unchanged.

**Kept.** The authority to hand in (0081), release selection (0082), the merge gate and protected paths.

## Consequences

- A break of a `full` check is found within about N landings, and no landing waits for it.
- Cost: the failing range can hold several landings, and the repair must find the cause among them.
- Cost: a factory with layered checks must declare the lane and the role, or it is invalid.
- Cost: a full run competes with workers for the machine, since it takes no turn.
- Cost: a check whose command is missing stays unnoticed unless the run's log is read.

## Alternatives considered

- **Run the `full` checks at each merge.** That is what 0084 removed.
- **Run them on a timer.** It runs when nothing changed, and needs a process that stays alive.
- **Revert the failing range by itself.** It needs authority that no one has given, and it can remove good work.
- **Start the repair by itself.** Only the owner's Hand in starts work.
