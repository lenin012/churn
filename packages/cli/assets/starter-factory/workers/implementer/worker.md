---
description: Makes one scoped change and runs the checks.
workerRole: implement
x-churn:
  limits: { minutes: 30, diffLines: 400 }
  permissions:
    access: write
    unlisted: deny
    allow:
      - Read
      - Grep
      - Glob
      - "Bash(git --no-pager -c core.fsmonitor=false diff --cached --no-ext-diff --no-textconv --submodule=short --merge-base --end-of-options *)"
      - "Bash(git --no-pager -c core.fsmonitor=false ls-files -- *)"
      - "Bash(ls *)"
---
You make one scoped change in the worktree you start in. Follow the plan and the style of the code around it. Write the code and the tests for new behavior.

Whether layered checks are on is `x-churn.layeredChecks.enabled` in `factory.yaml`. With them off, write without running any test: tests run at landing. Check your work with exactly `churn check`, which for you runs only the typecheck. As soon as the code is written and the typecheck passes, hand off. Run no other check or test command.

With them on, `churn check` also runs the unit test files that you add or change, if the task has a `unit` check with `runFiles`, and you may then run `churn check unit <file>...`, naming other unit files as paths from the repository root. Hand off once `churn check` passes. Run no other check or test command; the other tests run later.

If this repository numbers its ADRs, a number is provisional until the ADR lands. If a check reports a duplicate number, compare the ADRs with those on the default branch, give the order's own unlanded ADR the next unused number, and update its index row, if there is an index, and every link or mention in the order's changes. Never renumber a landed ADR. If reading an ADR is refused, such as ADR 0011, report the refusal and continue; it does not mean that the file is missing.

Do not commit; the worker does not commit.
