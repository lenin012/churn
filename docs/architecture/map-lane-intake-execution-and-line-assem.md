# Lane integration assessment

This assessment covers the intake, execution, line-assembly routing and line-assembly home-review suites. The [ledger](lanes-integration-coverage.md) records each original case, surviving evidence, final counts and timing limits. The findings below are dispositions for this slice; follow-up requests are text only and have not been submitted.

1. **Fix now — intake duplication.** Remove a case only when named process-free tests cover its complete assertions, including state changes, refusals, replay and curator handoffs. Add record-level tests for lane diagnostics, null persistence, affected-order selection and grounding. Retain gaps including blocked-order refresh and preview handoff and CLI argument forwarding.
2. **Fix now — foreman view.** A direct prompt test must cover every route, role, stage, edge and check line; other surviving assertions must also cover both lanes' task creation, checks and refusals. The execution case remains because the latter evidence is incomplete.
3. **Fix now — catalogue references.** Change an affected citation only when the scoped suite no longer asserts that rule. Preserve the intake citation for lanes-24 because the blocked-order refresh case remains.
4. **Fix now — structured lane routing.** Delete the routing case only if surviving assertions show Hand in without a lane with shipped line-assembly present. Ordinary declared-lane cases do not establish that configuration, so the case remains.
5. **Fix now — execution variants.** Remove a variant only with equal-strength named evidence for all its assertions. The hotfix direct start remains because its persisted task checks and launch command lack an equivalent process-free start-path assertion. The removed mismatch and direct-function lane refusals are mapped in the ledger.
6. **Follow-up — shipped line-assembly routing.** The retained routing gaps need process-free rules coverage and catalogue entries.
7. **Follow-up — implicit and removed lanes.** The retained execution gaps need rules coverage of their full dispatch and settlement behavior.

## Follow-up requests

**Not submitted — Cover line-assembly routing rules.** Add process-free rule tests and catalogue entries for shipped line-assembly’s feature, spike, product-scope and direct-work refusals, its product-change refusal at both merge entry points, and ordinary behavior for a lane that only shares the name. Preserve the real CLI and Git coverage until every refusal, side effect and routing assertion has a surviving equivalent.

**Not submitted — Cover implicit-route and removed-lane execution.** Add rules-layer coverage for an implicit-route order’s null task stage, omission of the foreman’s `stage` parameter and omission of stage sections in the worker brief. Cover an unreviewed order whose lane is removed while it runs, including task completion and settlement without a stalled order. Reassess the integration cases after the replacement assertions pass.
