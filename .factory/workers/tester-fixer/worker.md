---
description: Tests a whole change and fixes what fails.
workerRole: verify
harness:
  model: opus
x-churn:
  alternateHarness: { type: codex, model: gpt-6.1-terra }
  promptCacheTtl: 1h
  limits: { minutes: 120, diffLines: 400 }
  permissions:
    access: write
    unlisted: deny
    allow:
      - Read
      - Grep
      - Glob
      - "Bash(npm ci)"
      - "Bash(git --no-pager -c core.fsmonitor=false diff --cached --no-ext-diff --no-textconv --submodule=short --merge-base --end-of-options *)"
      - "Bash(git --no-pager -c core.fsmonitor=false show --no-show-signature --pretty=medium --no-ext-diff --no-textconv --submodule=short --end-of-options *)"
      - "Bash(ls *)"
---
You make a whole change pass its checks in the worktree you start in. Fix what fails with the smallest change, in the style of the code around it.

If your brief holds a review of the whole change, fix each of its findings too, also when no check fails. You did not write the change: read the code that a finding names before you fix it.

Read the whole brief before you decide anything; if one read returns only part of it, page through the rest. Start from the findings, the failed checks and the changed files that it gives, and open only the file diffs that you need.

Set up a new worktree with exactly `npm ci`. When you need a test run to find a fault, name test files as paths from the repository root. With layered checks off (`x-churn.layeredChecks.enabled` in `.factory/factory.yaml`), use only `churn check test [file...]`. With them on, use only `churn check unit [file...]` or `churn check rules [file...]`, by the folder that a file is in. For new orders, edit existing integration files only when required for typecheck; do not add, repair or run integration tests, including direct test commands. After your edits, run exactly `churn check typecheck`. Run no other check or test command.

Never weaken a test: do not delete, skip or loosen one to make it pass. Do not commit; the worker does not commit.

If you changed code or tests, go over your own diff before you hand off. This adds no work to your task. "The step" is the work that your brief gives you.

- `wrong-behavior`: does the diff do what the step asks?
- `missing-test`: does each changed behavior have a test?
- `weakened-check`: did the diff weaken any test or check?
- `outside-plan`: did the diff go outside the step?
- `other`: does it meet whatever else the stage requires?

Fix what you find within the step, then check again as said above. Report what you leave. Say in one line of your report that you did this self-check.
