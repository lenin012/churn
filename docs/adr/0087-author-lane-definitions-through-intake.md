# 0087: The owner authors lane definitions through intake

- Status: proposed
- Date: 2026-12-28
- Supersedes: nothing. It supplements [0032](0032-the-curator-turns-a-request-into-work-orders.md), [0046](0046-external-requests-wait-for-hand-in.md), [0070](0070-home-approval-and-landing-proofs.md), [0073](0073-interactive-approval-of-home-patches.md), [0078](0078-delegated-factory-authority.md) and [0081](0081-one-factory-can-declare-lanes.md).

## Context

A lane is declared in `.factory/` ([0081](0081-one-factory-can-declare-lanes.md)), so the owner must write it by hand. The owner wants to ask for one in words, as for other work.

## Decision

**A lane definition is a structured part of the order draft.** The draft's `lane_definition` says to add, change or remove one lane. It is separate from `lane`, which is the order's route.

**It always waits for the owner's Hand in**, also for the first lane and in a factory without lanes. A grant alone never hands it in.

**The order runs on the top-level blueprint, in no lane.**

**Landing does not get easier.** In a repository without a project home, only the owner's merge lands the order, even when it changes no protected path. Protection settings do not change. With a project home, the order is the existing patch-only order, and `churn home approve` applies it.

**Removal warns and does not forbid.** It lists the orders that are still in the lane and warns that their landing will be blocked. It deletes no shared role or prompt file.

## Consequences

The owner can shape lanes without writing YAML. The costs:

- A lane edit cannot be automated.
- A lane edit must keep the factory-wide checks as they are.

## Alternatives considered

- **Let the curator write the lane in the free text of an ordinary order.** Nothing could check it before the work starts.
- **Reuse `lane` for the lane that is defined.** It would mix the route of the order with its subject.
- **Let a grant hand it in.** A factory would change its own routes without the owner.
