# 0073: The owner takes a home patch with one yes

- Status: proposed
- Date: 2026-12-27
- Supersedes: in [0070](0070-home-approval-and-landing-proofs.md), only the rule that the owner applies and commits a patch in separate steps.
- Related: [0061](0061-bootstrap-a-factory-from-a-static-starter.md), [0069](0069-project-homes-pin-declarations.md), [0070](0070-home-approval-and-landing-proofs.md).

## Context

A patch-only order ([0070](0070-home-approval-and-landing-proofs.md)) ends with a file that the owner had to apply, commit and then approve.

## Decision

The patch-only order still writes nothing to the home, and the authority, proof and landing rules of 0070 stay. `churn home approve` without `--commit`, with the home's `HEAD` at the approved commit, offers one finished patch. It shows the order, the diff and the changed checks, and after one interactive yes it applies, commits, proves and approves it. A patch always needs that yes. `--yes --commit <full SHA>` is only for existing commits, and `--commit` reads no patch record.

**Choice.** The oldest usable patch of this checkout, by the time it was ready. It is usable if its base is the approved commit, its file applies, and the result loads with the same factory id and an account that may run.

**Already applied.** A patch is dropped if a commit reachable from the home's `HEAD` or the approved commit, and not from its base, names the order in a `Churn-Order` trailer, or changes exactly the paths, modes and blobs that the patch changes.

**Not taken.** Each unusable patch is named with its reason and a remedy. A home with uncommitted changes and a usable patch is refused. With `HEAD` past the approved commit, a usable patch waits, and `HEAD` is approved in the ordinary way.

**Without a usable patch.** With `HEAD` at the approved commit, a missing, non-applying or non-loading patch on the approved base exits 1. Stale patches alone are named, and the command exits 0 without saying `already approved`.

**Under the merge turn.** After the yes, it checks again that `HEAD`, the registered home and approved commit, a clean home and the patch file are as shown. It commits with the owner's hooks and signing, and undoes the apply if the commit fails. The commit must have the approved commit as its only parent and the reviewed tree. If a hook changed it, it stays unapproved. A commit whose checks fail stays too, and `churn home approve` offers that commit on the next run.

## Consequences

- Cost: the merge turn is held during the commit's hooks and signing, for up to two minutes.
- Cost: taking one patch makes the others on the same base stale.
- Cost: a home can hold a commit that is not approved.

## Alternatives considered

- **Store that a patch was applied.** The home's history already says so, also after a commit by hand.
- **Let `--yes` take a patch.** Nothing would have been reviewed.
- **Reset the home after a failed check.** It could discard the owner's work there.
