# 0092: The owner can discard a request that is not handed in

- Status: proposed
- Date: 2026-12-28
- Supersedes: nothing
- Changes in part: [0032](0032-the-curator-turns-a-request-into-work-orders.md), by adding an end of a request other than Hand in.
- Related: [0043](0043-the-outbox-holds-outward-events.md) for the outbox, [0044](0044-a-key-makes-a-command-run-once.md) for keys, [0046](0046-external-requests-wait-for-hand-in.md) for drafts that wait, [0068](0068-admit-repositories-by-installation-side.md) for admission, [0078](0078-delegated-factory-authority.md) for delegated work.

## Context

A request that the owner no longer wants has no end. It stays in the list and in the floor as open work, a waiting draft can still be handed in, and a running curator goes on spending.

## Decision

**Only the owner discards, with `churn curate discard <request id> [--key <key>]`.** It takes a request that is `running`, `asked`, `drafted` or `failed`. A handed-in request is refused: the refusal names the work orders that the records link to it, to cancel them, or says that no record does. No grant or confirmation gives this authority.

**`discarded` is terminal.** The request takes no answer and no Hand in, and a late result of its curator is not stored. Its text, entries and reason are kept. It is no unfinished work of a grant, and pending supervision, intents and decision packets for it are dropped.

**The curator is stopped after the commit.** The request records its curator's process id and start time. The process group is killed only while the recorded leader has that start time, so a reused id is never signalled. If the group cannot be ended, the command says so, and the request stays discarded.

**A key makes it run once** ([0044](0044-a-key-makes-a-command-run-once.md)). It adds no outbox event ([0043](0043-the-outbox-holds-outward-events.md)).

## Consequences

- The owner can clear requests without handing them in.
- If the first call dies between the commit and the stop, a repeat does not stop the curator, though its result is still refused.
- A curator that was already running at the migration has no start time, so it is not stopped, and the command says so.
- Discarding the repair draft of a failing period ([0085](0085-periodic-full-checks-and-integration-repairs.md)) gives no new draft until the full checks have passed and failed again.
- The schema version rises, so a rollback to the previous release needs its backup ([0082](0082-installations-run-owner-selected-releases.md)).

## Alternatives considered

- Delete the request: it loses the record of what was asked and drafted.
- Let delegated authority discard: it is a decision to give work up, which the owner has not delegated.
