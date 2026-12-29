# 0083: An owner gate guards a named lane's merge

- Status: proposed
- Date: 2026-12-28
- Supersedes: nothing. It changes [0048](0048-named-tests-at-the-station-full-checks-at-merge.md), [0055](0055-blocked-orders-name-the-owner-action.md) and [0063](0063-one-plan-and-warm-implementers-for-a-feature.md) only as said below.
- Related: [0007](0007-checks-gates-transitions.md), [0028](0028-a-merge-lands-the-proved-commit.md), [0044](0044-a-key-makes-a-command-run-once.md), [0049](0049-a-review-approves-each-change.md), [0081](0081-one-factory-can-declare-lanes.md)
- Affected by [0091](0091-send-back-an-order-waiting-for-the-owners-merge.md) (proposed) and [0111](0111-studio-owner-looks-without-automated-capture.md) (proposed), for the lane `studio-layout` only.

## Context

A lane ([0081](0081-one-factory-can-declare-lanes.md)) may make work that a check and a review cannot judge, such as a screen that must match a mockup. The owner has to look at what was rendered before it lands. A blueprint can declare a gate ([0007](0007-checks-gates-transitions.md)). "Gate" already means the checks of a merge, so this one is always called an **owner gate**.

## Decision

**Where it applies.** An owner gate exists only in a named lane whose review stage declares a blueprint gate that opens on `approve`. Every other order is unchanged.

**Answers.** An answer whose edge leads to the merge stage is affirmative. Any other answer is a revision.

**What the owner sees.** The order's blocked reason must list the absolute path of each screenshot and of its mockup, and the exact reply to send. It shows in the roster and under "Needs you".

**Evidence** is local to the order, in `<order directory>/evidence/` with a `manifest.json`. It is not committed.

**Binding.** A gate code is made from the order, the review attempt, the change's identity ([0049](0049-a-review-approves-each-change.md)) and a digest of the manifest, the screenshots and the mockups. The first line of the owner's reply must be exactly `<answer> <code>`. Later lines are directions, and a revision requires them. No model interprets the reply.

**Nothing else approves:** not an ordinary reply, worker input, delegated input, a retry, a release, a retired task, a direct merge, or a duplicate or stale code. This changes [0055](0055-blocked-orders-name-the-owner-action.md), where a reply is never approval, only for the exact reply above.

**What invalidates an approval:** a changed diff, a changed evidence file or mockup, a newer review, or any attempt started after the owner gate opened. The landing must check this again on every try, also after a rebase. A clean rebase that keeps both the change's identity and the digest keeps the approval.

**Revision.** Work returns to the stage that the edge names. It then needs a new render, a new review and a new owner look. The answer is owner input, so the count of rejected reviews starts again, as with any reply.

**What stays.** The review requirement, the full landing gate, protected paths, holds and `merge.policy` are unchanged. The approval replaces none of them.

**Evidence and proofs.** A lane's own check may read its order's evidence at the landing. Its result depends on files outside the commit, so an earlier pass must never be reused. This changes [0048](0048-named-tests-at-the-station-full-checks-at-merge.md), where an earlier merge's proof of the same commit counts.

**Splitting.** A feature in a lane with an owner gate is handed in as one order for each slice, never as a one-order feature ([0063](0063-one-plan-and-warm-implementers-for-a-feature.md)) or on a feature branch.

## Consequences

The owner approves exactly what they were shown, and that is what lands. The costs:

- Each order in such a lane waits for the owner once more.
- A rebase over other `herdr-app` changes needs a new render.
- A driver session can run `churn say`, so it can send a gate reply. It must send only the owner's own words, and the code cannot enforce that.

## Alternatives considered

- **A new CLI command to approve.** `churn say` already takes the owner's words and can run them once ([0044](0044-a-key-makes-a-command-run-once.md)).
- **A model reads a free-text reply.** A wrong reading lands what the owner did not approve.
- **A general workflow engine.** Only one point, after an approving review, needs the owner.
- **Commit the PNGs.** It grows the repository with evidence that describes one order.
