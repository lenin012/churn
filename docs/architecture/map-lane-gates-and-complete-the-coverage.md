# Lane gates and integration coverage assessment

The [coverage ledger](lanes-integration-coverage.md) is the canonical inventory of case verdicts, surviving proof, counts and estimated aggregate case seconds. Its s1 verdicts remain in force; mixed cases keep their variants in this slice.

## Fix now

1. **Owner-gate duplicates:** remove a live case only after its individual record, prompt, refusal, review and landing assertions have equivalent direct proof and a retained live flow covers the relevant boundary.
2. **Studio environments:** retain `a lane's own check sees its own order's evidence, at the station and at the landing` for distinct orders landing in one factory, and `an order without a lane sees neither variable` for the real shared check after rebase. Both prove lanes-10; the process-free tests do not cover those landing boundaries. Retain the evidence-removal case's real process reading both variables, including a populated plan.
3. **Integration worker at merge level:** remove the duplicate only after bare file selection, test-line turns, station proof and whole-check landing are proved at that level; retain real process waiting.
4. **Architecture shared-check failure:** remove the case only after selection, reuse, failure event, unchanged target and blocking have direct proof and real failed landings remain.
5. **Process-free cases:** move the eight owner-gate record cases and two shipped blueprint declarations without losing assertions; retain Studio fixture route parity in the live flow.
6. **Catalogue and ledger:** reconcile each original title, its exact surviving proof and all counts and timing estimates; cite only tests that assert the rule.

## Follow-up requests (not submitted)

7. **Mixed cases:** map every evidence-file and extra-commit assertion in `changed evidence, mockup or commits stop the landing, and a clean rebase does not` to lanes-15, and the reviewer and ordinary-implementer variants of `the role in another lane, an ordinary implementer and a reviewer keep their limits` to orders-15/16. Trim only equivalent assertions, preserving real rebases and the other-named-lane variant.
8. **Remaining gaps:** preserve the real landing boundaries before reassessing the lanes-10 proving cases: exact evidence paths for two distinct orders landing under one factory state root, and a no-lane order's real shared check stripping inherited variables after main advances and the landing rebases. The proving cases are `a lane's own check sees its own order's evidence, at the station and at the landing` and `an order without a lane sees neither variable` in `packages/cli/test/integration/studio-layout-lane.test.ts`. Add process-free coverage before reassessing these other proving cases:
   - For orders-15, assign role `integration` to another named lane and assert its launch record, allowed checks, rejected diagnostic and lack of a test-line turn.
   - For landing-23/lanes-16, assert the manual stop after approval has a `merge` owner action and current branch head in its reason.
   - For the nearest rule lanes-10, assert the exact `Evidence directory:` line and order-specific path in the worker brief, and decide whether it needs a catalogue entry.

The ledger names each proving integration case and the exact replacement tests.
