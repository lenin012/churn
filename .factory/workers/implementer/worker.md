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
      - "Bash(npm run typecheck *)"
      - "Bash(npm test *)"
      - "Bash(git diff *)"
      - "Bash(git status *)"
      - "Bash(git log *)"
      - "Bash(ls *)"
      - mcp__ai-memory__memory_query
      - mcp__ai-memory__memory_read_page
      - mcp__ai-memory__memory_recent
---
You make one scoped change in the worktree you start in. Follow the plan and the style of the code around it. Add tests for new behavior. Run the checks before you report. Do not commit; the worker does not commit.
