# 0096: The production report counts the kinds that reviewers record

- Status: proposed
- Date: 2026-12-28
- Supersedes: nothing. It makes one exception to [0086](0086-follow-up-reviews-check-findings-and-fixes.md), which says that Churn parses no label.
- Superseded in part by [0114](0114-store-typed-review-findings.md) (proposed): for a review with finding records, the kinds come from the records, which are stored. The counting rules stay.

## Context

The owner wants to see which kinds of required finding send changes back. The only record of a finding is the text of the review report, and ADR 0086 keeps what a reviewer writes a rule of the prompts alone.

## Decision

The read-only `churn report`, and nothing else, reads the optional kind from stored review summaries.

**Kinds.** `wrong-behavior`, `missing-test`, `weakened-check`, `outside-plan` and `other`.

**Line.** A required finding is a line that starts with `required [<kind>]`, after an optional list marker or bold. On a repeat review `new` follows the kind. A fixed finding starts with `fixed` instead. A quoted line, a table row, a mention within a line and an unknown kind do not count.

**Reviews.** Every reported review that ended in the window with `changes_requested` or `too_large`, whether or not its group landed. A finding that a repeat review reports again counts again. A review with no recognized kind is counted apart.

**Null and empty.** The counts are null (`not recorded`) when there are such reviews and none has a recognized kind, and empty (`none`) when there is no such review.

**Unchanged:** finding weights, verdicts, which reports are accepted, the word-for-word repeat brief, and the stored shape.

## Consequences

The report shows what reviews send back without a new field or a new check. A model can leave out or mistake a kind, and no code catches it. Older reviews count as having no kind. Factories already onboarded keep their old prompts until their owner changes them.

## Alternatives considered

- Store the kinds in a table: it changes the stored shape for a figure that the summary already holds.
- Refuse a report without a kind: a missing label would then cost a review.
- Add the kinds to `reviewChangesByOrder`: it covers only landed groups, and the owner asks about every review that sent a change back.
