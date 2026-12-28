# 0081: One factory can declare lanes

- Status: proposed
- Date: 2026-12-28
- Supersedes: nothing. It changes [0032](0032-the-curator-turns-a-request-into-work-orders.md) and [0078](0078-delegated-factory-authority.md) only as said below.
- Related: [0004](0004-open-factory-spec.md), [0046](0046-external-requests-wait-for-hand-in.md), [0050](0050-each-project-has-one-test-line.md)

## Context

A factory has one blueprint, so every work order takes the same route through the same roles and checks. The owner wants one factory to run several kinds of work, each on its own route. The Open Factory Spec allows one top-level `blueprint` ([0004](0004-open-factory-spec.md)).

## Decision

**A lane is a named blueprint in `x-churn`.** `x-churn.lanes.<id>` holds `goal`, `blueprint` and optionally `checks`. The id matches `^[a-z][a-z0-9-]*$`, and there is at least one lane. The top-level `blueprint` stays required. It is the implicit route, and it has no id.

**The lane is part of the work's identity.** The draft, the request, the work order, the roster and the outbox name it. For the implicit route the roster gives `lane: null`, and outbox events omit the key. An order made on the implicit route stays on the top-level blueprint if lanes are declared later.

**Roles are shared.** A lane declares none. It uses the factory's roles through its stages.

**Checks are additive.** A lane's checks are the factory-wide checks and then its own additions. It can neither drop nor replace one, so a named lane always has the full gate. An addition may not take a factory-wide check's name, and no check may be named `<lane>:<addition>`.

**The pinned definition governs execution, and the current one governs landing.** An order runs the stages of the definition that it was made with. It lands against the lane as the current definition declares it. A lane that was removed blocks the landing; nothing falls back to another route.

**Exception to 0032: Hand in is explicit when lanes are declared.** No curator run hands a draft in by itself. So a grant alone cannot hand in under [0078](0078-delegated-factory-authority.md).

**There is still one test line for each project** ([0050](0050-each-project-has-one-test-line.md)).

## Consequences

One factory serves several routes, and a definition without lanes keeps its shape and hash. The costs:

- Every lane pays for every factory-wide check.
- The owner presses "Hand in" for drafts that would have started by themselves.
- Removing or renaming a lane blocks the orders that are still in it.

## Alternatives considered

- **One factory for each route.** It repeats the roles and checks, and one repository has one factory.
- **Lanes as extra top-level keys.** The spec's schema refuses them.
- **A lane that replaces the factory-wide checks.** A route could then land unchecked work.
- **Fall back to the implicit route when a lane is gone.** Work would land through a route that nobody chose.
