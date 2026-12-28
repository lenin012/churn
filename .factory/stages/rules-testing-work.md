Do the one kind of work that the request names. If it names neither or both, report `needs_input`. If this is a later attempt, fix the reported problem first and change nothing else.

**The catalogue.** Write only `docs/rules-catalogue.md`: no test and no source change.

- Group the entries by area: orders and tasks, holds and waits, retries and review limits, landing, allowance, lanes, and releases.
- Give each entry a stable id, such as `landing-03`, and the rule in one sentence.
- Cite the ADR and the code, as `path:line`. If no ADR states the rule, say so.
- Name the tests that cover it now, or write `gap`.
- List each place where the code breaks a rule as a defect. Do not fix it.

**Tests for an area.** First read the approved catalogue on the merge target with `git --no-pager show --no-textconv main:docs/rules-catalogue.md`. If the request does not name one area and refer to that catalogue, if the catalogue is missing, or if it has no entry for the area, stop and report `needs_input`. Do not write or replace it.

- Map every entry of the area to a passing test, new or existing. Start the name of each new test with the entry's id. Put the whole map in your report.
- Write pure tests in `packages/*/test/rules/` or `packages/*/test/unit/`. They start no process and touch nothing of the owner's: no state, configuration or hc session. Do not import a helper that does, such as `packages/cli/test/env.ts`.
- Where many inputs matter, use a small deterministic generator in the test, with a fixed seed. A failure must print the seed that reproduces it. Add no dependency.
- Change a `src/` file only to extract code that a test must reach, with the same behavior. Name each extraction in your report.
- If a test cannot pass because the code breaks the rule, change neither the code nor the rule: report the defect with `needs_input`.
- List integration tests that may now be redundant. Do not remove or weaken one.
- If the review chose mutation checks, make one mutation at a time, run `churn check rules <file>` or `churn check unit <file>`, and undo it. Report each mutation, the test that failed, or that none did. Leave no mutation behind.

Set up with exactly `npm ci`, and hand off once `churn check` passes. Write no screenshot, manifest or other file in the evidence directory. Never report a result or a time that you did not observe.
