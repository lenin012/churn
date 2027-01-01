# 0147: Preserve owner-hold intervals and coverage

- Status: proposed
- Date: 2027-01-01
- Supplements: [0056](0056-owner-holds-and-uncounted-stops.md)

## Context

The live hold row is replaced by a new hold and deleted on cancellation. A target merge can expire it without an outward merge event. Reports cannot recover those intervals from live rows alone.

## Decision

Store reporting intervals alongside the live hold, in the same transactions. Replacement, release and cancellation of the held order close an open interval; the first merge of its target closes it at that transition, including a merge without a commit. Cancelling the target leaves the hold open. The live row and its resume behavior stay as before.

Each order records when complete coverage begins. For existing orders this is the migration time, since earlier replacements and deletions are unavailable. New orders have coverage from creation. A surviving live row supplies its start and, where known, its end. If its target already merged at migration, its end is unknown. A known open interval has a known end state and no end timestamp; an unknown end is marked separately. Reports on the compatible earlier schema read surviving rows without writes and mark coverage unknown.

Intervals and coverage move and are removed with their order records.

## Consequences

Reports can distinguish a period with no holds from missing history, but cannot reconstruct overwritten holds or an unrecorded legacy expiry.
