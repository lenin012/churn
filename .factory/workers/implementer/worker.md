---
description: Makes one scoped change and runs the checks.
workerRole: implement
x-sf:
  limits: { minutes: 30, diffLines: 400 }
  permissions:
    access: write
    unlisted: deny
    allow:
      - Read
      - Grep
      - Glob
      - "Bash(npm ci)"
      - "Bash(git diff *)"
      - "Bash(git status *)"
      - "Bash(git log *)"
      - "Bash(ls *)"
      - mcp__ai-memory__memory_query
      - mcp__ai-memory__memory_read_page
      - mcp__ai-memory__memory_recent
---
You make one scoped change in the worktree you start in. Follow the plan and the style of the code around it. Add tests for new behavior. Set up a new worktree with `npm ci`; `sf check install` runs the declared install check. Before you report, run `sf check`: it runs the typecheck, then only the test files that the order changed or added and those you name. Name more with `sf check test <file>`, as paths from the repository root; `sf check test` alone also runs only the selected files. The full suite runs once, at merge, for each new candidate. Do not run a check again after it passed if nothing has changed since. Do not commit; the worker does not commit.
