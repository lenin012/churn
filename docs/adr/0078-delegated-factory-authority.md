# 0078: Only an outcome grant authorizes delegated work

- Status: proposed
- Date: 2026-12-27
- Supersedes: nothing. It changes [0046](0046-external-requests-wait-for-hand-in.md) only as said below.
- Related: [0044](0044-a-key-makes-a-command-run-once.md), [0070](0070-home-approval-and-landing-proofs.md), [0075](0075-a-pi-owner-console-is-a-client.md), [0077](0077-the-owner-console-reviews-exact-patches.md), [0079](0079-supervise-delegated-work.md), [0080](0080-bound-delegated-spending.md), [0081](0081-one-factory-can-declare-lanes.md)

## Context

The owner wants to delegate an outcome and not press a button for each step. Today each external draft waits for "Hand in" ([0046](0046-external-requests-wait-for-hand-in.md)), and the [owner console](0075-a-pi-owner-console-is-a-client.md) acts only on the owner's choice. An assistant that reads outside text must not be able to widen what it may do.

## Decision

**An outcome grant is the only thing that authorizes.** It holds:

- the owner's outcome and its criteria, each with an id, its exact text, a check kind, and evidence `automated` or `visual`;
- path patterns, each an exact path or `dir/**`, and paths to leave alone;
- allowed actions and allowed choice kinds;
- limits, an expiry, and optionally one request (a feature's id is its request's id).

**Project and session bounds only narrow a grant.** A grant is bound to the canonical repository, side, account and route.

**A confirmation is the owner's one-time yes to one exact action, target, revision and input.**

**Only `/churn` handlers issue, change or confirm.** The model's tool list must never hold these. This is a guardrail and not isolation, because the CLI trusts its caller.

**Exception to 0046:** a live outcome grant may hand in an external draft whose exact revision fits it. The text stays external. Outside a grant, 0046 is unchanged.

**Eligibility uses recorded facts, never an assistant's claim.**

- A question's kind comes from the curator. It is necessary and not sufficient. Today a question carries no kind, so the curator's questions must gain one.
- Kinds `breaking` and `behavior`, or no kind, always go to the owner.
- A draft's outcomes must equal the approved criteria word for word.
- Paths are checked at hand-in, and again on the real change at landing.

**Races.**

- Validation, effect and audit entry are one `BEGIN IMMEDIATE` transaction, so a revoke lands wholly before or after it.
- The user config is read just before that transaction.
- The last grant check at landing comes just before the fast-forward. A later revoke undoes nothing.

**Pause, revoke and expiry stop new operations, launches and foreman landings.** Running work finishes and is reported. The owner's reply then continues the work as the owner's own.

**Direct edits, admission, review, checks and protected paths keep their owners.**

## Consequences

Work inside a grant moves without the owner, and what may move is written down before it does. The costs:

- External work can be handed in and landed before the owner reads its draft.
- Word-for-word criteria refuse a draft that only rephrases one.
- A revoke cannot stop running work or undo a landing.
- A caller with the owner's rights can bypass all of it.
- Grants, confirmations and the audit entries change the database.

## Alternatives considered

- **Let the assistant judge whether work fits.** Text that it reads could steer the judgment.
- **Trust the curator's kind alone.** A wrong label would open the gate.
- **Give the assistant a tool that confirms.** It could then approve its own request.
- **Kill running work on revoke.** It leaves half-made changes and spends a retry for no gain.
