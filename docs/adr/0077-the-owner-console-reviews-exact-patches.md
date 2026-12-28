# 0077: The owner console only reads, and the owner applies exact patches

- Status: proposed
- Date: 2026-12-27
- Changed in part by: [0079](0079-supervise-delegated-work.md) (proposed)

## Context

The console of [0075](0075-a-pi-owner-console-is-a-client.md) is a Pi with Pi's own tools, so its assistant could run commands and write files beside the factory. The owner asked for a factory-first console that can still make a small change directly.

## Decision

**The assistant has a fixed read-only tool list:** `read`, `grep`, `find`, `ls`, `churn_evidence` and `propose_edit`, which only records a proposal in memory. The launch allows no other, and the extension blocks any other call.

**The factory is the normal route.** The assistant agrees the scope with the owner and writes it as one message. The owner submits it as external text from `/churn`, and hands it in.

**A direct edit is one exact displayed patch, applied only by the owner's choice.** Nothing is stored or reused: another patch needs another choice.

**The result of a direct edit is an uncommitted change in the main checkout,** with no proof, review or landing.

**This is not isolation.** The read tools can read outside the checkout, and another local process can race the write.

## Consequences

What the assistant reads cannot make it change anything by itself. The costs:

- The assistant cannot run a test or any other command to check what it says.
- A direct edit is not checked by the factory: the owner reads, tests and commits it.

## Alternatives considered

- **Approve a whole turn:** the owner would approve writes that they had not seen.
- **Give the assistant write tools:** text that the model reads could then change the checkout.
- **Apply a diff that the model wrote:** what such a diff does can differ from what it shows.
