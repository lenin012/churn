# 0132: Project-wide driver delegation

- Status: proposed
- Date: 2027-01-01
- Supersedes: the explicit-instruction relay authority of [0130](0130-driver-mcp.md).
- Related: [0072](0072-start-a-claude-code-driver-session.md), [0078](0078-delegated-factory-authority.md), [0079](0079-supervise-delegated-work.md), [0080](0080-bound-delegated-spending.md)
- Superseded in part by [0157](0157-limit-and-attribute-marked-driver-shell-commands.md) (proposed).

## Context

The project driver needs a durable, revocable authority to move existing work without treating a model's claim of owner direction as authentication.

## Decision

The owner may issue one live project-wide driver grant for a registered, admitted canonical checkout, bound to the current side, account and driver route. It must have a future expiry. The owner may revoke it and issue another after revocation or expiry. Issue and revoke are owner CLI operations, recorded with owner attribution in the project store. The exact grant must still be live at each effect.

As a narrow exception to 0078, this project grant authorizes only the driver route's recorded `behavior` answer, Hand in, blocked-order reply, hold, release and retire-task actions. The grant's stored actions and choices are what is enforced; issuance stores those six actions and the choice `behavior`. An answer is allowed only when every question in the recorded pending batch has a type among the stored choices, so an untyped question is never covered. Hand in retains the request's external origin. The driver hands in a draft on its own lane only: any explicit lane is refused, even the draft's own. A draft that rests on a taken default ([0097](0097-opt-in-to-curator-defaults.md)) waits for the owner. Each effect and its driver attribution are recorded atomically, with its target and grant. Replay must match the recorded operation; it also finishes what the action left unstarted ([0145](0145-recover-driver-relay-follow-up.md)). The grant has no spending ceiling or console work link and does not change console outcome grants or their bounds.

Existing admission, review, owner gates and exact-commit checks remain in force. A merge under the grant is not offered; the owner merges. Any future merge under the grant requires a new dispatch. An expired or revoked grant stops new driver effects; it does not undo completed work. The driver cannot administer grants. Shell `churn merge` and other direct shell calls retain their existing authority and attribution: the CLI trusts its caller, and this route is not OS isolation.

The project-scoped MCP order read exposes `orderRevision` in its digest and full forms. The request read exposes `revision` in both forms. Callers supply the corresponding revision to guarded relay actions; a stale revision is refused.

## Consequences

The owner can delegate these project actions without approving each one. The audit distinguishes the driver's effects from owner actions, while expiry and revocation stop further delegated effects.

## Alternatives considered

- Rely on claimed owner instructions: the server cannot authenticate them.
- Reuse a console outcome grant: its scope and spending machinery govern different work.
- Apply the console's Hand in rule, which refuses every factory with lanes: driver Hand in would then be useless in every such factory, including the starter. The driver's rule is narrower and refuses only an explicit lane.
