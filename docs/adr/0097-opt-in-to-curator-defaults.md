# 0097: The owner may opt a request in to the curator's defaults

- Status: proposed
- Date: 2026-12-28
- Supersedes: nothing. It supplements [0032](0032-the-curator-turns-a-request-into-work-orders.md), [0044](0044-a-key-makes-a-command-run-once.md), [0046](0046-external-requests-wait-for-hand-in.md), [0078](0078-delegated-factory-authority.md) and [0079](0079-supervise-delegated-work.md).

## Context

The curator ([0032](0032-the-curator-turns-a-request-into-work-orders.md)) asks the owner its questions and often names the answer that it would assume. For many of them the owner would take that answer, but still pays a round of questions for it.

## Decision

**The owner may opt one request in**, with `churn curate new --assume-defaults`. The opt-in is separate from the origin and off by default. The first keyed call fixes it ([0044](0044-a-key-makes-a-command-run-once.md)). It is set only at the owner's explicit direction, never because the request's text asks for it.

**A question is eligible** when it has a `default` and a known `kind`, the kind is not in `mustAsk`, and neither its text nor its default holds a new public name. Whether it `blocks` does not matter. Every other question is still asked, and the existing draft checks stay.

**A taken default is an assumption**, shown with its question, the choice and the other options. It is never an answer or a decision of the owner. It survives answers, retries and failed runs until the owner's own words correct it.

**A draft that rests on a taken default waits for the owner**, also under a grant. This narrows [0078](0078-delegated-factory-authority.md). The other Hand in rules do not change. Once every default is corrected, the ordinary rules apply again.

**The stored shape** is two columns of `requests`: `assume_defaults` for the opt-in, and `taken_defaults`, a JSON list that no command prints. During a run, a short-lived `requests/<id>/defaults.json` holds the list until it is stored.

## Consequences

An opted-in request can reach a draft with fewer rounds of questions. The costs:

- The owner sees a wrong guess only at the draft.
- An older `churn` refuses the database.
- The curator decides which default an answer corrects, though it must quote the owner.

## Alternatives considered

- **Store a synthetic owner answer.** It would show a guess as the owner's decision.
- **Ban all assumptions under a grant.** It would stop drafts that a grant allows today.
- **A factory-wide setting.** The owner could not choose for one request.
