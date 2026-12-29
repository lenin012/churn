# 0116: Ship `line-assembly`, a lane for changes to a factory, with a runtime-supplied reference and definition check

- Status: proposed
- Date: 2026-12-29
- Supersedes: nothing. It extends [0070](0070-home-approval-and-landing-proofs.md) only for reviewed `line-assembly` patches.
- Related: [0081](0081-one-factory-can-declare-lanes.md), [0082](0082-installations-run-owner-selected-releases.md), [0087](0087-author-lane-definitions-through-intake.md), [0106](0106-pause-starts-until-a-compatible-runtime-is-selected.md)

## Context

A change to a factory went the route of product code. Its workers had no account of what the loader accepts, and no check showed before landing that the changed definition still loads.

## Decision

**A lane `line-assembly` with a check `definition` that runs `churn validate-definition` changes a factory's own definition.** The name and that command together give the route; a lane with only one of them stays the project's own. One request makes one work order, never a feature, that changes only `.factory/`, and only the owner lands it. The starter declares the lane beside `build`.

**The check runs in the gate's own runtime on the exact source that it proves.** It starts no shell, and without that source it fails.

**The runtime brings the reference on factory definitions** to the lane's planner, implementer and reviewer, so it matches the loader that judges their work.

**With a project home, the order makes a patch that a review reads.** This extends 0070: the patch is offered for `churn home approve` only after the review approves it, and only for the approved base and the reviewed tree.

**A lane definition ([0087](0087-author-lane-definitions-through-intake.md)) stays in no lane,** on the top-level blueprint. An existing factory adopts the lane that way, at the owner's request. Churn's own factory does too: it adopts the lane by the guide's request, after `churn update` has selected a release with this code.

## Consequences

A definition that does not load cannot land by this route. The costs:

- Adoption takes two steps, also in Churn's own factory: first the update of the runtime, then the order that adds the lane.
- The database version rises, so a rollback to the previous release needs its backup ([0082](0082-installations-run-owner-selected-releases.md)).
- One request makes one order, so a change too large for one order takes several requests.

## Alternatives considered

- **Run the check through the shell.** `churn` may not be on `PATH`, and may be another runtime.
- **Keep the reference in each factory.** It would fall behind the loader.
- **Replace a custom lane of the same name.** The owner's lane would change without a request.
