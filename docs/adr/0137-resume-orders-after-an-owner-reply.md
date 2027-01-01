# 0137: Resume orders after a qualifying reply

- Status: proposed
- Date: 2027-01-01
- Supersedes in part: [0058](0058-retired-failures-count-as-settled.md), its owner-only, failed-only and later-pass retirement rules; [0063](0063-one-plan-and-warm-implementers-for-a-feature.md), its single tester-fixer task rule.

## Context

An exhausted task or superseded waiting work can leave an order blocked after the owner has given directions to continue.

## Decision

A qualifying reply is an explicitly marked owner `churn say`, including a send-back, or a recorded delegated reply under a grant. Owner-gate answers and other input do not qualify. The latest qualifying reply establishes a fresh attempt budget for each task, even after the event settles. New replies record the last existing attempt as their boundary; historical replies use their recorded times and causal links. Attempts, numbering, charge exclusions and proofs remain in the record.

The owner may retire a waiting or failed task with a nonblank reason. A later pass is not required. A retired task keeps its state and history, cannot run again, and counts as settled. Review tasks and the tester-fixer of a multi-order feature's landing order cannot be retired. A merged or cancelled order, or one with an unfinished merge, refuses retirement. The owner command reopens a foreman order with an input describing the retirement.

When the exact event handled by the foreman is a qualifying reply on that order, `add_task` may name distinct earlier waiting or failed tasks to replace. The same retirement guards apply. Validation, addition, retirement, queued-start removal and pending-resume cleanup happen in one transaction. A refusal or an existing task returned instead of an addition retires nothing. Retirement records the foreman and the replacement task. Attempts and proofs are preserved.

A one-order feature still needs its completed review before the tester-fixer works. A qualifying reply can replace its failed tester-fixer, provided every unfinished tester-fixer is named; the replacement must pass after review. Without a replacement request the existing unfinished task is reused.

Retirement does not constitute a pass, review or approval. Review requirements, send-back revision and subsequent review requirements, owner-gate decisions, protected-path authority and proofs on the exact landing commit remain in force. A send-back still needs a later passed revision, including a tester-fixer pass for a one-order feature.

## Consequences

Orders can continue with a fresh budget or explicitly replace work without losing their history. A mistaken retirement can only be caught by the remaining review and landing gates.

## Alternatives considered

- Require a later pass before retirement: this leaves obsolete waiting work blocking recovery.
- Mark retired tasks passed: this would record a success that did not occur.
