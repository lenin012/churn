# 0128: Store optional agent feedback separately and show it in the production report

- Status: proposed
- Date: 2027-01-01
- Supplements [0117](0117-unify-worker-briefs.md) and [0114](0114-store-typed-review-findings.md).

## Context

Workers encounter friction that costs time, but their summaries feed later agents and are intended to describe the work. The production report can show this feedback to the owner without putting it into those handoffs.

## Decision

A worker may report one or two sentences total on optional standalone `BLOCKED_BY:`, `WORKED_AROUND:`, and `WISH:` lines, omitting unused lines and keeping `OUTCOME:` last. Churn keeps the last nonblank value of each label in that order and limits the complete note, including labels and separators, to 600 Unicode code points. An unrecognized outcome or malformed review stores no feedback.

The attempt has a dedicated nullable feedback column. Existing attempts have no feedback. Feedback lines are removed from summaries and result artifacts, including retry artifacts, so later agents do not receive them through those paths.

The read-only production report shows a repository-scoped ledger of ended attempts with feedback in the selected window, independent of landing, deduplicated by attempt. It does not add feedback to the previous-window comparison.

## Consequences

The owner can inspect worker friction without changing later agents' inputs. The column and report add storage and implementation cost, and optional feedback may be absent or truncated.

## Alternatives considered

- **Keep feedback in summaries.** Later agents would receive it through summaries and full result artifacts.
- **Infer feedback from transcripts.** This would require reading unstructured transcripts and would not give a bounded explicit note.
