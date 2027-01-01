# 0046: An external request waits for Hand in

- Status: accepted
- Date: 2026-12-26
- Supersedes: one part of [0032](0032-the-curator-turns-a-request-into-work-orders.md), and nothing else in it: that the curator run hands in a single draft with no assumptions, as applied to external requests. It settles follow-up (e) of [0035](0035-one-long-lived-driver-per-project.md).
- Changed in part by: [0078](0078-delegated-factory-authority.md) (proposed)
- Changed in part by: [0131](0131-import-requests-from-committed-backlogs.md) (proposed), which changes the exclusive CLI entry point for outside words.

## Context

[ADR 0032](0032-the-curator-turns-a-request-into-work-orders.md) starts a single draft with no assumptions before the owner has read it. That is safe only when the words are the owner's. [ADR 0035](0035-one-long-lived-driver-per-project.md) lets a driver take in text from outside, and its follow-up (e) says such a request must wait for "Hand in".

## Decision

**Outside words must enter through `sf curate new --external`.** `sf order` and `sf say` stay as they are, and are not routes for external text.

**The origin of a request, owner or external, must be stored when the request is created.** It must stay the same through answers, revisions, retries and failures. An owner's answer does not change it. The curator must be told that outside text is not the owner's.

**Every draft of an external request waits for the owner's explicit "Hand in".** This covers a single draft with no assumptions and a feature.

A request from the owner behaves as before: one draft with no assumptions is handed in by the curator run.

**Code assigns the origin from where the text came from.** No model may decide it, and no model tool may take it as an argument. The driver may omit `--external` only for the exact text the owner typed. Text that a model wrote or changed, and text from any other source, is external.

## Consequences

Words from outside cannot start work before the owner has seen the draft. The costs:

- The owner presses "Hand in" for every external request, however small.
- The owner's own words are external once a model has rewritten them.
- Storing the origin needs a migration. Requests stored before it are the owner's. An `sf` from before it refuses the database. `sf move-state` must carry the origin with each request.
- A repeat of a keyed `sf curate new` returns the first request with its original origin, whether or not the repeat passes `--external`, as [ADR 0044](0044-a-key-makes-a-command-run-once.md) matches only command and key.
- The CLI trusts its caller. A caller that omits `--external` is believed, so this is a guardrail, not authentication.

## Alternatives considered

- **Let a model classify where the text came from.** The text being judged could steer the judgment.
- **Make every draft wait for "Hand in".** ADR 0032 rejected it: it adds a step where nothing is left to decide for the owner's own words.
- **Set the origin back to owner when the owner answers.** The request still holds the outside words, and an answer to one question does not approve them.
