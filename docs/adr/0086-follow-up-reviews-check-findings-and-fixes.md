# 0086: A repeat review checks the earlier findings and the fix

- Status: proposed
- Date: 2026-12-28
- Supersedes: nothing. It adds to [0049](0049-a-review-approves-each-change.md) what a reviewer reads, and how a first and a repeat review are done.
- Superseded in part by [0114](0114-store-typed-review-findings.md) (proposed): that Churn parses no label and accepts every report.
- Superseded in part by [0115](0115-scope-review-brief-diffs.md) (proposed): that a repeat review's brief holds the whole diff.
- Superseded in part by [0138](0138-limit-repeat-review-findings.md) (proposed): finding weight on repeat reviews.
- Superseded in part by [0151](0151-bound-review-and-tester-fixer-briefs.md) (proposed): that the previous report is pasted word for word and the fix diff always.
- Affected by [0091](0091-send-back-an-order-waiting-for-the-owners-merge.md) (proposed) and [0096](0096-count-recorded-review-finding-kinds.md) (proposed).

## Context

A reviewer starts cold. After a rejection it has neither the earlier findings nor the fix, so it judges the whole change as if new. It can then spend another of the three rejections of ADR 0049 on work that did not change.

## Decision

**The brief.** When the newest completed review of an order reported `changes_requested`, the next review brief adds that report word for word and the fix diff, after the goal, the plan and the whole diff. The fix diff runs from the commit that the previous review read to the one that this review reads. If that commit is not recorded or no longer in the repository, the brief says so and the whole diff is reviewed afresh. A first review, and a review after an approval, add neither.

**Finding weights.** A reviewer labels each finding `required` or `note`. Required are wrong behavior, including not doing what the goal or the plan asks; a missing test for changed behavior; a weakened test or check; work outside the plan; and what the stage names as required. In the lanes, missing mutation results in `rules-testing` and missing planned pairs in `studio-layout` are required. Only a required finding makes the verdict `changes_requested`.

**Repeat review.** The first review reports every finding of its pass. A repeat review says whether each earlier required finding is fixed, and reviews everything in the fix diff. In work that was reviewed before and has not changed, a new finding is required only if it is marked `new` and gives the file, the line and a concrete failing input or case.

These are rules of the prompts. Churn parses no label and accepts every report that it accepted before.

**Unchanged:** an approval covers the exact change, the count of rejections and its reset, cold review sessions, merge proofs, the owner gates of [0083](0083-owner-gates-for-reviewed-changes.md), and the single review of a one-order feature ([0063](0063-one-plan-and-warm-implementers-for-a-feature.md)).

## Consequences

A repeat review starts from what was asked and what changed. The briefs are longer. After a rebase the fix diff also holds changes of the target. A model can mislabel a finding, and no code catches it.

## Alternatives considered

- Parse the labels: the owner chose prompt rules.
- Resume the reviewer's session: a review stays cold.
- Give only the fix diff: the approval covers the whole change.
