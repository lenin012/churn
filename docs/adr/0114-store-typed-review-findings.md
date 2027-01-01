# 0114: A review's findings are stored as checked records with stable ids

- Status: proposed
- Date: 2026-12-29
- Supersedes in part [0086](0086-follow-up-reviews-check-findings-and-fixes.md): "These are rules of the prompts. Churn parses no label and accepts every report that it accepted before."
- Superseded in part by [0138](0138-limit-repeat-review-findings.md) (proposed): the exception that prevents finding carry-forward after approval.
- Keeps the counting rules of [0096](0096-count-recorded-review-finding-kinds.md), and replaces for reviews with records that it reads the kind from the summary and keeps the stored shape.

## Context

The owner asked for smaller briefs for the tester-fixer and the repeat review. A finding that is only a line of prose cannot be followed from one review to the next, and nothing catches one that a repeat review leaves out.

## Decision

**The record.** A finding has exactly `id`, `file`, `startLine`, `endLine`, `kind`, `required`, `text` and `state`. The id is up to 40 letters, digits, `_` or `-`, starting with a letter or digit, and unique in its report. `file` and `text` are not blank. The lines are positive integers in order. The kinds are those of 0096. The state is `open` or `fixed`. The records of an attempt are stored as JSON beside its summary.

**Across reviews.** A repeat review must give every earlier open required finding again, as `open` or `fixed`. A reused id keeps its `text` and `kind`, an open required finding stays required, and its file and lines may move. A new finding starts `open`. Earlier findings are the last record of each id over the order's completed reviews, so that a repeat review does not use an id again for another finding. They are none when the newest completed review has no records, and for a review that is no repeat, such as one after an approval, which may use an id again.

**Verdicts.** `changes_requested` and `too_large` need at least one open required finding, and `approve` allows none. A fixed finding never justifies a rejection.

**Shown and counted.** A stored summary is shown with one line per finding: `required [kind] file:start-end id: text`, `note …` or `fixed [kind] …`. Line breaks in `file` and `text` become spaces. `churn report` counts a review with records from these lines only, so that a kind that the prose repeats counts once.

**Reports without records.** A review launched before this format, and every stored report from then, keeps its summary as it is, with no backfill. A review is held to the format only if it was launched with it, so one in flight at an update settles as before.

**A malformed report** of a review that was launched with the format does not count, and costs an attempt.

## Consequences

- A finding can be followed by its id, and one that a repeat review drops is caught.
- Cost: a review whose work is sound is run again when its records are malformed.
- Cost: a stored column, and a format that the reviewer must follow.

## Alternatives considered

- **Keep parsing labelled lines.** A line has no identity, so it cannot be followed.
- **A table of findings.** Nothing asks for one finding apart from its attempt.
- **Accept a malformed report without records.** The next review would have nothing to answer to.
