# 0138: Limit what a repeat review can require

- Status: proposed
- Date: 2027-01-01
- Adds to [0049](0049-a-review-approves-each-change.md) the scope of a repeat review.
- Supersedes in part [0086](0086-follow-up-reviews-check-findings-and-fixes.md): finding weight on repeat reviews only.
- Supersedes in part [0114](0114-store-typed-review-findings.md): the exception that prevents finding carry-forward after approval only.

## Context

A repeat review can require new work for observations outside the cases the order asked for, even after an earlier review passed over the change. That can spend the limited rejections of ADR 0049 on a widening scope. The observations can still be useful to the owner.

## Decision

**Repeat mode** applies to a review after any completed review of the same order, whether the earlier verdict was `changes_requested` or `approve`, and whether a fix diff is available or not. A completed review is a passed reading under ADR 0049. One-order features keep the single-review and tester-fixer flow of [0063](0063-one-plan-and-warm-implementers-for-a-feature.md), including its owner-revision exception in [0091](0091-send-back-an-order-waiting-for-the-owners-merge.md).

**A repeat reviewer may require a fix only for:**

- an unresolved earlier required finding;
- a failure in a case explicitly named by the order, including the owner's revisions; or
- a regression from behavior before the order.

The reviewer classifies findings against these grounds; this runtime rule takes precedence over broader role guidance. Every other new finding is a note. Approve when no open required finding remains, even if there are notes. The record and verdict validation of ADR 0114 remain; classification against these grounds is the reviewer's responsibility.

**Carry findings independently of presentation.** In repeat mode, the last typed record for each finding id across completed reviews is carried into the brief and attempt record, including after approval and when the earlier commit is unavailable. The reviewer gives each earlier open required finding again as open or fixed, and follows ADR 0114's stable-id rules. If the newest completed review has no typed records, there are no earlier typed findings to carry; the existing untyped report presentation remains available under its own rules.

**Presentation stays.** ADR 0086 and the owner-revision exception of ADR 0091 still decide when the previous report and fix diff are presented. ADRs [0115](0115-scope-review-brief-diffs.md) and [0117](0117-unify-worker-briefs.md) still govern the changed-file list, per-file commands and omitted patches. The reviewer inspects the fix diff when available and applies the same repeat rule when inspecting the whole change without it.

**Notes reach the owner.** The existing completion notification for an ordinary order includes follow-up observations gathered from persisted note lines in review-attempt summaries across all tasks and attempts, including earlier reviews. Distinct observations are preserved and their contents treated as data. The one-order feature completion flow stays as it is.

**Rejections stay bounded.** The third valid `changes_requested` since the owner's last input still blocks the order under ADR 0049; notes alone do not justify a rejection.

## Consequences

- A repeat review focuses required work on the earlier requirements, named cases and regressions, while other observations reach the owner.
- A reviewer may misclassify a finding; validation checks the records and verdict, not whether the finding meets a ground.
- A legacy review without typed records cannot carry its findings as typed records.

## Alternatives considered

- **Keep the earlier finding weights.** They let repeat reviews require work beyond the order's named cases and regressions.
- **Discard notes.** Useful observations would not reach the owner.
