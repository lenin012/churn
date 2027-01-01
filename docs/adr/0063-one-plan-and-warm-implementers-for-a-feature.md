# 0063: A feature is one work order with one plan and a warm implementer

- Status: proposed
- Date: 2026-12-27
- Supersedes: nothing. It replaces parts of five ADRs, only as far as said below. A feature handed in before this keeps its route.
  - Of [0052](0052-slices-land-on-a-feature-branch.md): for a new feature there are no slice orders, slice approvals, feature target, or slice landings.
  - Of [0053](0053-a-tester-fixer-finishes-a-feature.md): no landing order and no tester-fixer before a review. The tester-fixer comes after one review.
  - Of [0049](0049-a-review-approves-each-change.md): for a new feature, a merge needs no approval of the exact change. It needs one completed review and a tester-fixer's pass after it.
  - Of [0025](0025-no-daemon-tables-events-herdr-app.md): an attempt is no longer always a new session.
  - Of [0019](0019-roles-render-to-isolated-launches.md): a resumed tester-fixer gets its own system prompt, not the recorded one.
- Superseded in part by [0113](0113-start-the-tester-fixer-cold.md) (proposed): the tester-fixer's resumption, and its own system prompt in a resumed session.
- Superseded in part by [0152](0152-cap-implementer-resume-context.md) (proposed): when an implementer step resumes the session of the step before it.
- Affected by [0091](0091-send-back-an-order-waiting-for-the-owners-merge.md) (proposed).

## Context

Measured on three finished features (owner's request, 2026-12-27): 19 slices took 19 planner runs, 61 implementer tasks and 23 reviews, each a cold start that reads the same code again. One Sonnet worker with one context wrote seven slices of a feature in 10 minutes; the floor, with cold implementers in parallel, took 20 minutes for five of them.

## Decision

**A new feature is one work order** on one branch in one worktree. One planner gets the whole draft and writes a brief for every step. The implementer tasks run in order, each with the typecheck and a commit. The route is pinned when the feature is handed in. A feature with a spike slice keeps the slice orders of 0052 and 0053, because a spike goes to another worker.

**An implementer keeps its context.** An attempt resumes the session of the implementer step before it in the same work order, standalone or of a new feature. A slice order's implementers start cold, as before. It starts cold unless that step passed, reported `done`, and ran in the same worktree with the same account, harness and definition. It also starts cold when that attempt used 80 % of its minutes, or its session holds 80 % of the context window, or either is unknown. A cold successor's brief carries the plan and the commits so far.

**Attempts stay separate.** Each keeps its run directory, brief, terminal, limits and proofs. Only the Claude session is shared. The transcript's length in bytes is recorded before a launch, and an attempt's report, work, API error and context usage come only from what was written after it.

**The end of a feature.** One cold reviewer reads the whole diff. Its report goes to one tester-fixer task, whether it approves or has findings. The tester-fixer resumes the implementer's session when that is safe, under its own permissions, instructions and checks, and starts cold when not. A reviewer that says the findings do not fit one task blocks the order for the owner. There is no second review. The full gate, the test line and the owner's merge of a protected path are unchanged.

**Limits.** The planner keeps a step near 400 changed lines. An implementer attempt of a new feature stops above 1,200. Other limits are unchanged.

**Timing is read from the records.** `sf timing` reads and writes nothing. Each check that a merge runs is kept with its start and end.

## Consequences

- A feature starts one planner, one implementer session, one reviewer and one tester-fixer.
- Cost: the tester-fixer's fixes are not reviewed, and it may be the session that wrote the code. The merge's checks are their only sign-off.
- Cost: steps run one after another, also those that could run at once.
- Cost: a wrong early step stays in the context of the later ones.
- Gate times from before this are not recorded and cannot be rebuilt.

## Alternatives considered

- **Keep slice orders and resume across them.** Each slice keeps its worktree, review and landing, so a session would follow a changing worktree.
- **Parallel implementers for separate parts.** Deferred until `sf timing` shows a feature where they would have helped.
- **A cold tester-fixer after the review.** It reads the code again; 3, 8 and 23 minutes in the measured features.
- **Review each step.** Models are trusted with this work (owner).
