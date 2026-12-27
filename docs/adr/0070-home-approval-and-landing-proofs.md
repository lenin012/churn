# 0070: The owner approves a home's commit, and landing proofs name it

- Status: proposed
- Date: 2026-12-27
- Supersedes: nothing. For a factory with a project home it extends how [0028](0028-a-merge-lands-the-proved-commit.md) and [0048](0048-named-tests-at-the-station-full-checks-at-merge.md) prove what lands.
- Related: [0069](0069-project-homes-pin-declarations.md) (homes and pins), [0061](0061-bootstrap-a-factory-from-a-static-starter.md) (the first approval), [0062](0062-prove-check-changes-from-the-landing-commit.md) (changed checks without a home), [0073](0073-interactive-approval-of-home-patches.md) (taking a patch).

## Context

With a home ([0069](0069-project-homes-pin-declarations.md)), a change to the factory is not part of a code change. No review or merge reads it, and one commit cannot hold both.

## Decision

**Approval.** `churn home approve` is the owner's command. It shows the diff from the approved commit, loads both definitions, and refuses another factory id or an account that may not run. If a check changed, it runs on the code's merge target every check of the new commit, those that it removes, and one file for each new or changed `runFiles`, with the owner's rights. It holds the repository's merge turn, and changes nothing if the branch, the revision or the approved commit moved meanwhile. It keeps the commit reachable as `refs/churn/approved/<commit>` and writes it to `config.yaml`. `--yes` needs the full SHA.

The first approved commit needs no such check: `churn onboard` registers the starter (0061), and `churn home migrate` a copy that loads to the same definition.

**Proof identity.** A landing proof is a merge's own run of a check, or of its `runFiles` on a file, and names the code commit, the home commit and the command. A worker's pass, or a proof under another home commit, does not count.

**Landing authority.** The approved commit at the time of the merge decides the checks, protected paths, merge policy, account and review requirement, whatever the order's pin. Every declared check runs. A check that a task names and the factory no longer declares is dropped. A `runFiles` that differs from the pin's is also proved on one file. A foreman merges only under `merge.policy: auto`. If the approval moves during a merge, the merge tries again under the new one. The order records the home commit that it landed under.

**The patch-only order.** A work order that adapts a home has only its planner and implementer. They edit a copy of the pinned home, `.churn-home/`, in the order's worktree, and nothing else may change. Churn writes a patch, checks that it applies to the pin and loads with the same id, and writes nothing to the home. The order ends with no commit, review, check or merge. The owner applies the patch, commits it in the home, and approves that commit; `churn home approve` can do all three in one step ([0073](0073-interactive-approval-of-home-patches.md)).

**Staging.** There is no atomic landing across two repositories: land code that works with both declarations, approve the home, then land the rest.

## Consequences

- A code change lands only on proofs made under the declarations in force.
- Cost: a factory with a home always runs every check at a merge.
- Cost: an approval reaches open orders at their merge, but not their workers.
- Cost: an approval with changed checks takes as long as a gate, and merges wait for it.
- Cost: a patch is unreviewed until the owner reads it, and it applies only while the home is near its base.
- Cost: a merge killed after its fast-forward and run again may record a later home commit than the one that proved it.

## Alternatives considered

- **Use the home's newest commit.** Anything that can commit there would change the rules without the owner.
- **Workers commit to the home.** A worker could then change the rules that judge its work.
- **One order that lands in both repositories.** A failure between the two leaves them out of step, with nothing to undo it.
- **Judge a landing by the order's pin.** A tightened check or policy would not apply to work already open.
