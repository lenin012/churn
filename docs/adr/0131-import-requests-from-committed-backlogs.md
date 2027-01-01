# 0131: Import requests from committed backlogs

- Status: proposed
- Date: 2027-01-01
- Supersedes in part: [0046](0046-external-requests-wait-for-hand-in.md), only its exclusive CLI entry point for outside words

## Context

Work can already be described in a repository backlog, including this repository's `docs/plan/BACKLOG.md`. Copying an entry into a request loses a durable record of where it came from. [ADR 0046](0046-external-requests-wait-for-hand-in.md) requires outside words to enter through `sf curate new --external` and to wait for the owner's Hand in.

## Decision

The owner may list and import entries from a committed backlog with `churn curate backlog list` and `churn curate backlog import <ref>`. Each invocation reads the main checkout's committed HEAD offline. A reference is resolved again at import time.

An imported entry must be stored as an external request with its exact entry Markdown and immutable provenance: the repository-relative source path, reference and full commit ID. Provenance is separate from the request text and is fixed at creation. Import starts the usual curator run.

This supersedes only ADR 0046's requirement that outside words enter exclusively through `sf curate new --external`. Its rules for external origin and external-text handling remain: code assigns and preserves the origin, and the curator is told the text is not the owner's. Every resulting draft still waits for the owner's explicit Hand in.

## Consequences

The owner can bring a backlog entry into the normal curator workflow with a record of the committed source. The stored text and provenance remain useful even if the backlog later changes. The owner must commit backlog edits before importing them, and a reference shown by an earlier list may resolve differently or disappear after a commit. The curator may use its configured model and credentials, and the owner must still hand in each draft.
